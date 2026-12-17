use crate::{
    config::{Config, IVerge},
    core::{CoreManager, autostart, handle, hotkey, logger::Logger, sysopt, tray},
    module::{auto_backup::AutoBackupManager, lightweight},
};
use anyhow::Result;
use bitflags::bitflags;
use clash_verge_draft::SharedDraft;
use clash_verge_logging::{Type, logging, logging_error};
use serde_yaml_ng::Mapping;
use std::borrow::Cow;
use tokio::sync::Mutex;

// Mode changes and full config updates write the same Clash draft.
pub(super) static CLASH_PATCH_LOCK: Mutex<()> = Mutex::const_new(());

pub async fn patch_clash(patch: &Mapping) -> Result<()> {
    let _lock = CLASH_PATCH_LOCK.lock().await;
    CoreManager::global().apply_clash_patch(patch).await?;
    if patch.contains_key("mode") {
        tray::Tray::global().update_menu_and_icon().await;
    }
    handle::Handle::refresh_clash();
    Ok(())
}

// Define update flags as bitflags for better performance
bitflags! {
     #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
     struct UpdateFlags: u16 {
        const RESTART_CORE = 1 << 0;
        const CLASH_CONFIG = 1 << 1;
        const APP_CONFIG = 1 << 2;
        const LAUNCH = 1 << 3;
        const SYS_PROXY = 1 << 4;
        const SYSTRAY_ICON = 1 << 5;
        const HOTKEY = 1 << 6;
        const SYSTRAY_MENU = 1 << 7;
        const SYSTRAY_TOOLTIP = 1 << 8;
        const SYSTRAY_CLICK_BEHAVIOR = 1 << 9;
        const LIGHT_WEIGHT = 1 << 10;
        const LANGUAGE = 1 << 11;
        const LOG_LEVEL = 1 << 12;
        const LOG_FILE = 1 << 13;

        const GROUP_SYS_TRAY = Self::SYSTRAY_MENU.bits()
                             | Self::SYSTRAY_TOOLTIP.bits()
                             | Self::SYSTRAY_ICON.bits();
     }
}

