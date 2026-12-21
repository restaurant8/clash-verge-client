use std::sync::Arc;

use crate::core::{CoreManager, manager::RunningMode};

/// 获取当前内核运行模式
#[tauri::command]
pub async fn get_running_mode() -> Result<Arc<RunningMode>, String> {
    Ok(CoreManager::global().get_running_mode())
}

/// Resolve the configured service host using the OS resolver, without
/// sending credentials or downloading any content.
#[tauri::command]
pub async fn check_service_dns(url: String) -> bool {
    let Ok(endpoint) = tauri::Url::parse(&url) else {
        return false;
    };
    if !matches!(endpoint.scheme(), "https" | "http") {
        return false;
    }
    let Some(host) = endpoint.host_str() else {
        return false;
    };
    let lookup = tokio::net::lookup_host((host, 443));
    match tokio::time::timeout(std::time::Duration::from_secs(4), lookup).await {
        Ok(Ok(mut addresses)) => addresses.next().is_some(),
        _ => false,
    }
}

#[tauri::command]
pub async fn set_tray_summary(node: String, remaining: String) -> Result<(), String> {
    if crate::core::tray::set_summary(&node, &remaining) {
        crate::cmd::sync_tray_proxy_selection()
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn dns_check_rejects_non_web_urls() {
        assert!(!super::check_service_dns("file:///tmp/test".into()).await);
        assert!(!super::check_service_dns("bad input".into()).await);
        assert!(super::check_service_dns("https://127.0.0.1".into()).await);
    }
}
