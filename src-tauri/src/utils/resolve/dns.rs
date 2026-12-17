#![cfg(target_os = "macos")]

use crate::{config::Config, core::handle::Handle, utils::dirs};
use anyhow::{Result, ensure};
use clash_verge_logging::{Type, logging};
use tokio::{process::Command, sync::Mutex};

static DNS_LOCK: Mutex<()> = Mutex::const_new(());

async fn run_script(enable: bool) -> Result<()> {
    let dir = dirs::app_home_dir()?.join("dns-state");
    if !enable && !dir.join("original-dns.v2").try_exists()? {
        return Ok(());
    }
    tokio::fs::create_dir_all(&dir).await?;
    let name = if enable { "set_dns.sh" } else { "unset_dns.sh" };
    let mut cmd = Command::new("/bin/bash");
    cmd.kill_on_drop(true)
        .current_dir(dir)
        .arg(dirs::app_resources_dir()?.join(name));
    if enable {
        cmd.arg("114.114.114.114");
    }
    let result = cmd.output().await?;
    ensure!(
        result.status.success(),
        "{name} 执行失败，已保留可用的 DNS 恢复记录 ({})",
        result.status
    );
    Ok(())
}

pub async fn restore_public_dns() -> Result<()> {
    let _guard = DNS_LOCK.lock().await;
    run_script(false).await
}

// Only a successfully applied config can change OS DNS. Config validation,
// previews and failures never schedule an independent write after shutdown.
pub async fn sync_public_dns() {
    let _guard = DNS_LOCK.lock().await;
    if Handle::global().is_exiting() {
        return;
    }
    let runtime = Config::runtime().await.latest_arc();
    let enable = runtime.config.as_ref().is_some_and(|config| {
        config
            .get("tun")
            .and_then(|tun| tun.get("enable"))
            .and_then(|v| v.as_bool())
            == Some(true)
            && config
                .get("dns")
                .and_then(|dns| dns.get("enhanced-mode"))
                .and_then(|v| v.as_str())
                == Some("fake-ip")
    });
    if let Err(err) = run_script(enable).await {
        logging!(warn, Type::Config, "系统 DNS 更新失败: {err}");
        Handle::notice_message("set_config::error", format!("系统 DNS 更新失败：{err}"));
    }
}