fn determine_update_flags(patch: &IVerge) -> UpdateFlags {
    let tun_mode = patch.enable_tun_mode;
    let auto_launch = patch.enable_auto_launch;
    let system_proxy = patch.enable_system_proxy;
    let pac = patch.proxy_auto_config;
    let pac_content = &patch.pac_file_content;
    let proxy_bypass = &patch.system_proxy_bypass;
    let language = &patch.language;
    let mixed_port = patch.verge_mixed_port;
    #[cfg(target_os = "macos")]
    let tray_icon = &patch.tray_icon;
    #[cfg(not(target_os = "macos"))]
    let tray_icon: Option<String> = None;
    let common_tray_icon = patch.common_tray_icon;
    let sysproxy_tray_icon = patch.sysproxy_tray_icon;
    let tun_tray_icon = patch.tun_tray_icon;
    #[cfg(not(target_os = "windows"))]
    let redir_enabled = patch.verge_redir_enabled;
    #[cfg(not(target_os = "windows"))]
    let redir_port = patch.verge_redir_port;
    #[cfg(target_os = "linux")]
    let tproxy_enabled = patch.verge_tproxy_enabled;
    #[cfg(target_os = "linux")]
    let tproxy_port = patch.verge_tproxy_port;
    let socks_enabled = patch.verge_socks_enabled;
    let socks_port = patch.verge_socks_port;
    let http_enabled = patch.verge_http_enabled;
    let http_port = patch.verge_port;
    #[cfg(target_os = "macos")]
    let enable_tray_speed = patch.enable_tray_speed;
    #[cfg(not(target_os = "macos"))]
    let enable_tray_speed: Option<bool> = None;
    // let enable_tray_icon = patch.enable_tray_icon;
    let enable_global_hotkey = patch.enable_global_hotkey;
    let tray_event = &patch.tray_event;
    let home_cards = patch.home_cards.as_ref();
    let enable_auto_light_weight = patch.enable_auto_light_weight_mode;
    let enable_external_controller = patch.enable_external_controller;
    let tray_proxy_groups_display_mode = &patch.tray_proxy_groups_display_mode;
    let tray_inline_outbound_modes = patch.tray_inline_outbound_modes;
    let enable_proxy_guard = patch.enable_proxy_guard;
    let proxy_guard_duration = patch.proxy_guard_duration;
    let log_level = &patch.app_log_level;
    let log_max_size = patch.app_log_max_size;
    let log_max_count = patch.app_log_max_count;

    #[cfg(target_os = "windows")]
    let restart_core_needed = socks_enabled.is_some()
        || http_enabled.is_some()
        || socks_port.is_some()
        || http_port.is_some()
        || mixed_port.is_some()
        || enable_external_controller.is_some();
    #[cfg(not(target_os = "windows"))]
    let mut restart_core_needed = socks_enabled.is_some()
        || http_enabled.is_some()
        || socks_port.is_some()
        || http_port.is_some()
        || mixed_port.is_some()
        || enable_external_controller.is_some();
    #[cfg(not(target_os = "windows"))]
    {
        restart_core_needed |= redir_enabled.is_some() || redir_port.is_some();
    }
    #[cfg(target_os = "linux")]
    {
        restart_core_needed |= tproxy_enabled.is_some() || tproxy_port.is_some();
        restart_core_needed |= tun_mode == Some(true);
    }

    let mut update_flags = UpdateFlags::empty();
    if restart_core_needed {
        update_flags.insert(UpdateFlags::RESTART_CORE);
    }
    if tun_mode.is_some() {
        update_flags.insert(UpdateFlags::CLASH_CONFIG | UpdateFlags::GROUP_SYS_TRAY);
    }
    if enable_global_hotkey.is_some() || home_cards.is_some() {
        update_flags.insert(UpdateFlags::APP_CONFIG);
    }
    if auto_launch.is_some() {
        update_flags.insert(UpdateFlags::LAUNCH);
    }
    if system_proxy.is_some() {
        update_flags.insert(UpdateFlags::SYS_PROXY | UpdateFlags::GROUP_SYS_TRAY);
    }
    if proxy_bypass.is_some()
        || patch.proxy_host.is_some()
        || patch.use_default_bypass.is_some()
        || mixed_port.is_some()
        || pac_content.is_some()
        || pac.is_some()
        || enable_proxy_guard.is_some()
        || proxy_guard_duration.is_some()
    {
        update_flags.insert(UpdateFlags::SYS_PROXY);
    }
    if language.is_some() {
        update_flags.insert(UpdateFlags::LANGUAGE | UpdateFlags::SYSTRAY_MENU | UpdateFlags::SYSTRAY_TOOLTIP);
    }
    if common_tray_icon.is_some()
        || sysproxy_tray_icon.is_some()
        || tun_tray_icon.is_some()
        || tray_icon.is_some()
        || enable_tray_speed.is_some()
    {
        update_flags.insert(UpdateFlags::SYSTRAY_ICON);
    }
    if patch.hotkeys.is_some() {
        update_flags.insert(UpdateFlags::HOTKEY | UpdateFlags::SYSTRAY_MENU);
    }
    if tray_event.is_some() {
        update_flags.insert(UpdateFlags::SYSTRAY_CLICK_BEHAVIOR);
    }
    if enable_auto_light_weight.is_some() {
        update_flags.insert(UpdateFlags::LIGHT_WEIGHT);
    }
    if tray_proxy_groups_display_mode.is_some() {
        update_flags.insert(UpdateFlags::SYSTRAY_MENU);
    }
    if log_level.is_some() {
        update_flags.insert(UpdateFlags::LOG_LEVEL);
    }
    if log_max_size.is_some() || log_max_count.is_some() {
        update_flags.insert(UpdateFlags::LOG_FILE);
    }
    if tray_inline_outbound_modes.is_some() {
        update_flags.insert(UpdateFlags::SYSTRAY_MENU);
    }

    update_flags
}

