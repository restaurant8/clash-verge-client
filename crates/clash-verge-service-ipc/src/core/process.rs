use super::runtime::CoreRuntimeRecord;
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, time::Duration};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct ProcessIdentity {
    executable: PathBuf,
    started_at: u64,
}

fn inspect(pid: Pid) -> System {
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing()
            .with_exe(UpdateKind::Always)
            .with_cmd(UpdateKind::Always),
    );
    system
}

fn identity(process: &Process) -> Option<ProcessIdentity> {
    let started_at = process.start_time();
    if started_at == 0 {
        return None;
    }
    Some(ProcessIdentity {
        executable: process.exe()?.canonicalize().ok()?,
        started_at,
    })
}

pub(super) fn capture_identity(pid: u32, executable: &str) -> Option<ProcessIdentity> {
    let pid = Pid::from_u32(pid);
    let current = identity(inspect(pid).process(pid)?)?;
    (current.executable == std::fs::canonicalize(executable).ok()?).then_some(current)
}

fn matches_record(record: &CoreRuntimeRecord, actual: Option<&ProcessIdentity>, args: &[std::ffi::OsString]) -> bool {
    let flag = if cfg!(windows) {
        "-ext-ctl-pipe"
    } else {
        "-ext-ctl-unix"
    };
    record.identity.is_some()
        && record.identity.as_ref() == actual
        && !record.ipc_path.is_empty()
        && args
            .windows(2)
            .any(|pair| pair[0] == flag && pair[1] == record.ipc_path.as_str())
}

// Never signal a PID from disk alone. A live but unverified process is left
// untouched. A reachable endpoint then blocks the new service from taking over.
pub(super) async fn stop_previous_core(record: &CoreRuntimeRecord) -> Result<()> {
    ensure!(
        record.pid > 1 && record.pid <= i32::MAX as u32 && record.pid != std::process::id(),
        "invalid core PID"
    );
    let pid = Pid::from_u32(record.pid);
    let system = inspect(pid);
    let Some(process) = system.process(pid) else {
        return Ok(());
    };
    if !matches_record(record, identity(process).as_ref(), process.cmd()) {
        tracing::warn!(
            "Core PID {} has a different or unknown identity, leaving it untouched",
            record.pid
        );
        return Ok(());
    }
    // Use the inspected process handle. Never send a second signal by PID.
    #[cfg(unix)]
    let stopped = process.kill_with(sysinfo::Signal::Term).unwrap_or(false);
    #[cfg(windows)]
    let stopped = process.kill();
    ensure!(stopped, "failed to stop the previous verified core");
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if inspect(pid).process(pid).and_then(identity) != record.identity {
            return Ok(());
        }
    }
    bail!("previous core did not exit")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_original_process_with_its_own_ipc_can_be_stopped() {
        let id = ProcessIdentity {
            executable: "/app/mihomo".into(),
            started_at: 4242,
        };
        let mut record = CoreRuntimeRecord {
            pid: 20,
            ipc_path: "socket-a".into(),
            identity: Some(id.clone()),
        };
        let mut args = [
            if cfg!(windows) {
                "-ext-ctl-pipe".into()
            } else {
                "-ext-ctl-unix".into()
            },
            "socket-a".into(),
        ];
        assert!(matches_record(&record, Some(&id), &args));
        assert!(!matches_record(
            &record,
            Some(&ProcessIdentity {
                started_at: 4343,
                ..id.clone()
            }),
            &args
        ));
        assert!(!matches_record(
            &record,
            Some(&ProcessIdentity {
                executable: "/other".into(),
                ..id.clone()
            }),
            &args
        ));
        assert!(!matches_record(&record, None, &args));
        args[1] = "socket-b".into();
        assert!(!matches_record(&record, Some(&id), &args));
        args[1] = "socket-a".into();
        record.identity = None;
        assert!(!matches_record(&record, None, &args));
        assert!(!matches_record(&record, Some(&id), &args));
    }
}
