use clash_verge_logging::{Type, logging};

use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::Mutex;

static DNS_UPDATE: Mutex<()> = Mutex::const_new(());
static REVISION: AtomicU64 = AtomicU64::new(0);

pub fn sync_running_dns() {
    let revision = REVISION.fetch_add(1, Ordering::AcqRel) + 1;
    tokio::spawn(async move {
        let _guard = DNS_UPDATE.lock().await;
        if revision != REVISION.load(Ordering::Acquire) || crate::core::handle::Handle::global().is_exiting() {
            return;
        }
        let runtime = crate::config::Config::runtime().await.latest_arc();
        let Some(config) = &runtime.config else { return };
        let enabled = config
            .get("tun")
            .and_then(|v| v.get("enable"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let fake_ip = config
            .get("dns")
            .and_then(|v| v.get("enhanced-mode"))
            .and_then(|v| v.as_str())
            .unwrap_or("fake-ip")
            == "fake-ip";
        restore_dns_inner().await;
        if enabled
            && fake_ip
            && revision == REVISION.load(Ordering::Acquire)
            && !crate::core::handle::Handle::global().is_exiting()
        {
            set_public_dns("114.114.114.114".to_owned()).await;
        }
    });
}

async fn set_public_dns(dns_server: String) {
    use crate::{core::handle, utils::dirs};
    use tauri_plugin_shell::ShellExt as _;
    let app_handle = handle::Handle::app_handle();

    logging!(info, Type::Config, "try to set system dns");
    let resource_dir = match dirs::app_resources_dir() {
        Ok(dir) => dir,
        Err(e) => {
            logging!(error, Type::Config, "Failed to get resource directory: {}", e);
            return;
        }
    };
    let script = resource_dir.join("set_dns.sh");
    if !script.exists() {
        logging!(error, Type::Config, "set_dns.sh not found");
        return;
    }
    let script = script.to_string_lossy().into_owned();
    match app_handle
        .shell()
        .command("bash")
        .args([script, dns_server])
        .current_dir(resource_dir)
        .status()
        .await
    {
        Ok(status) => {
            if status.success() {
                logging!(info, Type::Config, "set system dns successfully");
            } else {
                let code = status.code().unwrap_or(-1);
                logging!(error, Type::Config, "set system dns failed: {code}");
            }
        }
        Err(err) => {
            logging!(error, Type::Config, "set system dns failed: {err}");
        }
    }
}

#[cfg(target_os = "macos")]
pub async fn restore_public_dns() {
    REVISION.fetch_add(1, Ordering::AcqRel);
    let _guard = DNS_UPDATE.lock().await;
    restore_dns_inner().await;
}

async fn restore_dns_inner() {
    use crate::{core::handle, utils::dirs};
    use tauri_plugin_shell::ShellExt as _;
    let app_handle = handle::Handle::app_handle();
    logging!(info, Type::Config, "try to unset system dns");
    let resource_dir = match dirs::app_resources_dir() {
        Ok(dir) => dir,
        Err(e) => {
            logging!(error, Type::Config, "Failed to get resource directory: {}", e);
            return;
        }
    };
    let script = resource_dir.join("unset_dns.sh");
    if !script.exists() {
        logging!(error, Type::Config, "unset_dns.sh not found");
        return;
    }
    let script = script.to_string_lossy().into_owned();
    match app_handle
        .shell()
        .command("bash")
        .args([script])
        .current_dir(resource_dir)
        .status()
        .await
    {
        Ok(status) => {
            if status.success() {
                logging!(info, Type::Config, "unset system dns successfully");
            } else {
                let code = status.code().unwrap_or(-1);
                logging!(error, Type::Config, "unset system dns failed: {code}");
            }
        }
        Err(err) => {
            logging!(error, Type::Config, "unset system dns failed: {err}");
        }
    }
}
