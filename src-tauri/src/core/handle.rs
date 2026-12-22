use crate::{APP_HANDLE, singleton};
use smartstring::alias::String;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;
use tauri_plugin_mihomo::{Mihomo, MihomoExt as _};
use tokio::sync::RwLockReadGuard;

use super::notification::{FrontendEvent, NotificationSystem};

#[derive(Debug)]
pub struct Handle {
    is_exiting: AtomicBool,
    exit_cleaned: tokio::sync::watch::Sender<bool>,
}

impl Default for Handle {
    fn default() -> Self {
        Self {
            is_exiting: AtomicBool::new(false),
            exit_cleaned: tokio::sync::watch::Sender::new(false),
        }
    }
}

singleton!(Handle, HANDLE);

impl Handle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn app_handle() -> &'static AppHandle {
        #[allow(clippy::expect_used)]
        APP_HANDLE.get().expect("App handle not initialized")
    }

    pub async fn mihomo() -> RwLockReadGuard<'static, Mihomo> {
        Self::app_handle().mihomo().read().await
    }

    pub fn refresh_clash() {
        Self::send_event(FrontendEvent::RefreshClash);
    }

    pub fn refresh_verge() {
        Self::send_event(FrontendEvent::RefreshVerge);
    }

    pub fn request_tun_setup(action: &'static str) {
        Self::send_event(FrontendEvent::RequestTunSetup(action));
    }

    pub fn refresh_proxy_config() {
        Self::send_event(FrontendEvent::RefreshProxyConfig);
    }

    pub fn refresh_profiles() {
        Self::send_event(FrontendEvent::RefreshProfiles);
    }

    pub fn notify_profile_changed(profile_id: &String) {
        Self::send_event(FrontendEvent::ProfileChanged {
            current_profile_id: profile_id,
        });
    }

    pub fn notify_timer_updated(profile_index: &String) {
        Self::send_event(FrontendEvent::TimerUpdated { profile_index });
    }

    pub fn notify_profile_update_started(uid: &String) {
        Self::send_event(FrontendEvent::ProfileUpdateStarted { uid });
    }

    pub fn notify_profile_update_completed(uid: &String) {
        Self::send_event(FrontendEvent::ProfileUpdateCompleted { uid });
    }

    pub fn notice_message<S: AsRef<str>, M: Into<String>>(status: S, msg: M) {
        let status_str = status.as_ref();
        let msg_str = msg.into();

        Self::send_event(FrontendEvent::NoticeMessage {
            status: status_str,
            message: msg_str,
        });
    }

    /// Only one of quit, restart and session shutdown may start cleanup.
    pub fn try_begin_exit(&self) -> bool {
        !self.is_exiting.swap(true, Ordering::AcqRel)
    }

    pub fn mark_exit_cleaned(&self) {
        self.exit_cleaned.send_replace(true);
    }

    // Windows can deliver Exit without ExitRequested, or during a quit or restart.
    // Late callbacks must see completion even when no one was waiting at the time.
    pub async fn finish_exit_once(&self, cleanup: impl Future<Output = bool>) {
        if self.try_begin_exit() {
            cleanup.await;
            self.mark_exit_cleaned();
        } else {
            let mut done = self.exit_cleaned.subscribe();
            let _ = done.wait_for(|finished| *finished).await;
        }
    }

    pub fn is_exiting(&self) -> bool {
        self.is_exiting.load(Ordering::Acquire)
    }

    fn send_event(event: FrontendEvent) {
        let handle = Self::global();
        if handle.is_exiting() {
            return;
        }

        NotificationSystem::send_event(event);
    }
}

#[cfg(target_os = "macos")]
impl Handle {
    pub fn set_activation_policy(&self, policy: tauri::ActivationPolicy) -> Result<(), String> {
        Self::app_handle()
            .set_activation_policy(policy)
            .map_err(|e| e.to_string().into())
    }

    pub fn set_activation_policy_regular(&self) {
        let _ = self.set_activation_policy(tauri::ActivationPolicy::Regular);
    }

    pub fn set_activation_policy_accessory(&self) {
        let _ = self.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
}

#[cfg(test)]
mod exit_tests {
    use super::Handle;
    use tokio::time::{Duration, timeout};

    #[test]
    fn concurrent_requests_only_start_one_cleanup() {
        let handle = Handle::new();
        assert!(!handle.is_exiting());
        let winners = std::thread::scope(|scope| {
            let requests: Vec<_> = (0..16).map(|_| scope.spawn(|| handle.try_begin_exit())).collect();
            requests
                .into_iter()
                .filter_map(|task| task.join().ok())
                .filter(|won| *won)
                .count()
        });
        assert_eq!(winners, 1);
        assert!(handle.is_exiting());
    }

    #[tokio::test]
    async fn session_end_without_a_quit_request_runs_cleanup_once() {
        let handle = Handle::new();
        let calls = std::cell::Cell::new(0);
        let cleanup = || async {
            assert!(handle.is_exiting());
            calls.set(calls.get() + 1);
            true
        };
        timeout(Duration::from_secs(1), async {
            handle.finish_exit_once(cleanup()).await;
            handle.finish_exit_once(cleanup()).await;
        })
        .await
        .expect("late exit callback should see earlier cleanup");
        assert_eq!(calls.get(), 1);
    }

    #[tokio::test]
    async fn session_end_joins_a_quit_already_in_progress() {
        let handle = Handle::new();
        assert!(handle.try_begin_exit());
        let pending = handle.finish_exit_once(async { panic!("duplicate cleanup") });
        tokio::pin!(pending);
        tokio::select! {
            biased;
            () = &mut pending => panic!("cleanup still in progress"),
            () = tokio::task::yield_now() => handle.mark_exit_cleaned(),
        }
        timeout(Duration::from_secs(1), pending)
            .await
            .expect("exit should resume");
    }
}
