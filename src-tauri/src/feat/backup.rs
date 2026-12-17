use crate::{
    config::{Config, IClashTemp, IProfiles, IVerge},
    core::{backup, backup_archive, handle::Handle},
    module::auto_backup::AutoBackupManager,
    process::AsyncHandler,
    utils::{
        dirs::{PathBufExec as _, app_home_dir, local_backup_dir, profiles_path, verge_path},
        help,
    },
};
use anyhow::{Result, anyhow, ensure};
use chrono::Utc;
use clash_verge_logging::{Type, logging};
use reqwest_dav::list_cmd::ListFile;
use serde::Serialize;
use smartstring::alias::String;
use std::path::PathBuf;
use tokio::fs;

#[derive(Debug, Serialize)]
pub struct LocalBackupFile {
    pub filename: String,
    pub path: String,
    pub last_modified: String,
    pub content_length: u64,
}

async fn stage_restored_settings(previous: &IVerge) -> Result<IVerge> {
    let mut restored = help::read_yaml::<IVerge>(&verge_path()?).await?;
    restored.normalize_proxy_modes();
    restored.webdav_url = previous.webdav_url.clone();
    restored.webdav_username = previous.webdav_username.clone();
    restored.webdav_password = previous.webdav_password.clone();
    restored.save_file().await?;
    let restored_clash = IClashTemp::new().await;
    let restored_profiles = help::read_yaml::<IProfiles>(&profiles_path()?).await?;
    // Config generation reads latest_arc. Keep the committed data intact
    // until validation and all runtime side effects have succeeded.
    Config::clash().await.edit_draft(|d| *d = restored_clash);
    Config::profiles().await.edit_draft(|d| *d = restored_profiles);
    Config::verge().await.edit_draft(|d| *d = restored.clone());
    Ok(restored)
}

// Put the old files back before regenerating the previous runtime. Otherwise
// paths in the old index may still refer to the newly extracted contents.
async fn reconcile_archive(
    staged: Result<IVerge>,
    previous: &IVerge,
    mut apply: impl AsyncFnMut(&IVerge) -> Result<()>,
    rollback: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let result = async {
        let target = staged?;
        ensure!(!Handle::global().is_exiting(), "应用正在退出");
        apply(&target).await?;
        ensure!(!Handle::global().is_exiting(), "应用正在退出");
        Ok::<_, anyhow::Error>(())
    }
    .await;
    if let Err(err) = result {
        rollback()?;
        if !Handle::global().is_exiting()
            && let Err(recovery) = apply(previous).await
        {
            return Err(anyhow!(
                "Restore failed ({err}), original settings need a restart ({recovery})"
            ));
        }
        return Err(err);
    }
    Ok(())
}

async fn restore_archive(source: PathBuf) -> Result<()> {
    let _archive = backup_archive::LOCK.try_lock()?;
    let _patch = super::VERGE_PATCH_LOCK.try_lock()?;
    let _clash = super::config::CLASH_PATCH_LOCK.try_lock()?;
    let _profile = crate::cmd::profile::PROFILE_SWITCH_LOCK.try_lock()?;
    ensure!(!Handle::global().is_exiting(), "应用正在退出");
    let home = app_home_dir()?;
    let verge = Config::verge().await;
    let clash = Config::clash().await;
    let profiles = Config::profiles().await;
    let previous = verge.data_arc();

    let mut restore = AsyncHandler::spawn_blocking(move || backup_archive::Restore::prepare(home, &source)).await??;
    let staged = stage_restored_settings(&previous).await;
    reconcile_archive(staged, &previous, super::config::apply_archive_settings, || {
        clash.discard();
        profiles.discard();
        verge.discard();
        restore.rollback()
    })
    .await?;
    clash.apply();
    profiles.apply();
    verge.apply();
    restore.commit();
    Handle::refresh_verge();
    Handle::refresh_clash();
    Handle::refresh_profiles();
    if let Err(err) = AutoBackupManager::global().refresh_settings().await {
        logging!(warn, Type::Backup, "Failed to refresh automatic backup settings: {err}");
    }
    Ok(())
}

