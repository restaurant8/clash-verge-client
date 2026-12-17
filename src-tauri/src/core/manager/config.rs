use super::CoreManager;
use crate::{
    config::{Config, ConfigType, runtime::IRuntime},
    constants::timing,
    core::{
        handle,
        validate::{CoreConfigValidator, ValidationOutcome, ValidationSkipReason},
    },
    utils::{dirs, help},
};
use anyhow::{Result, anyhow};
use clash_verge_logging::{Type, logging};
use scopeguard::defer;
use smartstring::alias::String;
use std::{collections::HashSet, path::PathBuf, time::Instant};
use tauri_plugin_mihomo::Error as MihomoError;

impl CoreManager {
    pub async fn use_default_config(&self, error_key: &str, error_msg: &str) -> Result<()> {
        use crate::constants::files::RUNTIME_CONFIG;

        let runtime_path = dirs::app_home_dir()?.join(RUNTIME_CONFIG);
        let clash_config = &Config::clash().await.latest_arc().0;

        Config::runtime().await.edit_draft(|d| {
            *d = IRuntime {
                config: Some(clash_config.to_owned()),
                exists_keys: HashSet::new(),
                chain_logs: Default::default(),
            }
        });

        help::save_yaml(&runtime_path, &clash_config, Some("# MuaCloud Runtime")).await?;
        handle::Handle::notice_message(error_key, error_msg);
        Ok(())
    }

    pub(crate) async fn apply_clash_patch(&self, patch: &serde_yaml_ng::Mapping) -> Result<()> {
        if handle::Handle::global().is_exiting() || !self.try_start_config_update() {
            return Err(anyhow!("内核配置正在更新，请稍后重试"));
        }
        defer! { self.finish_config_update(); }
        let clash = Config::clash().await;
        let runtime = Config::runtime().await;
        // Discard on every early return, including cancelled futures. Once
        // applied, the draft is empty and discard is a no-op.
        defer! {
            clash.discard();
            runtime.discard();
        }
        clash.edit_draft(|d| d.patch_config(patch));
        Config::generate().await?;
        let outcome = CoreConfigValidator::global().validate_config_outcome().await?;
        if !outcome.is_valid() {
            return Err(anyhow!("{outcome}"));
        }
        if patch.contains_key("secret") || patch.contains_key("external-controller") {
            self.restart_core().await?;
            runtime.apply();
            #[cfg(target_os = "macos")]
            crate::utils::resolve::dns::sync_public_dns().await;
        } else {
            self.apply_config(Config::generate_file(ConfigType::Run).await?).await?;
        }
        clash.latest_arc().save_config().await?;
        clash.apply();
        Ok(())
    }

    // Apply a candidate in memory. A failed validation or reload must leave
    // the last working policy on disk, so identical requests can be retried.
    pub(crate) async fn apply_remote_dns_policy(
        &self,
        policy: &serde_yaml_ng::Mapping,
        path: &std::path::Path,
        yaml: &str,
    ) -> Result<ValidationOutcome> {
        if handle::Handle::global().is_exiting() {
            return Err(anyhow!("应用正在退出"));
        }
        if !crate::utils::resolve::is_resolve_done() || !self.try_start_config_update() {
            return Ok(ValidationOutcome::Busy);
        }
        defer! { self.finish_config_update(); }
        let runtime = Config::runtime().await;
        defer! { runtime.discard(); }
        Config::generate_with_dns_policy(Some(policy)).await?;
        let outcome = self.apply_generate_config_inner().await?;
        if !outcome.is_valid() {
            return Ok(outcome);
        }
        if let Err(err) = commit_dns_policy(path, yaml).await {
            if !self.perform_config_update().await?.is_valid() {
                return Err(anyhow!("保存 DNS 策略失败且无法恢复原配置: {err}"));
            }
            return Err(err);
        }
        Ok(outcome)
    }

    pub async fn update_config_forced(&self) -> Result<ValidationOutcome> {
        self.update_config_with_force(true).await
    }

    pub async fn update_config_with_force(&self, force: bool) -> Result<ValidationOutcome> {
        if handle::Handle::global().is_exiting() {
            return Ok(ValidationOutcome::Skipped {
                reason: ValidationSkipReason::Exiting,
            });
        }

        if !self.try_start_config_update() {
            logging!(info, Type::Core, "Configuration update is already running");
            return Ok(ValidationOutcome::Busy);
        }
        defer! {
            self.finish_config_update();
        }

        if !force && !self.should_update_config() {
            logging!(debug, Type::Core, "Skipping config update due to debounce");
            return Ok(ValidationOutcome::Skipped {
                reason: ValidationSkipReason::Debounced,
            });
        }

        if force {
            self.set_last_update(Instant::now());
        }

        self.perform_config_update().await
    }

