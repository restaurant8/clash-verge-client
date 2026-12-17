use super::{CoreManager, RunningMode};
use crate::cmd::StringifyErr as _;
use crate::config::{Config, IVerge};
use crate::core::handle::Handle;
use crate::core::manager::CLASH_LOGGER;
use crate::core::service::{SERVICE_MANAGER, ServiceStatus};
use anyhow::Result;
use clash_verge_logging::{Type, logging, logging_error};
use scopeguard::defer;
use smartstring::alias::String;
use tauri_plugin_clash_verge_sysinfo;
#[cfg(target_os = "windows")]
use tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin;

#[cfg(any(target_os = "windows", test))]
const fn should_wait_for_service(tun_enabled: bool, service_ready: bool, is_admin: bool) -> bool {
    tun_enabled && !service_ready && !is_admin
}

/// sidecar→service 交接结果
#[cfg(target_os = "windows")]
enum HandoffOutcome {
    /// 服务尚未就绪
    NotReady,
    /// 已完成、已处理失败或无需交接
    Done,
}

#[cfg(any(target_os = "windows", test))]
async fn complete_handoff(
    service: impl Future<Output = Result<()>>,
    fallback: impl Future<Output = Result<()>>,
    unavailable: impl Future<Output = ()>,
) {
    if let Err(err) = service.await {
        logging!(warn, Type::Core, "handoff to service failed: {err}; restarting sidecar");
        if let Err(err) = fallback.await {
            logging!(
                error,
                Type::Core,
                "failed to restart sidecar after handoff failure: {err}"
            );
            unavailable.await;
        }
    }
}

impl CoreManager {
    pub async fn start_core(&self) -> Result<()> {
        let _life = self.lifecycle_lock.lock().await;
        self.start_core_inner().await
    }

    /// 调用者须已持有 `lifecycle_lock`。
    pub(super) async fn start_core_inner(&self) -> Result<()> {
        // 退出中不再启动新内核。
        if Handle::global().is_exiting() {
            return Ok(());
        }

        // 已有内核运行时保持幂等,重启请走 restart_core。
        if !matches!(*self.get_running_mode(), RunningMode::NotRunning) {
            logging!(
                info,
                Type::Core,
                "start_core called while a core is running; treated as no-op"
            );
            return Ok(());
        }

        self.prepare_startup().await;
        defer! {
            self.after_core_process();
        }

        // 等待服务期间可能进入退出;未真正启动时回滚状态。
        if Handle::global().is_exiting() {
            self.set_running_mode(RunningMode::NotRunning);
            return Ok(());
        }

        let result = match *self.get_running_mode() {
            RunningMode::Service => self.start_core_by_service().await,
            RunningMode::NotRunning | RunningMode::Sidecar => self.start_core_by_sidecar().await,
        };

        // 启动失败时回滚 mode,允许后续重试。
        if result.is_err() {
            self.set_running_mode(RunningMode::NotRunning);
            return result;
        }

        // 回退 sidecar 后,后台等待服务就绪再交接
        #[cfg(target_os = "windows")]
        if matches!(*self.get_running_mode(), RunningMode::Sidecar) {
            self.spawn_service_handoff_watcher().await;
        }

        result
    }

    pub async fn stop_core(&self) -> Result<()> {
        let _life = self.lifecycle_lock.lock().await;
        self.stop_core_inner().await
    }

    /// 调用者须已持有 `lifecycle_lock`。
    async fn stop_core_inner(&self) -> Result<()> {
        CLASH_LOGGER.clear_logs().await;
        defer! {
            self.after_core_process();
        }

        match *self.get_running_mode() {
            RunningMode::Service => self.stop_core_by_service().await,
            RunningMode::Sidecar => {
                self.stop_core_by_sidecar();
                Ok(())
            }
            RunningMode::NotRunning => Ok(()),
        }
    }

    pub async fn restart_core(&self) -> Result<()> {
        // 持锁覆盖 stop+start,避免生命周期操作插入。
        let _life = self.lifecycle_lock.lock().await;
        logging!(info, Type::Core, "Restarting core");
        self.stop_core_inner().await?;
        if let Err(err) = self.start_core_inner().await {
            // A failed restart must not leave an active guard forwarding
            // traffic to the old core. The caller owns its config draft.
            logging_error!(Type::Core, crate::core::sysopt::Sysopt::global().reset_sysproxy().await);
            #[cfg(target_os = "macos")]
            logging_error!(Type::Core, crate::utils::resolve::dns::restore_public_dns().await);
            return Err(err);
        }
        Ok(())
    }

    pub async fn change_core(&self, clash_core: &String) -> Result<(), String> {
        if !IVerge::VALID_CLASH_CORES.contains(&clash_core.as_str()) {
            return Err(format!("Invalid clash core: {}", clash_core).into());
        }

        Config::verge().await.edit_draft(|d| {
            d.clash_core = Some(clash_core.to_owned());
        });
        Config::verge().await.apply();

        let verge_data = Config::verge().await.latest_arc();
        verge_data.save_file().await.map_err(|e| e.to_string())?;

        self.update_config_checked().await.stringify_err()?;
        Ok(())
    }

