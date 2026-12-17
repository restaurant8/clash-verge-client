use crate::{
    config::{Config, IVerge},
    core::{CoreManager, handle::Handle, manager::RunningMode},
    singleton,
};
use anyhow::{Result, bail, ensure};
use clash_verge_logging::{Type, logging};
use parking_lot::RwLock;
use smartstring::alias::String;
use std::{sync::Arc, time::Duration};
use sysproxy::{Autoproxy, GuardMonitor, GuardType, Sysproxy};
use tokio::sync::Mutex as TokioMutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProxyApplyStep {
    Sysproxy,
    Autoproxy,
}

const fn proxy_apply_steps(sys_enabled: bool, auto_enabled: bool) -> [ProxyApplyStep; 2] {
    // Disabling PAC clears WinINET proxy flags on Windows, so pure global
    // proxy mode must clear PAC before enabling Sysproxy.
    if sys_enabled && !auto_enabled {
        [ProxyApplyStep::Autoproxy, ProxyApplyStep::Sysproxy]
    } else {
        [ProxyApplyStep::Sysproxy, ProxyApplyStep::Autoproxy]
    }
}

fn proxy_value_is_owned(enabled: bool, current: &str, expected: &str) -> bool {
    enabled && current == expected
}

fn sysproxy_is_owned(current: &Sysproxy, expected: &Sysproxy) -> bool {
    current.enable && current.host == expected.host && current.port == expected.port
}