// A sparse patch from the tray or a hotkey names only the switch being
// toggled. Add the other switch only when it actually needs turning off.
fn exclusive_proxy_patch<'a>(patch: &'a IVerge, current: &IVerge) -> Cow<'a, IVerge> {
    let mut effective = Cow::Borrowed(patch);
    match (patch.enable_system_proxy, patch.enable_tun_mode) {
        // Logout sends both flags. Do not reload an already inactive TUN or
        // depend on probing the OS proxy while TUN owns the default route.
        (Some(false), Some(false)) if current.enable_tun_mode != Some(true) => {
            effective.to_mut().enable_tun_mode = None;
        }
        (Some(false), Some(false)) if current.enable_system_proxy != Some(true) => {
            effective.to_mut().enable_system_proxy = None;
        }
        (Some(true), Some(true)) => {
            effective.to_mut().normalize_proxy_modes();
        }
        (Some(true), None) if current.enable_tun_mode == Some(true) => {
            effective.to_mut().enable_tun_mode = Some(false);
        }
        (None, Some(true)) if current.enable_system_proxy == Some(true) => {
            effective.to_mut().enable_system_proxy = Some(false);
        }
        _ => {}
    }
    effective
}

async fn apply_system_proxy() -> Result<()> {
    if Config::verge().await.latest_arc().enable_system_proxy == Some(true)
        && matches!(
            *CoreManager::global().get_running_mode(),
            crate::core::manager::RunningMode::NotRunning
        )
    {
        CoreManager::global().start_core().await?;
    }
    sysopt::Sysopt::global().update_sysproxy().await?;
    sysopt::Sysopt::global().refresh_guard().await;
    Ok(())
}

#[allow(clippy::cognitive_complexity)]
async fn process_terminated_flags(mut update_flags: UpdateFlags, patch: &IVerge) -> Result<()> {
    // Release the old mode first. The reverse direction already disables
    // TUN in CLASH_CONFIG before applying SYS_PROXY below.
    if update_flags.contains(UpdateFlags::SYS_PROXY) && patch.enable_system_proxy == Some(false) {
        apply_system_proxy().await?;
        update_flags.remove(UpdateFlags::SYS_PROXY);
    }
    // Process updates based on flags
    if update_flags.contains(UpdateFlags::RESTART_CORE) {
        Config::generate().await?;
        CoreManager::global().restart_core().await?;
    }
    if update_flags.contains(UpdateFlags::CLASH_CONFIG) {
        CoreManager::global().update_config_checked().await?;
        handle::Handle::refresh_clash();
    }
    if update_flags.contains(UpdateFlags::APP_CONFIG) {
        handle::Handle::refresh_verge();
    }
    if update_flags.contains(UpdateFlags::LAUNCH) {
        autostart::update_launch().await?;
    }
    if update_flags.contains(UpdateFlags::LANGUAGE)
        && let Some(language) = &patch.language
    {
        clash_verge_i18n::set_locale(language.as_str());
    }
    if update_flags.contains(UpdateFlags::SYS_PROXY) {
        apply_system_proxy().await?;
    }
    if update_flags.contains(UpdateFlags::HOTKEY)
        && let Some(hotkeys) = &patch.hotkeys
    {
        hotkey::Hotkey::global().update(hotkeys.to_owned()).await?;
    }
    if update_flags.contains(UpdateFlags::SYSTRAY_MENU) {
        tray::Tray::global().update_menu().await?;
    }
    if update_flags.contains(UpdateFlags::SYSTRAY_ICON) {
        tray::Tray::global()
            .update_icon(&Config::verge().await.latest_arc())
            .await?;
        #[cfg(target_os = "macos")]
        if patch.enable_tray_speed.is_some() {
            tray::Tray::global().update_speed_task(patch.enable_tray_speed.unwrap_or(false));
        }
    }
    if update_flags.contains(UpdateFlags::SYSTRAY_TOOLTIP) {
        tray::Tray::global().update_tooltip().await?;
    }
    if update_flags.contains(UpdateFlags::SYSTRAY_CLICK_BEHAVIOR) {
        tray::Tray::global().update_click_behavior().await?;
    }
    if update_flags.contains(UpdateFlags::LIGHT_WEIGHT) {
        if patch.enable_auto_light_weight_mode.unwrap_or(false) {
            lightweight::enable_auto_light_weight_mode().await;
        } else {
            lightweight::disable_auto_light_weight_mode();
        }
    }
    if update_flags.contains(UpdateFlags::LOG_LEVEL) {
        Logger::global().update_log_level(patch.get_log_level())?;
    }
    if update_flags.contains(UpdateFlags::LOG_FILE) {
        let log_max_size = patch.app_log_max_size.unwrap_or(128);
        let log_max_count = patch.app_log_max_count.unwrap_or(8);
        Logger::global().update_log_config(log_max_size, log_max_count).await?;
    }
    Ok(())
}

