use super::CmdResult;
use crate::{
    cmd::StringifyErr as _,
    cmd::validate::{ValidationNoticeTarget, handle_validation_notice},
    config::{Config, IProfiles},
    core::{
        CoreManager, handle,
        validate::{CoreConfigValidator, ValidationOutcome},
    },
    module::auto_backup::{AutoBackupManager, AutoBackupTrigger},
    utils::dirs,
};
use clash_verge_logging::{Type, logging};
use smartstring::alias::String;
use std::{io::ErrorKind, path::Path};
use tokio::{fs, io::AsyncWriteExt as _};

/// 保存profiles的配置
#[tauri::command]
pub async fn save_profile_file(
    index: String,
    file_data: Option<String>,
    managed_sync: Option<bool>,
) -> CmdResult<ValidationOutcome> {
    let file_data = match file_data {
        Some(d) => d,
        None => return Ok(ValidationOutcome::Valid),
    };

    let backup_trigger = match index.as_str() {
        "Merge" => Some(AutoBackupTrigger::GlobalMerge),
        "Script" => Some(AutoBackupTrigger::GlobalScript),
        _ => None,
    };

    // 在异步操作前获取必要元数据并释放锁
    let (rel_path, is_merge_file, is_script_file, affects_runtime) = {
        let profiles = Config::profiles().await;
        let profiles_guard = profiles.latest_arc();
        let item = profiles_guard.get_item(&index).stringify_err()?;
        let is_merge = item.itype.as_ref().is_some_and(|t| t == "merge");
        let path = item.file.clone().ok_or("file field is null")?;
        let is_script = item.itype.as_ref().is_some_and(|t| t == "script") || path.ends_with(".js");
        let affects_runtime = profile_affects_runtime(&profiles_guard, &index);
        (path, is_merge, is_script, affects_runtime)
    };

    let profiles_dir = dirs::app_profiles_dir().stringify_err()?;
    let file_path = profiles_dir.join(rel_path.as_str());
    let file_path_str = file_path.to_string_lossy().to_string();

    let managed = managed_sync.unwrap_or(false) && !is_script_file && !is_merge_file;
    let original = snapshot_profile(&file_path, managed).await?;
    if managed {
        replace_managed_profile(&file_path, file_data.as_bytes(), original.is_some())
            .await
            .map_err(|_| String::from("managed_profile_write_failed"))?;
    } else {
        fs::write(&file_path, &file_data).await.stringify_err()?;
    }

    logging!(
        info,
        Type::Config,
        "[cmd配置save] 开始验证配置文件: {}, 是否为merge文件: {}",
        file_path_str,
        is_merge_file
    );

    let changes_applied = handle_saved_profile_file(
        &file_path_str,
        &file_path,
        original.as_deref(),
        is_merge_file,
        is_script_file,
        affects_runtime,
    )
    .await?;

    if changes_applied.is_valid()
        && let Some(trigger) = backup_trigger
    {
        AutoBackupManager::trigger_backup(trigger);
    }

    Ok(changes_applied)
}

// Keep raw bytes: damaged UTF-8 must survive rollback, too. Never overwrite
// on a sharing/permission error or when the backup could not be written.
async fn snapshot_profile(path: &Path, managed: bool) -> CmdResult<Option<Vec<u8>>> {
    let original = match fs::read(path).await {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) if managed => return Err("managed_profile_read_failed".into()),
        Err(err) => return Err(err.to_string().into()),
    };
    let invalid_text = std::str::from_utf8(&original).is_err();
    if invalid_text && !managed {
        return Err("文件编码异常，未覆盖原文件。".into());
    }
    if managed
        && !original.is_empty()
        && (invalid_text || serde_yaml_ng::from_slice::<serde::de::IgnoredAny>(&original).is_err())
    {
        let backup = path.with_extension(format!("damaged-{}.bak", nanoid::nanoid!(10)));
        write_new_file(&backup, &original)
            .await
            .map_err(|_| String::from("managed_profile_backup_failed"))?;
    }
    Ok(Some(original))
}

async fn write_new_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(path).await?;
    let result = async {
        file.write_all(bytes).await?;
        file.flush().await?;
        file.sync_all().await
    }
    .await;
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path).await;
    }
    result
}

// Stage in the same directory so running out of space never truncates a
// working profile. Respect an existing file's write permissions and locks.
async fn replace_managed_profile(path: &Path, bytes: &[u8], existed: bool) -> std::io::Result<()> {
    if existed {
        fs::OpenOptions::new().write(true).open(path).await?;
    }
    let staged = path.with_extension(format!("update-{}.tmp", nanoid::nanoid!(10)));
    write_new_file(&staged, bytes).await?;
    let result = fs::rename(&staged, path).await;
    if result.is_err() {
        let _ = fs::remove_file(staged).await;
    }
    result
}

async fn restore_original(file_path: &Path, original: Option<&[u8]>) -> CmdResult {
    if let Some(bytes) = original {
        fs::write(file_path, bytes).await.stringify_err()
    } else {
        fs::remove_file(file_path).await.stringify_err()
    }
}

#[cfg(test)]
mod tests {
    use super::{replace_managed_profile, restore_original, snapshot_profile};
    use std::fs;

