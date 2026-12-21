use crate::utils::window_manager::WindowManager;
use clash_verge_logging::{Type, logging};
use serde_json::json;
use smartstring::alias::String;

use tauri::Emitter as _;

#[derive(Debug)]
pub enum FrontendEvent<'a> {
    RefreshClash,
    RefreshVerge,
    RefreshProfiles,
    RefreshProxyConfig,
    RequestTunSetup(&'static str),
    NoticeMessage { status: &'a str, message: String },
    ProfileChanged { current_profile_id: &'a String },
    TimerUpdated { profile_index: &'a String },
    ProfileUpdateStarted { uid: &'a String },
    ProfileUpdateCompleted { uid: &'a String },
}

#[derive(Debug)]
pub struct NotificationSystem {}

impl NotificationSystem {
    fn serialize_event(event: FrontendEvent) -> (&'static str, Result<serde_json::Value, serde_json::Error>) {
        match event {
            FrontendEvent::RefreshClash => ("muacloud://refresh-clash-config", Ok(json!("yes"))),
            FrontendEvent::RefreshVerge => ("muacloud://refresh-verge-config", Ok(json!("yes"))),
            FrontendEvent::RequestTunSetup(action) => ("muacloud://prepare-tun", Ok(json!(action))),
            FrontendEvent::RefreshProxyConfig => ("muacloud://refresh-proxy-config", Ok(json!(null))),
            FrontendEvent::RefreshProfiles => ("muacloud://refresh-profiles", Ok(json!("yes"))),
            FrontendEvent::NoticeMessage { status, message } => {
                ("muacloud://notice-message", serde_json::to_value((status, message)))
            }
            FrontendEvent::ProfileChanged { current_profile_id } => ("profile-changed", Ok(json!(current_profile_id))),
            FrontendEvent::TimerUpdated { profile_index } => ("muacloud://timer-updated", Ok(json!(profile_index))),
            FrontendEvent::ProfileUpdateStarted { uid } => ("profile-update-started", Ok(json!({ "uid": uid }))),
            FrontendEvent::ProfileUpdateCompleted { uid } => ("profile-update-completed", Ok(json!({ "uid": uid }))),
        }
    }

    pub(crate) fn send_event(event: FrontendEvent) {
        let (event_name, Ok(payload)) = Self::serialize_event(event) else {
            return;
        };
        // WebView2 may hold its dispatcher while a native call is in progress.
        // Queue the notification without synchronously waiting for that window.
        let Some(app) = crate::APP_HANDLE.get() else { return };
        if let Err(err) = app.run_on_main_thread(move || {
            if let Some(window) = WindowManager::get_main_window()
                && let Err(err) = window.emit(event_name, payload)
            {
                logging!(warn, Type::Frontend, "Event emit failed: {err}");
            }
        }) {
            logging!(warn, Type::Frontend, "Event dispatch failed: {err}");
        }
    }
}