/// Create a backup and upload to WebDAV
pub async fn create_backup_and_upload_webdav() -> Result<()> {
    let (file_name, temp_file_path) = backup::create_backup().await.map_err(|err| {
        logging!(error, Type::Backup, "Failed to create backup: {err:#?}");
        err
    })?;

    if let Err(err) = backup::WebDavClient::global()
        .upload(temp_file_path.clone(), file_name)
        .await
    {
        logging!(error, Type::Backup, "Failed to upload to WebDAV: {err:#?}");
        // 上传失败时重置客户端缓存
        backup::WebDavClient::global().reset();
        let _ = temp_file_path.remove_if_exists().await;
        return Err(err);
    }

    if let Err(err) = temp_file_path.remove_if_exists().await {
        logging!(warn, Type::Backup, "Failed to remove temp file: {err:#?}");
    }

    Ok(())
}

/// List WebDAV backups
pub async fn list_wevdav_backup() -> Result<Vec<ListFile>> {
    backup::WebDavClient::global().list().await.map_err(|err| {
        logging!(error, Type::Backup, "Failed to list WebDAV backup files: {err:#?}");
        err
    })
}

/// Delete WebDAV backup
pub async fn delete_webdav_backup(filename: String) -> Result<()> {
    backup_archive::validate_name(&filename)?;
    backup::WebDavClient::global().delete(filename).await.map_err(|err| {
        logging!(error, Type::Backup, "Failed to delete WebDAV backup file: {err:#?}");
        err
    })
}

/// Restore WebDAV backup
pub async fn restore_webdav_backup(filename: String) -> Result<()> {
    backup_archive::validate_name(&filename)?;
    let staging = tempfile::tempdir()?;
    let file = staging.path().join("download.zip");
    backup::WebDavClient::global().download(filename, file.clone()).await?;
    restore_archive(file).await
}

/// Create a backup and save to local storage
pub async fn create_local_backup() -> Result<()> {
    create_local_backup_with_namer(|name| name.to_string().into())
        .await
        .map(|_| ())
}

pub async fn create_local_backup_with_namer<F>(namer: F) -> Result<String>
where
    F: FnOnce(&str) -> String,
{
    let (file_name, temp_file_path) = backup::create_backup().await.map_err(|err| {
        logging!(error, Type::Backup, "Failed to create local backup: {err:#?}");
        err
    })?;

    let backup_dir = local_backup_dir()?;
    let final_name = namer(file_name.as_str());
    let target_path = backup_dir.join(final_name.as_str());

    if let Err(err) = move_file(temp_file_path.clone(), target_path.clone()).await {
        logging!(error, Type::Backup, "Failed to move local backup file: {err:#?}");
        // 清理临时文件
        if let Err(clean_err) = temp_file_path.remove_if_exists().await {
            logging!(
                warn,
                Type::Backup,
                "Failed to remove temp backup file after move error: {clean_err:#?}"
            );
        }
        return Err(err);
    }

    Ok(final_name)
}

/// Import an existing backup file into the local backup directory
pub async fn import_local_backup(source: String) -> Result<String> {
    let source_path = PathBuf::from(source.as_str());
    if !source_path.exists() {
        return Err(anyhow!("Backup file not found: {source}"));
    }
    if !source_path.is_file() {
        return Err(anyhow!("Backup path is not a file: {source}"));
    }

    let ext = source_path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "zip" {
        return Err(anyhow!("Only .zip backup files are supported"));
    }

    let file_name = source_path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow!("Invalid backup file name"))?;

    backup_archive::validate_name(file_name)?;
    let backup_dir = local_backup_dir()?;
    let target_path = backup_dir.join(file_name);

    if target_path == source_path {
        // Already located in the backup directory
        return Ok(file_name.to_string().into());
    }

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).await?;
    }

    if target_path.exists() {
        return Err(anyhow!("Backup file already exists: {file_name}"));
    }

    fs::copy(&source_path, &target_path)
        .await
        .map_err(|err| anyhow!("Failed to import backup file: {err:#?}"))?;

    Ok(file_name.to_string().into())
}