    #[tokio::test]
    async fn repair_backs_up_exact_bytes_and_rolls_back_failed_validation() -> anyhow::Result<()> {
        for damaged in [b"proxies: [broken".as_slice(), &[0xff, 0xfe, 1]] {
            let dir = std::env::temp_dir().join(nanoid::nanoid!());
            fs::create_dir(&dir)?;
            let _cleanup = scopeguard::guard(&dir, |path| {
                let _ = fs::remove_dir_all(path);
            });
            let file = dir.join("nodes.yaml");
            fs::write(&file, damaged)?;
            let original = snapshot_profile(&file, true).await.unwrap();
            let backup = fs::read_dir(&dir)?
                .flatten()
                .map(|e| e.path())
                .find(|p| p.extension().is_some_and(|ext| ext == "bak"))
                .expect("backup before replacing");
            assert_eq!(fs::read(&backup)?, damaged);
            replace_managed_profile(&file, b"invalid update", true).await?;
            assert_eq!(fs::read(&file)?, b"invalid update");
            restore_original(&file, original.as_deref()).await.unwrap();
            assert_eq!(fs::read(&file)?, damaged);
        }
        Ok(())
    }

    #[tokio::test]
    async fn normal_sync_needs_no_backup_and_io_error_is_not_a_missing_file() -> anyhow::Result<()> {
        let dir = std::env::temp_dir().join(nanoid::nanoid!());
        fs::create_dir(&dir)?;
        let _cleanup = scopeguard::guard(&dir, |path| {
            let _ = fs::remove_dir_all(path);
        });
        let file = dir.join("nodes.yaml");
        assert!(snapshot_profile(&dir, true).await.is_err());
        assert_eq!(snapshot_profile(&file, true).await.unwrap(), None);
        replace_managed_profile(&file, b"proxies: []", false).await?;
        assert_eq!(fs::read(&file)?, b"proxies: []");
        assert!(snapshot_profile(&file, true).await.unwrap().is_some());
        assert_eq!(fs::read_dir(&dir)?.count(), 1);
        restore_original(&file, None).await.unwrap();
        assert!(!file.exists());
        assert!(replace_managed_profile(&dir, b"proxies: []", false).await.is_err());
        assert!(dir.is_dir());
        Ok(())
    }
}

fn profile_affects_runtime(profiles: &IProfiles, index: &str) -> bool {
    let Some(current_uid) = profiles.get_current() else {
        return false;
    };
    if current_uid == index {
        return true;
    }

    let Ok(item) = profiles.get_item(current_uid) else {
        return false;
    };
    [
        item.current_merge().map_or("Merge", String::as_str),
        item.current_script().map_or("Script", String::as_str),
        item.current_rules().map_or("Rules", String::as_str),
        item.current_proxies().map_or("Proxies", String::as_str),
        item.current_groups().map_or("Groups", String::as_str),
    ]
    .contains(&index)
}

async fn handle_saved_profile_file(
    file_path_str: &str,
    file_path: &std::path::Path,
    original: Option<&[u8]>,
    is_merge_file: bool,
    is_script_file: bool,
    affects_runtime: bool,
) -> CmdResult<ValidationOutcome> {
    let (target, file_type) = if is_script_file {
        (ValidationNoticeTarget::Script, "脚本文件")
    } else if is_merge_file {
        (ValidationNoticeTarget::Merge, "合并配置文件")
    } else {
        (ValidationNoticeTarget::Runtime, "YAML配置文件")
    };

    logging!(
        info,
        Type::Config,
        "[cmd配置save] 开始{}验证: {}",
        file_type,
        file_path_str
    );

    match CoreConfigValidator::validate_config_file_outcome(file_path_str, Some(is_merge_file)).await {
        Ok(outcome) if outcome.is_valid() => {
            logging!(info, Type::Config, "[cmd配置save] 文件验证通过: {}", file_path_str);
        }
        Ok(outcome) => {
            logging!(warn, Type::Config, "[cmd配置save] 文件验证失败: {}", outcome);
            restore_original(file_path, original).await?;
            handle_validation_notice(&outcome, target, file_type);
            return Ok(outcome);
        }
        Err(e) => {
            logging!(error, Type::Config, "[cmd配置save] 验证过程发生错误: {}", e);
            restore_original(file_path, original).await?;
            return Err(e.to_string().into());
        }
    }

    if !affects_runtime {
        return Ok(ValidationOutcome::Valid);
    }

    logging!(
        info,
        Type::Config,
        "[cmd配置save] 保存项影响当前运行时配置，开始统一应用"
    );
    match CoreManager::global().update_config_forced().await {
        Ok(outcome) if outcome.is_valid() => {
            // A hot reload can reset a selector just like a profile switch.
            crate::config::profiles::activate_selected_nodes().stringify_err()?;
            handle::Handle::refresh_clash();
            Ok(ValidationOutcome::Valid)
        }
        Ok(outcome) => {
            logging!(warn, Type::Config, "[cmd配置save] 运行时配置应用失败: {}", outcome);
            restore_original(file_path, original).await?;
            handle_validation_notice(&outcome, ValidationNoticeTarget::Runtime, "运行时配置");
            Ok(outcome)
        }
        Err(err) => {
            logging!(error, Type::Config, "[cmd配置save] 运行时配置应用错误: {}", err);
            restore_original(file_path, original).await?;
            Err(err.to_string().into())
        }
    }
}
