//! Use the same allowlist and validation for local and WebDAV backups.
//! The live directory never serves as an extraction destination.
use crate::{
    config::{IProfiles, IVerge},
    constants::files::DNS_CONFIG,
    utils::dirs::{CLASH_CONFIG, PROFILE_YAML, VERGE_CONFIG},
};
use anyhow::{Context as _, Result, ensure};
use serde_yaml_ng::Mapping;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read as _, Write as _},
    path::{Path, PathBuf},
};
use tempfile::{NamedTempFile, TempDir};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

pub const MAX_SIZE: u64 = 256 * 1024 * 1024;
const MAX_FILES: usize = 4096;
pub static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn validate_name(name: &str) -> Result<()> {
    ensure!(
        basename(name) && name.to_ascii_lowercase().ends_with(".zip"),
        "Invalid backup filename"
    );
    Ok(())
}

fn basename(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with([' ', '.'])
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

fn profile_file(name: &str) -> bool {
    basename(name) && (name.ends_with(".yaml") || name.ends_with(".yml") || name.ends_with(".js"))
}

fn regular(path: &Path) -> Result<u64> {
    let metadata = path.symlink_metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= MAX_SIZE,
        "Invalid file {}",
        path.display()
    );
    Ok(metadata.len())
}

fn validate(directory: &Path) -> Result<(Vec<String>, Vec<u8>, Vec<u8>)> {
    let profiles_path = directory.join("profiles");
    ensure!(profiles_path.symlink_metadata()?.is_dir(), "Invalid profiles directory");
    let mut files = vec![CLASH_CONFIG.to_owned()];
    if directory.join(DNS_CONFIG).try_exists()? {
        files.push(DNS_CONFIG.to_owned());
    }
    for file in &files {
        regular(&directory.join(file))?;
        let _: Mapping = serde_yaml_ng::from_reader(File::open(directory.join(file))?)?;
    }
    let settings = directory.join(VERGE_CONFIG);
    regular(&settings)?;
    let mut verge: IVerge = serde_yaml_ng::from_reader(File::open(settings)?)?;
    verge.webdav_url = None;
    verge.webdav_username = None;
    verge.webdav_password = None;

    let index = directory.join(PROFILE_YAML);
    regular(&index)?;
    let mut profiles: IProfiles = serde_yaml_ng::from_reader(File::open(index)?)?;
    let mut seen = HashSet::new();
    let mut uids = HashSet::new();
    let mut managed = HashSet::new();
    let mut managed_parts = HashSet::new();
    let mut retained_parts = HashSet::new();
    let items = profiles.items.get_or_insert_with(Vec::new);
    items.retain(|item| {
        let owned = item.uid.as_deref() == Some("xboard-subscription-profile")
            || (item.itype.as_deref() == Some("local")
                && item.desc.as_deref() == Some("由云端订阅服务生成，连接前会重新校验套餐和节点。"));
        if let Some(options) = &item.option {
            let parts = if owned { &mut managed_parts } else { &mut retained_parts };
            for part in [
                &options.merge,
                &options.script,
                &options.rules,
                &options.proxies,
                &options.groups,
            ]
            .into_iter()
            .flatten()
            {
                parts.insert(part.clone());
            }
        }
        if owned {
            if profiles.current == item.uid {
                profiles.current = None;
            }
            if let Some(file) = &item.file {
                managed.insert(file.to_lowercase());
            }
        }
        !owned
    });
    // Exclude per-subscription rules/scripts as well, unless another profile
    // needs them. A linked user profile or global override must be retained.
    items.retain(|item| {
        let Some(uid) = &item.uid else {
            return true;
        };
        let owned = managed_parts.contains(uid)
            && !retained_parts.contains(uid)
            && !matches!(uid.as_str(), "Merge" | "Script")
            && !matches!(item.itype.as_deref(), Some("local" | "remote"));
        if owned && let Some(file) = &item.file {
            managed.insert(file.to_lowercase());
        }
        !owned
    });
    for item in items {
        let uid = item.uid.as_deref().context("Missing profile ID")?;
        ensure!(
            !uid.is_empty() && uids.insert(uid.to_owned()),
            "Invalid or duplicate profile ID"
        );
        let file = item.file.as_deref().context("Missing profile filename")?;
        ensure!(
            profile_file(file) && !managed.contains(&file.to_lowercase()),
            "Invalid or shared managed profile path"
        );
        if seen.insert(file.to_lowercase()) {
            regular(&profiles_path.join(file))?;
            files.push(format!("profiles/{file}"));
        } else {
            ensure!(
                files.contains(&format!("profiles/{file}")),
                "Conflicting profile filenames"
            );
        }
    }
    if let Some(current) = &profiles.current {
        ensure!(uids.contains(current.as_str()), "Active profile missing from backup");
    }
    ensure!(files.len() + 3 <= MAX_FILES, "Too many backup files");
    Ok((
        files,
        serde_yaml_ng::to_string(&verge)?.into_bytes(),
        serde_yaml_ng::to_string(&profiles)?.into_bytes(),
    ))
}