// Once the draft has been discarded, both appliers read the last committed
// configuration. Try the second even if restoring the first one fails.
async fn restore_proxy_mode(previous: &IVerge) {
    let mut actions = [UpdateFlags::CLASH_CONFIG, UpdateFlags::SYS_PROXY];
    if previous.enable_tun_mode == Some(true) {
        actions.reverse();
    }
    for action in actions {
        logging_error!(Type::ProxyMode, process_terminated_flags(action, previous).await);
    }
    tray::Tray::global().update_menu_and_icon().await;
    logging_error!(Type::Tray, tray::Tray::global().update_tooltip().await);
    handle::Handle::refresh_verge();
}

// Restoring an archive replaces entire files. A sparse switch patch cannot
// express a changed config.yaml, DNS policy or active profile. Always validate
// and apply the generated runtime on both installation and rollback.
fn archive_update_flags(target: &IVerge) -> UpdateFlags {
    determine_update_flags(target) | UpdateFlags::CLASH_CONFIG | UpdateFlags::GROUP_SYS_TRAY
}

pub(super) async fn apply_archive_settings(target: &IVerge) -> Result<()> {
    let mut effective = target.clone();
    effective.enable_system_proxy.get_or_insert(false);
    effective.enable_tun_mode.get_or_insert(false);
    process_terminated_flags(archive_update_flags(&effective), &effective).await
}

pub(crate) static VERGE_PATCH_LOCK: Mutex<()> = Mutex::const_new(());

pub async fn patch_verge(patch: &IVerge, not_save_file: bool) -> Result<()> {
    // All patches share one draft. Serialize the read, mode change and commit
    // so a simultaneous tray or frontend patch cannot apply a partial switch.
    let _guard = VERGE_PATCH_LOCK.lock().await;
    anyhow::ensure!(!handle::Handle::global().is_exiting(), "应用正在退出");
    let verge = Config::verge().await;
    let previous = verge.data_arc();
    // A sign-out when both modes are already off must also work offline.
    // Keep explicit disconnects, pending cleanup and full restores strict.
    let idle_logout = !not_save_file
        && patch.enable_system_proxy == Some(false)
        && patch.enable_tun_mode == Some(false)
        && previous.enable_system_proxy != Some(true)
        && previous.enable_tun_mode != Some(true)
        && !sysopt::Sysopt::global().has_pending_proxy();
    let patch = exclusive_proxy_patch(patch, &previous);
    let switching = matches!(
        (patch.enable_system_proxy, patch.enable_tun_mode),
        (Some(true), Some(false)) | (Some(false), Some(true))
    );
    verge.edit_draft(|d| d.patch_config(&patch));

    let mut update_flags = determine_update_flags(&patch);
    if idle_logout {
        update_flags.remove(UpdateFlags::SYS_PROXY);
    }
    logging!(debug, Type::Setup, "Determined update flags: {:?}", update_flags);
    let mut result = process_terminated_flags(update_flags, &patch).await;
    if handle::Handle::global().is_exiting() {
        verge.discard();
        anyhow::bail!("应用正在退出");
    }
    if switching && !not_save_file && result.is_ok() {
        result = verge.latest_arc().save_file().await;
    }
    if let Err(err) = result {
        verge.discard();
        if switching && !handle::Handle::global().is_exiting() {
            restore_proxy_mode(&previous).await;
        }
        return Err(err);
    }
    verge.apply();
    logging_error!(Type::Backup, AutoBackupManager::global().refresh_settings().await);
    if !not_save_file && !switching {
        // 分离数据获取和异步调用
        let verge_data = Config::verge().await.data_arc();
        logging!(debug, Type::Setup, "Saving app configuration to file...");
        verge_data.save_file().await?;
    }
    Ok(())
}