    async fn prepare_startup(&self) {
        #[cfg(target_os = "windows")]
        self.wait_for_service_if_needed().await;
        self.set_running_mode(match SERVICE_MANAGER.current().await {
            ServiceStatus::Ready => RunningMode::Service,
            _ => RunningMode::Sidecar,
        });
    }

    // Caller serializes the config and the lifecycle. Do not use a regular
    // proxy toggle here: it may try to reload an unavailable core.
    pub(super) async fn handle_unavailable_core(&self) {
        self.handle_unavailable_core_inner(false).await;
    }

    // A handoff already owns the update permit. Do not attempt to acquire
    // it twice or the runtime TUN flag would survive the failed handoff.
    async fn handle_unavailable_core_inner(&self, update_locked: bool) {
        logging_error!(Type::Core, crate::core::sysopt::Sysopt::global().reset_sysproxy().await);
        if Handle::global().is_exiting() {
            return;
        }
        #[cfg(target_os = "macos")]
        if matches!(*self.get_running_mode(), RunningMode::NotRunning) {
            logging_error!(Type::Core, crate::utils::resolve::dns::restore_public_dns().await);
        }
        if matches!(*self.get_running_mode(), RunningMode::NotRunning)
            && (update_locked || self.try_start_config_update())
        {
            defer! {
                if !update_locked {
                    self.finish_config_update();
                }
            }
            let runtime = Config::runtime().await;
            runtime.edit_draft(|data| {
                if let Some(config) = data.config.as_mut()
                    && let Some(tun) = config.get_mut("tun").and_then(|tun| tun.as_mapping_mut())
                {
                    tun.insert("enable".into(), false.into());
                }
            });
            runtime.apply();
        }
        let verge = Config::verge().await;
        verge.edit_draft(|d| {
            d.enable_system_proxy = Some(false);
            if matches!(*self.get_running_mode(), RunningMode::NotRunning) {
                d.enable_tun_mode = Some(false);
            }
        });
        verge.apply();
        logging_error!(Type::Config, verge.data_arc().save_file().await);
        Handle::refresh_verge();
        Handle::refresh_clash();
        crate::core::tray::Tray::global().update_menu_and_icon().await;
    }

    pub(super) async fn init_proxy_after_start(&self) -> Result<()> {
        if Handle::global().is_exiting() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        crate::utils::resolve::dns::sync_public_dns().await;
        let sys = crate::core::sysopt::Sysopt::global();
        if let Err(err) = sys.update_sysproxy().await {
            if Config::verge().await.data_arc().enable_system_proxy == Some(true) {
                self.handle_unavailable_core().await;
                return Err(err);
            }
            // An offline machine may have no active network service. Surface
            // the uncertainty without turning a running core into a startup failure.
            logging!(warn, Type::Core, "系统代理清理状态未知: {err}");
            Handle::notice_message("set_config::error", format!("请检查系统代理状态：{err}"));
        }
        sys.refresh_guard().await;
        Ok(())
    }

    pub(super) fn after_core_process(&self) {
        let app_handle = Handle::app_handle();
        tauri_plugin_clash_verge_sysinfo::set_app_core_mode(app_handle, self.get_running_mode().to_string());
    }

    #[cfg(target_os = "windows")]
    async fn wait_for_service_if_needed(&self) {
        use crate::{config::Config, constants::timing, core::service};
        use backon::{ConstantBuilder, Retryable as _};

        let tun_enabled = Config::verge().await.latest_arc().enable_tun_mode.unwrap_or(false);
        let service_ready = matches!(SERVICE_MANAGER.current().await, ServiceStatus::Ready);
        let is_admin = is_current_app_handle_admin(Handle::app_handle());

        if !should_wait_for_service(tun_enabled, service_ready, is_admin) {
            if tun_enabled && !service_ready && is_admin {
                logging!(
                    info,
                    Type::Core,
                    "service unavailable while app is elevated; starting sidecar immediately"
                );
            }
            return;
        }

        let max_times = timing::SERVICE_WAIT_MAX.as_millis() / timing::SERVICE_WAIT_INTERVAL.as_millis();
        let backoff = ConstantBuilder::default()
            .with_delay(timing::SERVICE_WAIT_INTERVAL)
            .with_max_times(max_times as usize);

        let _ = (|| async {
            if matches!(SERVICE_MANAGER.current().await, ServiceStatus::Ready) {
                return Ok(());
            }

            // If the service IPC path is not ready yet, treat it as transient and retry.
            // Running init/refresh too early can mark service state unavailable and break later config reloads.
            if !service::is_service_ipc_path_exists() {
                return Err(anyhow::anyhow!("Service IPC not ready"));
            }

            SERVICE_MANAGER.init().await?;
            let _ = SERVICE_MANAGER.refresh().await;

            if matches!(SERVICE_MANAGER.current().await, ServiceStatus::Ready) {
                Ok(())
            } else {
                Err(anyhow::anyhow!("Service not ready"))
            }
        })
        .retry(backoff)
        .await;
    }