async fn move_file(from: PathBuf, to: PathBuf) -> Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).await?;
    }

    match fs::rename(&from, &to).await {
        Ok(_) => Ok(()),
        Err(rename_err) => {
            // Attempt copy + remove as fallback, covering cross-device moves
            logging!(
                warn,
                Type::Backup,
                "Failed to rename backup file directly, fallback to copy/remove: {rename_err:#?}"
            );
            fs::copy(&from, &to)
                .await
                .map_err(|err| anyhow!("Failed to copy backup file: {err:#?}"))?;
            fs::remove_file(&from)
                .await
                .map_err(|err| anyhow!("Failed to remove temp backup file: {err:#?}"))?;
            Ok(())
        }
    }
}

/// List local backups
pub async fn list_local_backup() -> Result<Vec<LocalBackupFile>> {
    let backup_dir = local_backup_dir()?;
    if !backup_dir.exists() {
        return Ok(vec![]);
    }

    let mut backups = Vec::new();
    let mut dir = fs::read_dir(&backup_dir).await?;
    while let Some(entry) = dir.next_entry().await? {
        let path = entry.path();
        let metadata = entry.metadata().await?;
        if !metadata.is_file() {
            continue;
        }

        let file_name = match path.file_name().and_then(|name| name.to_str()) {
            Some(name) => name,
            None => continue,
        };
        let last_modified = metadata
            .modified()
            .map(|time| chrono::DateTime::<Utc>::from(time).to_rfc3339())
            .unwrap_or_default();
        backups.push(LocalBackupFile {
            filename: file_name.into(),
            path: path.to_string_lossy().into(),
            last_modified: last_modified.into(),
            content_length: metadata.len(),
        });
    }

    backups.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(backups)
}

/// Delete local backup
pub async fn delete_local_backup(filename: String) -> Result<()> {
    backup_archive::validate_name(&filename)?;
    let backup_dir = local_backup_dir()?;
    let target_path = backup_dir.join(filename.as_str());
    if !target_path.exists() {
        logging!(warn, Type::Backup, "Local backup file not found: {}", filename);
        return Ok(());
    }
    target_path.remove_if_exists().await?;
    Ok(())
}

/// Restore local backup
pub async fn restore_local_backup(filename: String) -> Result<()> {
    backup_archive::validate_name(&filename)?;
    let backup_dir = local_backup_dir()?;
    let target_path = backup_dir.join(filename.as_str());
    if !target_path.exists() {
        return Err(anyhow!("Backup file not found: {}", filename));
    }

    restore_archive(target_path).await
}

/// Export local backup file to user selected destination
pub async fn export_local_backup(filename: String, destination: String) -> Result<()> {
    backup_archive::validate_name(&filename)?;
    let backup_dir = local_backup_dir()?;
    let source_path = backup_dir.join(filename.as_str());
    if !source_path.exists() {
        return Err(anyhow!("Backup file not found: {}", filename));
    }

    let dest_path = PathBuf::from(destination.as_str());
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).await?;
    }

    fs::copy(&source_path, &dest_path)
        .await
        .map(|_| ())
        .map_err(|err| anyhow!("Failed to export backup file: {err:#?}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn failed_restore_reapplies_previous_profile_only_after_disk_rollback() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("profiles.yaml");
        let settings = IVerge {
            enable_tun_mode: Some(false),
            enable_system_proxy: Some(false),
            ..IVerge::default()
        };
        for fail in [false, true] {
            std::fs::write(&file, "current: new")?;
            let mut seen = Vec::new();
            let result = reconcile_archive(
                Ok(settings.clone()),
                &settings,
                async |target| {
                    assert_eq!(target.enable_tun_mode, Some(false));
                    assert_eq!(target.enable_system_proxy, Some(false));
                    seen.push(std::fs::read_to_string(&file)?);
                    ensure!(!fail || seen.len() != 1, "rejected by mock runtime");
                    Ok(())
                },
                || {
                    std::fs::write(&file, "current: old")?;
                    Ok(())
                },
            )
            .await;
            if fail {
                assert!(result.is_err());
                assert_eq!(seen, ["current: new", "current: old"]);
            } else {
                result?;
                assert_eq!(seen, ["current: new"]);
            }
        }
        Ok(())
    }
}