pub(crate) fn pac_url(host: &str) -> std::string::String {
    format!("http://{host}:{}/commands/pac", IVerge::get_singleton_port())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ownership {
    Off,
    Owned,
    Foreign,
    Unknown,
}

const fn ownership(enabled: bool, ours: bool) -> Ownership {
    if !enabled {
        Ownership::Off
    } else if ours {
        Ownership::Owned
    } else {
        Ownership::Foreign
    }
}

fn read_ownership(sys: &Sysproxy, auto: &Autoproxy) -> (Ownership, Ownership) {
    let system = Sysproxy::get_system_proxy().map_or_else(
        |err| {
            logging!(warn, Type::System, "无法确认系统代理状态: {err}");
            Ownership::Unknown
        },
        |actual| ownership(actual.enable, sysproxy_is_owned(&actual, sys)),
    );
    let pac = Autoproxy::get_auto_proxy().map_or_else(
        |err| {
            logging!(warn, Type::System, "无法确认 PAC 状态: {err}");
            Ownership::Unknown
        },
        |actual| {
            ownership(
                actual.enable,
                proxy_value_is_owned(actual.enable, &actual.url, &auto.url),
            )
        },
    );
    (system, pac)
}

fn can_disable(this: Ownership, other: Ownership, independent: bool) -> bool {
    // Windows and Linux share a mode switch. Clearing either can override
    // the other app, whereas macOS has independent proxy and PAC switches.
    this == Ownership::Owned && (independent || matches!(other, Ownership::Off | Ownership::Owned))
}

fn check_disabled((system, pac): (Ownership, Ownership)) -> Result<()> {
    if [system, pac].contains(&Ownership::Unknown) {
        bail!("无法确认系统代理或 PAC 状态，请检查系统网络设置后重试");
    }
    ensure!(
        ![system, pac].contains(&Ownership::Owned),
        "系统代理或 PAC 仍指向本应用，请检查系统网络设置"
    );
    Ok(())
}

fn disable_owned_proxies(mut sys: Sysproxy, mut auto: Autoproxy) -> Result<()> {
    let (system, pac) = read_ownership(&sys, &auto);
    let clear_system = can_disable(system, pac, cfg!(target_os = "macos"));
    let clear_pac = can_disable(pac, system, cfg!(target_os = "macos"));
    if !clear_system && !clear_pac {
        return check_disabled((system, pac));
    }
    sys.enable = false;
    auto.enable = false;
    let system_result = clear_system.then(|| sys.set_system_proxy()).transpose();
    let pac_result = clear_pac.then(|| auto.set_auto_proxy()).transpose();
    let final_state = read_ownership(&sys, &auto);
    system_result?;
    pac_result?;
    check_disabled(final_state)
}

fn probe_host(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(host)
}

async fn wait_for_proxy(host: &str, port: u16) -> Result<()> {
    use tokio::{
        io::{AsyncReadExt as _, AsyncWriteExt as _},
        net::TcpStream,
        time::timeout,
    };

    // A spawned child alone is not ready. Verify the local API and the
    // mixed port's SOCKS greeting before directing OS traffic to it.
    let probe = async {
        Handle::mihomo().await.get_version().await?;
        let mut stream = TcpStream::connect((probe_host(host), port)).await?;
        stream.write_all(&[5, 2, 0, 2]).await?;
        let mut reply = [0; 2];
        stream.read_exact(&mut reply).await?;
        ensure!(matches!(reply, [5, 0 | 2]), "无效的代理响应");
        Ok::<(), anyhow::Error>(())
    };
    timeout(Duration::from_millis(500), probe).await??;
    Ok(())
}

async fn ensure_proxy_ready(host: &str, port: u16) -> Result<()> {
    for _ in 0..10 {
        if Handle::global().is_exiting() || matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning)
        {
            break;
        }
        if wait_for_proxy(host, port).await.is_ok() {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    bail!("内核或代理端口 {port} 尚未就绪，请检查端口占用后重试")
}

pub struct Sysopt {
    update_lock: TokioMutex<()>,
    inner_proxy: Arc<RwLock<(Sysproxy, Autoproxy)>>,
    guard: Arc<RwLock<GuardMonitor>>,
}

impl Default for Sysopt {
    fn default() -> Self {
        Self {
            update_lock: TokioMutex::new(()),
            inner_proxy: Arc::new(RwLock::new((Sysproxy::default(), Autoproxy::default()))),
            guard: Arc::new(RwLock::new(GuardMonitor::new(GuardType::None, Duration::from_secs(30)))),
        }
    }
}

#[cfg(target_os = "windows")]
static DEFAULT_BYPASS: &str = "localhost;127.*;192.168.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;<local>";
#[cfg(target_os = "linux")]
static DEFAULT_BYPASS: &str = "localhost,127.0.0.1,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,::1";
#[cfg(target_os = "macos")]
static DEFAULT_BYPASS: &str =
    "127.0.0.1,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,localhost,*.local,*.crashlytics.com,<local>";

async fn get_bypass() -> String {
    let verge = Config::verge().await.latest_arc();
    let use_default = verge.use_default_bypass.unwrap_or(true);
    let custom_bypass = verge.system_proxy_bypass.as_deref().unwrap_or("");

    if custom_bypass.is_empty() {
        DEFAULT_BYPASS.into()
    } else if use_default {
        format!("{DEFAULT_BYPASS},{custom_bypass}").into()
    } else {
        custom_bypass.into()
    }
}

singleton!(Sysopt, SYSOPT);

impl Sysopt {
    fn new() -> Self {
        Self::default()
    }

    fn access_guard(&self) -> Arc<RwLock<GuardMonitor>> {
        Arc::clone(&self.guard)
    }

    pub fn has_pending_proxy(&self) -> bool {
        let (sys, auto) = &*self.inner_proxy.read();
        sys.enable || auto.enable
    }

    pub async fn refresh_guard(&self) {
        logging!(info, Type::Core, "Refreshing system proxy guard...");
        let verge = Config::verge().await.latest_arc();
        if Handle::global().is_exiting() || !verge.enable_system_proxy.unwrap_or_default() {
            logging!(info, Type::Core, "System proxy is disabled.");
            self.access_guard().write().stop();
            return;
        }
        if !verge.enable_proxy_guard.unwrap_or_default() {
            logging!(info, Type::Core, "System proxy guard is disabled.");
            self.access_guard().write().stop();
            return;
        }
        logging!(
            info,
            Type::Core,
            "Updating system proxy with duration: {} seconds",
            verge.proxy_guard_duration.unwrap_or(30)
        );
        {
            let guard = self.access_guard();
            guard
                .write()
                .set_interval(Duration::from_secs(verge.proxy_guard_duration.unwrap_or(30)));
        }
        logging!(info, Type::Core, "Starting system proxy guard...");
        {
            let guard = self.access_guard();
            guard.write().start();
        }
    }

    /// Wait for any in-progress `update_sysproxy` to finish, so that a
    /// subsequent read of OS-level sysproxy state sees a fully applied
    /// configuration instead of a partially-applied one (e.g. SOCKS already
    /// disabled but HTTP still enabled mid-transition).
    pub async fn wait_idle(&self) {
        let _ = self.update_lock.lock().await;
    }

    /// init the sysproxy
    pub async fn update_sysproxy(&self) -> Result<()> {
        let _lock = self.update_lock.lock().await;

        let verge = Config::verge().await.latest_arc();
        let port = match verge.verge_mixed_port {
            Some(port) => port,
            None => Config::clash().await.latest_arc().get_mixed_port(),
        };
        // 先 await, 避免持有锁导致的 Send 问题
        let bypass = get_bypass().await;

        let (sys_enable, pac_enable, proxy_host, proxy_guard) = (
            verge.enable_system_proxy.unwrap_or_default(),
            verge.proxy_auto_config.unwrap_or_default(),
            verge.proxy_host.as_deref().unwrap_or("127.0.0.1"),
            verge.enable_proxy_guard.unwrap_or_default(),
        );

        let (sys, auto, guard_type) = {
            let (sys, auto) = &mut *self.inner_proxy.write();
            sys.host = proxy_host.into();
            sys.port = port;
            sys.bypass = bypass.into();
            auto.url = pac_url(proxy_host);

            // `enable_system_proxy` is the master switch.
            // When disabled, force clear both global proxy and PAC at OS level.
            let guard_type = if !sys_enable {
                sys.enable = false;
                auto.enable = false;
                GuardType::None
            } else if pac_enable {
                sys.enable = false;
                auto.enable = true;
                if proxy_guard {
                    GuardType::Autoproxy(auto.clone())
                } else {
                    GuardType::None
                }
            } else {
                sys.enable = true;
                auto.enable = false;
                if proxy_guard {
                    GuardType::Sysproxy(sys.clone())
                } else {
                    GuardType::None
                }
            };

            (sys.clone(), auto.clone(), guard_type)
        };

        self.stop_guard();
        if sys_enable {
            ensure_proxy_ready(proxy_host, port).await?;
            ensure!(!Handle::global().is_exiting(), "应用正在退出");
        }
        let disabling = !sys_enable;
        let apply_steps = proxy_apply_steps(sys.enable, auto.enable);

        tokio::task::spawn_blocking(move || -> Result<()> {
            if disabling {
                return disable_owned_proxies(sys, auto);
            }
            for step in apply_steps {
                match step {
                    ProxyApplyStep::Autoproxy => auto.set_auto_proxy()?,
                    ProxyApplyStep::Sysproxy => sys.set_system_proxy()?,
                }
            }
            Ok(())
        })
        .await??;

        if sys_enable && Handle::global().is_exiting() {
            self.reset_locked().await?;
            bail!("应用正在退出");
        }
        self.access_guard().write().set_guard_type(guard_type);
        Ok(())
    }

    fn stop_guard(&self) {
        let mut guard = self.guard.write();
        guard.stop();
        guard.set_guard_type(GuardType::None);
    }

    /// reset the sysproxy
    pub async fn reset_sysproxy(&self) -> Result<()> {
        let _lock = self.update_lock.lock().await;
        self.reset_locked().await
    }

    async fn reset_locked(&self) -> Result<()> {
        self.stop_guard();
        let (mut sys, mut auto) = self.inner_proxy.read().clone();
        // Startup may fail before the first successful update. Recover the
        // expected addresses from our saved config, never from OS settings.
        if auto.url.is_empty() {
            let verge = Config::verge().await.data_arc();
            sys.host = verge.proxy_host.as_deref().unwrap_or("127.0.0.1").into();
            sys.port = match verge.verge_mixed_port {
                Some(port) => port,
                None => Config::clash().await.data_arc().get_mixed_port(),
            };
            auto.url = pac_url(&sys.host);
        }

        tokio::task::spawn_blocking(move || -> Result<()> { disable_owned_proxies(sys, auto) }).await??;
        let mut proxy = self.inner_proxy.write();
        proxy.0.enable = false;
        proxy.1.enable = false;
        drop(proxy);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        Ownership::*, ProxyApplyStep, can_disable, check_disabled, pac_url, proxy_apply_steps, proxy_value_is_owned,
    };

    #[test]
    fn checks_the_configured_proxy_host() {
        assert_eq!(super::probe_host("[::1]"), "::1");
        assert_eq!(super::probe_host("192.0.2.5"), "192.0.2.5");
        assert_eq!(super::probe_host("localhost"), "localhost");
    }

    #[test]
    fn pac_uses_the_native_server_port() {
        assert_eq!(
            pac_url("localhost"),
            format!(
                "http://localhost:{}/commands/pac",
                crate::config::IVerge::get_singleton_port()
            )
        );
    }

    #[test]
    fn unknown_or_owned_proxy_cannot_be_reported_as_disabled() {
        for unsafe_state in [Owned, Unknown] {
            assert!(check_disabled((unsafe_state, Off)).is_err());
            assert!(check_disabled((Foreign, unsafe_state)).is_err());
        }
        assert!(check_disabled((Foreign, Off)).is_ok());
        assert!(check_disabled((Off, Off)).is_ok());
    }

    #[test]
    fn cleanup_protects_foreign_proxies_and_shared_mode_switches() {
        for other in [Unknown, Foreign] {
            assert!(!can_disable(Owned, other, false));
            assert!(can_disable(Owned, other, true));
            assert!(!can_disable(other, Owned, true));
        }
        assert!(can_disable(Owned, Off, false));
    }

    #[test]
    fn proxy_is_owned_only_when_enabled_and_matching() {
        assert!(proxy_value_is_owned(true, "127.0.0.1:17997", "127.0.0.1:17997"));
        assert!(!proxy_value_is_owned(false, "127.0.0.1:17997", "127.0.0.1:17997"));
        assert!(!proxy_value_is_owned(true, "127.0.0.1:1082", "127.0.0.1:17997"));
    }

    #[test]
    fn pure_sysproxy_mode_clears_pac_before_enabling_global_proxy() {
        assert_eq!(
            proxy_apply_steps(true, false),
            [ProxyApplyStep::Autoproxy, ProxyApplyStep::Sysproxy]
        );
    }

    #[test]
    fn pac_mode_clears_global_proxy_before_enabling_pac() {
        assert_eq!(
            proxy_apply_steps(false, true),
            [ProxyApplyStep::Sysproxy, ProxyApplyStep::Autoproxy]
        );
    }

    #[test]
    fn disabled_mode_clears_global_proxy_before_pac() {
        assert_eq!(
            proxy_apply_steps(false, false),
            [ProxyApplyStep::Sysproxy, ProxyApplyStep::Autoproxy]
        );
    }
}