    pub async fn update_config_checked(&self) -> Result<()> {
        let outcome = self.update_config_forced().await?;
        if outcome.is_valid() {
            Ok(())
        } else {
            Err(anyhow!("{outcome}"))
        }
    }

    fn should_update_config(&self) -> bool {
        let now = Instant::now();
        let last = self.get_last_update();

        if let Some(last_time) = last
            && now.duration_since(*last_time) < timing::CONFIG_UPDATE_DEBOUNCE
        {
            return false;
        }

        self.set_last_update(now);
        true
    }

    async fn perform_config_update(&self) -> Result<ValidationOutcome> {
        if let Err(err) = Config::generate().await {
            let message: String = err.to_string().into();
            Config::runtime().await.discard();
            return Ok(ValidationOutcome::invalid_from_message(message));
        }

        self.apply_generate_config_inner().await
    }

    pub(crate) async fn update_runtime_config<F>(&self, f: F) -> Result<ValidationOutcome>
    where
        F: FnOnce(&mut IRuntime),
    {
        if !self.try_start_config_update() {
            logging!(info, Type::Core, "Configuration update is already running");
            return Ok(ValidationOutcome::Busy);
        }
        defer! {
            self.finish_config_update();
        }

        Config::runtime().await.edit_draft(f);
        self.apply_generate_config_inner().await
    }

    async fn apply_generate_config_inner(&self) -> Result<ValidationOutcome> {
        match CoreConfigValidator::global().validate_config_outcome().await {
            Ok(outcome) if outcome.is_valid() => {
                let run_path = Config::generate_file(ConfigType::Run).await?;
                self.apply_config(run_path).await?;
                Ok(ValidationOutcome::Valid)
            }
            Ok(outcome) => {
                Config::runtime().await.discard();
                Ok(outcome)
            }
            Err(e) => {
                Config::runtime().await.discard();
                Err(e)
            }
        }
    }

    async fn apply_config(&self, path: PathBuf) -> Result<()> {
        let path = dirs::path_to_str(&path)?;
        match self.reload_config(path).await {
            Ok(_) => {
                Config::runtime().await.apply();
                #[cfg(target_os = "macos")]
                crate::utils::resolve::dns::sync_public_dns().await;
                logging!(info, Type::Core, "Configuration applied");
                Ok(())
            }
            Err(err) => {
                logging!(
                    warn,
                    Type::Core,
                    "Failed to apply configuration by mihomo api, restart core to apply it, error msg: {err}"
                );
                match self.restart_core().await {
                    Ok(_) => {
                        Config::runtime().await.apply();
                        #[cfg(target_os = "macos")]
                        crate::utils::resolve::dns::sync_public_dns().await;
                        logging!(info, Type::Core, "Configuration applied after restart");
                        Ok(())
                    }
                    Err(err) => {
                        logging!(error, Type::Core, "Failed to restart core: {}", err);
                        Config::runtime().await.discard();
                        Err(anyhow!("Failed to apply config: {}", err))
                    }
                }
            }
        }
    }

    async fn reload_config(&self, path: &str) -> Result<(), MihomoError> {
        handle::Handle::mihomo().await.reload_config(true, path).await
    }
}

async fn commit_dns_policy(path: &std::path::Path, yaml: &str) -> Result<()> {
    use tokio::fs;
    if yaml.is_empty() {
        fs::remove_file(path).await?;
    } else {
        let staged = path.with_extension(help::get_uid("tmp"));
        if let Err(err) = async {
            fs::write(&staged, yaml).await?;
            fs::rename(&staged, path).await
        }
        .await
        {
            let _ = fs::remove_file(staged).await;
            return Err(err.into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn dns_policy_is_replaced_atomically_and_can_be_explicitly_removed() -> Result<()> {
        let path = std::env::temp_dir().join(help::get_uid("muacloud-dns-"));
        commit_dns_policy(&path, "a: 1.1.1.1").await?;
        commit_dns_policy(&path, "b: 8.8.8.8").await?;
        assert_eq!(tokio::fs::read_to_string(&path).await?, "b: 8.8.8.8");
        commit_dns_policy(&path, "").await?;
        assert!(!path.exists());
        Ok(())
    }
}