pub fn create(home: &Path) -> Result<PathBuf> {
    let (files, settings, profiles) = validate(home)?;
    let mut tmp = NamedTempFile::new()?;
    let mut zip = ZipWriter::new(tmp.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.add_directory("profiles/", options)?;
    for name in files {
        let path = home.join(&name);
        let length = regular(&path)?;
        zip.start_file(name, options)?;
        ensure!(
            io::copy(&mut File::open(path)?.take(length + 1), &mut zip)? == length,
            "Backup file changed while reading"
        );
    }
    for (name, bytes) in [(VERGE_CONFIG, settings), (PROFILE_YAML, profiles)] {
        zip.start_file(name, options)?;
        zip.write_all(&bytes)?;
    }
    zip.finish()?.sync_all()?;
    regular(tmp.path())?;
    Ok(tmp.into_temp_path().keep()?)
}

pub struct Restore {
    home: PathBuf,
    stage: Option<TempDir>,
    saved: Vec<(PathBuf, Option<PathBuf>)>,
}

impl Restore {
    pub fn prepare(home: PathBuf, source: &Path) -> Result<Self> {
        regular(source)?;
        let stage = tempfile::tempdir_in(&home)?;
        let base = stage.path();
        fs::create_dir(base.join("profiles"))?;
        let mut zip = ZipArchive::new(File::open(source)?)?;
        ensure!(zip.len() <= MAX_FILES, "Too many files");
        let mut remaining = MAX_SIZE;
        let mut names = HashSet::new();
        for i in 0..zip.len() {
            let entry = zip.by_index(i)?;
            let name = entry.name();
            ensure!(names.insert(name.to_lowercase()), "Duplicate backup entry");
            if entry.is_dir() && name == "profiles/" {
                continue;
            }
            ensure!(
                entry.is_file()
                    && ([CLASH_CONFIG, VERGE_CONFIG, PROFILE_YAML, DNS_CONFIG].contains(&name)
                        || name.strip_prefix("profiles/").is_some_and(profile_file)),
                "Unexpected backup entry"
            );
            let size = entry.size();
            ensure!(size <= remaining, "Backup is too large");
            let mut out = File::create_new(base.join(name))?;
            ensure!(
                io::copy(&mut entry.take(size + 1), &mut out)? == size,
                "Invalid file length"
            );
            remaining -= size;
        }
        let (mut files, settings, profiles) = validate(base)?;
        fs::write(base.join(VERGE_CONFIG), settings)?;
        fs::write(base.join(PROFILE_YAML), profiles)?;
        files.extend([PROFILE_YAML.to_owned(), VERGE_CONFIG.to_owned()]);
        fs::create_dir_all(home.join("profiles"))?;
        ensure!(
            home.join("profiles").symlink_metadata()?.is_dir(),
            "Invalid live profile directory"
        );
        let mut restore = Self {
            home,
            stage: Some(stage),
            saved: vec![],
        };
        if let Err(err) = restore.install(files) {
            restore.rollback().context("Failed to undo partial restore")?;
            return Err(err);
        }
        Ok(restore)
    }

    fn install(&mut self, files: Vec<String>) -> Result<()> {
        let base = self.stage.as_ref().context("No restore directory")?.path();
        for (i, name) in files.into_iter().enumerate() {
            let dest = self.home.join(&name);
            let old = if dest.try_exists()? {
                regular(&dest)?;
                let path = base.join(format!("old-{i}"));
                fs::rename(&dest, &path)?;
                Some(path)
            } else {
                ensure!(dest.symlink_metadata().is_err(), "Invalid restore destination");
                None
            };
            self.saved.push((dest.clone(), old));
            fs::rename(base.join(name), dest)?;
        }
        Ok(())
    }

    pub fn commit(mut self) {
        self.saved.clear();
    }

    pub fn rollback(&mut self) -> Result<()> {
        let mut failure = None;
        for (dest, old) in self.saved.drain(..).rev() {
            let result = (|| -> io::Result<()> {
                if dest.try_exists()? {
                    fs::remove_file(&dest)?;
                }
                if let Some(path) = old {
                    fs::rename(path, &dest)?;
                }
                Ok(())
            })();
            if let Err(err) = result {
                failure = Some(err);
            }
        }
        if let Some(err) = failure
            && let Some(stage) = self.stage.take()
        {
            return Err(err).with_context(|| format!("Original files retained in {}", stage.keep().display()));
        }
        Ok(())
    }
}

impl Drop for Restore {
    fn drop(&mut self) {
        let _ = self.rollback();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Result<TempDir> {
        let dir = tempfile::tempdir()?;
        let home = dir.path();
        fs::create_dir(home.join("profiles"))?;
        fs::write(home.join("profiles/L1.yaml"), "proxies: []")?;
        fs::write(home.join("profiles/owned.yaml"), "secret-servers")?;
        fs::write(home.join("profiles/orphan.yaml"), "orphan-secret")?;
        fs::write(home.join("profiles/p1.yaml"), "secret-proxies")?;
        fs::write(home.join(CLASH_CONFIG), "mode: rule")?;
        fs::write(home.join(VERGE_CONFIG), "webdav_password: secret")?;
        fs::write(
            home.join(PROFILE_YAML),
            "current: xboard-subscription-profile\nitems:\n - {uid: L1, type: local, file: L1.yaml}\n - {uid: xboard-subscription-profile, type: local, file: owned.yaml, url: secret-url, option: {proxies: p1}}\n - {uid: p1, type: proxies, file: p1.yaml}\n",
        )?;
        Ok(dir)
    }

    #[test]
    fn removes_managed_data_and_preserves_offline_profiles() -> Result<()> {
        let dir = fixture()?;
        let home = dir.path();
        let archive = create(home)?;
        let content = fs::read(&archive)?;
        assert!(!String::from_utf8_lossy(&content).contains("secret"));
        fs::write(home.join("profiles/L1.yaml"), "replaced")?;
        Restore::prepare(home.to_owned(), &archive)?.commit();
        fs::remove_file(archive)?;
        assert_eq!(fs::read_to_string(home.join("profiles/L1.yaml"))?, "proxies: []");
        let index: IProfiles = serde_yaml_ng::from_reader(File::open(home.join(PROFILE_YAML))?)?;
        assert_eq!(index.current, None);
        assert_eq!(index.items.unwrap_or_default().len(), 1);
        Ok(())
    }

    #[test]
    fn failed_apply_and_partial_install_restore_previous_files() -> Result<()> {
        let dir = fixture()?;
        let home = dir.path();
        let archive = create(home)?;
        fs::write(home.join(CLASH_CONFIG), "original")?;
        drop(Restore::prepare(home.to_owned(), &archive)?);
        assert_eq!(fs::read_to_string(home.join(CLASH_CONFIG))?, "original");
        fs::remove_file(home.join(PROFILE_YAML))?;
        fs::create_dir(home.join(PROFILE_YAML))?;
        assert!(Restore::prepare(home.to_owned(), &archive).is_err());
        assert_eq!(fs::read_to_string(home.join(CLASH_CONFIG))?, "original");
        fs::remove_file(archive)?;
        Ok(())
    }

    #[test]
    fn rejects_missing_invalid_and_unsafe_inputs_before_writing() -> Result<()> {
        let dir = fixture()?;
        let home = dir.path();
        fs::remove_file(home.join("profiles/L1.yaml"))?;
        assert!(create(home).is_err());
        for (key, value) in [
            ("profiles/../other.yaml", "bad"),
            (VERGE_CONFIG, "field: ["),
            (PROFILE_YAML, "[]"),
        ] {
            let archive = NamedTempFile::new()?;
            let mut zip = ZipWriter::new(archive.reopen()?);
            for (name, text) in [
                (CLASH_CONFIG, "mode: direct"),
                (VERGE_CONFIG, "{}"),
                (PROFILE_YAML, "items: []"),
            ] {
                zip.start_file(name, SimpleFileOptions::default())?;
                zip.write_all(if name == key { value.as_bytes() } else { text.as_bytes() })?;
            }
            if key.contains("..") {
                zip.start_file(key, SimpleFileOptions::default())?;
                zip.write_all(value.as_bytes())?;
            }
            zip.finish()?;
            assert!(Restore::prepare(home.to_owned(), archive.path()).is_err());
            assert_eq!(fs::read_to_string(home.join(CLASH_CONFIG))?, "mode: rule");
        }
        for name in ["../restore.zip", "C:\\restore.zip", "a/b.zip", "config.yaml"] {
            assert!(validate_name(name).is_err());
        }
        Ok(())
    }
}
