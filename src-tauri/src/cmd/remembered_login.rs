use super::CmdResult;
use serde::Deserialize;

// One fixed entry, independent of caller-supplied email, site or service names.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LoginOperation {
    Read,
    Save(String),
    Clear,
}

#[cfg(any(target_os = "macos", windows))]
fn access(key: &'static str, operation: LoginOperation) -> CmdResult<Option<String>> {
    use keyring::{Entry, Error};
    let entry = Entry::new("com.muacloud.client", key).map_err(|_| "System credential store is unavailable")?;
    match operation {
        LoginOperation::Read => match entry.get_password() {
            Ok(credentials) => Ok(Some(credentials)),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err("Could not read saved login".into()),
        },
        LoginOperation::Save(credentials) => {
            entry.set_password(&credentials).map_err(|_| "Could not save login")?;
            Ok(None)
        }
        LoginOperation::Clear => match entry.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(None),
            Err(_) => Err("Could not remove saved login".into()),
        },
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn access(_: &'static str, _: LoginOperation) -> CmdResult<Option<String>> {
    Err("Unsupported credential store".into())
}

#[tauri::command]
pub async fn remembered_login(window: tauri::WebviewWindow, operation: LoginOperation) -> CmdResult<Option<String>> {
    if window.label() != "main" {
        return Err("Access denied".into());
    }
    tauri::async_runtime::spawn_blocking(move || access("remembered-login", operation))
        .await
        .map_err(|_| "Credential store task failed")?
}

/// Store session data separately so clearing the session never removes a saved password.
#[tauri::command]
pub async fn desktop_session(window: tauri::WebviewWindow, operation: LoginOperation) -> CmdResult<Option<String>> {
    if window.label() != "main" {
        return Err("Access denied".into());
    }
    tauri::async_runtime::spawn_blocking(move || access("desktop-session", operation))
        .await
        .map_err(|_| "Credential store task failed")?
}