    /// 在窗口内等待服务就绪,再从 sidecar 交接到 service
    #[cfg(target_os = "windows")]
    async fn spawn_service_handoff_watcher(&self) {
        use crate::constants::timing;
        use crate::process::AsyncHandler;
        use std::sync::atomic::Ordering;
        use std::time::Instant;

        // 仅 TUN 模式需要服务交接
        let needs_service = Config::verge().await.latest_arc().enable_tun_mode.unwrap_or(false);
        if !needs_service {
            return;
        }

        // 单实例,避免并发交接
        if self.handoff_watcher_running.swap(true, Ordering::AcqRel) {
            return;
        }

        logging!(
            info,
            Type::Core,
            "service not ready at startup; sidecar active, watching for handoff"
        );

        AsyncHandler::spawn(|| async move {
            let manager = Self::global();
            let started = Instant::now();
            loop {
                if started.elapsed() >= timing::SERVICE_HANDOFF_WINDOW {
                    logging!(
                        info,
                        Type::Core,
                        "service handoff window elapsed; staying in sidecar mode"
                    );
                    break;
                }
                tokio::time::sleep(timing::SERVICE_HANDOFF_INTERVAL).await;

                // 模式已变更时退出
                if !matches!(*manager.get_running_mode(), RunningMode::Sidecar) {
                    break;
                }
                match manager.try_handoff_sidecar_to_service().await {
                    // 已交接或无需交接
                    HandoffOutcome::Done => break,
                    HandoffOutcome::NotReady => {}
                }
            }
            manager.handoff_watcher_running.store(false, Ordering::Release);
        });
    }

    /// 服务就绪后停止 sidecar,再以 service 重启内核
    #[cfg(target_os = "windows")]
    async fn try_handoff_sidecar_to_service(&self) -> HandoffOutcome {
        use crate::core::service;

        // 主动刷新服务状态,避免缓存状态阻止交接
        if !service::is_service_ipc_path_exists() {
            return HandoffOutcome::NotReady;
        }
        if SERVICE_MANAGER.init().await.is_err() {
            return HandoffOutcome::NotReady;
        }
        let _ = SERVICE_MANAGER.refresh().await;
        if !matches!(SERVICE_MANAGER.current().await, ServiceStatus::Ready) {
            return HandoffOutcome::NotReady;
        }

        // Cleanup can commit the proxy flags. Never share a draft with a
        // concurrent toggle, and keep the patch -> config -> lifecycle order.
        let Ok(_patch) = crate::feat::VERGE_PATCH_LOCK.try_lock() else {
            return HandoffOutcome::NotReady;
        };
        if !self.try_start_config_update() {
            return HandoffOutcome::NotReady;
        }
        defer! {
            self.finish_config_update();
        }

        // 再取 lifecycle 锁;锁序固定为 config→lifecycle。
        let _life = self.lifecycle_lock.lock().await;

        // 持锁后复检运行模式和 TUN 状态
        if Handle::global().is_exiting()
            || !matches!(*self.get_running_mode(), RunningMode::Sidecar)
            || !Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false)
        {
            return HandoffOutcome::Done;
        }

        logging!(
            info,
            Type::Core,
            "service became ready; handing off from sidecar to service"
        );
        self.stop_core_by_sidecar();

        // Keep the combined launch and cleanup futures off the watcher's stack.
        // Allocate only once the service is ready, not on every readiness poll.
        Box::pin(complete_handoff(
            self.start_core_by_service(),
            self.start_core_by_sidecar(),
            async {
                self.set_running_mode(RunningMode::NotRunning);
                self.handle_unavailable_core_inner(true).await;
                Handle::notice_message(
                    "set_config::error",
                    "服务和备用内核均启动失败，网卡代理已关闭，请重新连接",
                );
            },
        ))
        .await;
        self.after_core_process();
        HandoffOutcome::Done
    }
}

#[cfg(test)]
mod tests {
    use super::{complete_handoff, should_wait_for_service};

    #[tokio::test]
    async fn service_handoff_cleans_up_only_if_both_launches_fail() {
        for (service_ok, fallback_ok) in [(true, false), (false, true), (false, false)] {
            let mut retried = false;
            let mut cleaned = false;
            complete_handoff(
                async {
                    anyhow::ensure!(service_ok, "service failed");
                    Ok(())
                },
                async {
                    retried = true;
                    anyhow::ensure!(fallback_ok, "sidecar failed");
                    Ok(())
                },
                async {
                    cleaned = true;
                },
            )
            .await;
            assert_eq!(retried, !service_ok);
            assert_eq!(cleaned, !service_ok && !fallback_ok);
        }
    }

    #[test]
    fn service_wait_is_only_required_for_non_admin_tun() {
        assert!(should_wait_for_service(true, false, false));
        assert!(!should_wait_for_service(true, false, true));
        assert!(!should_wait_for_service(true, true, false));
        assert!(!should_wait_for_service(false, false, false));
    }
}