pub async fn fetch_verge_config() -> Result<SharedDraft<IVerge>> {
    let draft = Config::verge().await;
    let data = draft.data_arc();
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::{IVerge, UpdateFlags, determine_update_flags, exclusive_proxy_patch};

    fn proxy_patch(system: Option<bool>, tun: Option<bool>) -> IVerge {
        IVerge {
            enable_system_proxy: system,
            enable_tun_mode: tun,
            ..IVerge::default()
        }
    }

    fn proxy_flags(system: Option<bool>, tun: Option<bool>) -> UpdateFlags {
        let patch = proxy_patch(system, tun);
        determine_update_flags(&exclusive_proxy_patch(&patch, &IVerge::default()))
    }

    #[test]
    fn system_proxy_toggle_leaves_inactive_tun_alone() {
        for enabled in [true, false] {
            assert_eq!(
                proxy_flags(Some(enabled), None),
                UpdateFlags::SYS_PROXY | UpdateFlags::GROUP_SYS_TRAY
            );
        }
    }

    #[test]
    fn tun_toggle_leaves_inactive_system_proxy_alone() {
        let tun_flags = UpdateFlags::CLASH_CONFIG | UpdateFlags::GROUP_SYS_TRAY;
        assert_eq!(proxy_flags(None, Some(false)), tun_flags);
        #[cfg(target_os = "linux")]
        let tun_flags = tun_flags | UpdateFlags::RESTART_CORE;
        assert_eq!(proxy_flags(None, Some(true)), tun_flags);
    }

    #[test]
    fn changing_the_proxy_address_or_default_bypass_updates_os_settings() {
        for patch in [
            IVerge {
                proxy_host: Some("localhost".into()),
                ..IVerge::default()
            },
            IVerge {
                use_default_bypass: Some(true),
                ..IVerge::default()
            },
        ] {
            assert!(determine_update_flags(&patch).contains(UpdateFlags::SYS_PROXY));
        }
    }
    #[test]
    fn full_archive_and_rollback_never_skip_core_refresh() {
        for target in [
            IVerge::default(),
            proxy_patch(Some(false), Some(false)),
            proxy_patch(Some(false), Some(true)),
            proxy_patch(Some(true), Some(false)),
        ] {
            let flags = super::archive_update_flags(&target);
            assert!(flags.contains(UpdateFlags::CLASH_CONFIG));
        }
    }

    #[test]
    fn logout_only_reloads_an_active_tun() {
        let patch = proxy_patch(Some(false), Some(false));
        for (system, tun, expected) in [
            (true, false, UpdateFlags::SYS_PROXY),
            (false, false, UpdateFlags::SYS_PROXY),
            (false, true, UpdateFlags::CLASH_CONFIG),
            (true, true, UpdateFlags::SYS_PROXY | UpdateFlags::CLASH_CONFIG),
        ] {
            let current = proxy_patch(Some(system), Some(tun));
            let effective = exclusive_proxy_patch(&patch, &current);
            assert_eq!(
                determine_update_flags(&effective),
                expected | UpdateFlags::GROUP_SYS_TRAY
            );
        }
    }

    #[test]
    fn enabling_either_mode_replaces_the_active_one() {
        for system in [true, false] {
            let current = proxy_patch(Some(!system), Some(system));
            let sparse = proxy_patch(system.then_some(true), (!system).then_some(true));
            let explicit = proxy_patch(Some(system), Some(!system));
            for patch in [sparse, explicit] {
                let effective = exclusive_proxy_patch(&patch, &current);
                assert_eq!(effective.enable_system_proxy, Some(system));
                assert_eq!(effective.enable_tun_mode, Some(!system));
                assert!(
                    determine_update_flags(&effective)
                        .contains(UpdateFlags::SYS_PROXY | UpdateFlags::CLASH_CONFIG | UpdateFlags::GROUP_SYS_TRAY)
                );
                let mut next = current.clone();
                next.patch_config(&effective);
                assert_eq!(next.enable_system_proxy, Some(system));
                assert_eq!(next.enable_tun_mode, Some(!system));
            }
        }
    }

    #[test]
    fn conflicting_request_defaults_to_system_proxy() {
        let patch = proxy_patch(Some(true), Some(true));
        let effective = exclusive_proxy_patch(&patch, &IVerge::default());
        assert_eq!(effective.enable_system_proxy, Some(true));
        assert_eq!(effective.enable_tun_mode, Some(false));
    }
}
