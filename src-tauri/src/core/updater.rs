//! One native path for both scheduled and user-initiated desktop updates.
//! Only the version is accepted from the webview. URLs, signatures and platform
//! selection come from the configured HTTPS feeds and the Tauri updater.
use crate::{core::handle::Handle, feat, utils::dirs};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use clash_verge_logging::{Type, logging};
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{AppHandle, WebviewWindow, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt as _};
use tokio::sync::Mutex;

static INSTALL: Mutex<()> = Mutex::const_new(());
const CHECK_TIMEOUT: Duration = Duration::from_secs(9);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);

#[derive(Serialize)]
pub struct DesktopRelease {
    version: String,
    notes: String,
    portable: bool,
}

#[derive(Clone, Serialize)]
pub struct UpdateProgress {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
}

fn valid_download(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && matches!(url.host_str(), Some("dark-fo.rest" | "a.4iox.com"))
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

// Reject empty and placeholder feeds before asking a user to download. The
// actual cryptographic verification is performed by Update::download below.
fn signature_present(sig: &str) -> bool {
    if sig.len() > 8192 {
        return false;
    }
    STANDARD
        .decode(sig.trim())
        .ok()
        .and_then(|decoded| String::from_utf8(decoded).ok())
        .is_some_and(|s| {
            let mut lines = s.lines();
            lines.next().is_some_and(|line| line.starts_with("untrusted comment:"))
                && lines
                    .next()
                    .and_then(|line| STANDARD.decode(line).ok())
                    .is_some_and(|b| b.len() == 74 && (b.starts_with(b"ED") || b.starts_with(b"Ed")))
                && lines.next().is_some_and(|line| line.starts_with("trusted comment:"))
                && lines
                    .next()
                    .and_then(|line| STANDARD.decode(line).ok())
                    .is_some_and(|b| b.len() == 64)
        })
}

fn require_main(window: &WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "main" || Handle::global().is_exiting() {
        return Err("当前窗口无法执行更新");
    }
    Ok(())
}

async fn find_release(app: &AppHandle) -> Result<Option<Update>, &'static str> {
    let mut builder = app
        .updater_builder()
        .no_proxy()
        .timeout(CHECK_TIMEOUT)
        .configure_client(|client| {
            client
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .read_timeout(Duration::from_secs(45))
        });
    if cfg!(windows) {
        let handle = app.clone();
        let runtime = tokio::runtime::Handle::current();
        // The Windows installer calls process::exit. This hook runs on our
        // blocking installation thread after extraction, before NSIS starts.
        builder = builder.on_before_exit(move || {
            runtime.block_on(feat::finish_exit());
            handle.cleanup_before_exit();
        });
    }
    let updater = builder.build().map_err(|_| "无法读取更新配置")?;
    let Some(mut update) = updater.check().await.map_err(|error| {
        logging!(warn, Type::System, "检查桌面更新失败: {error}");
        "暂时无法检查更新，请稍后重试"
    })?
    else {
        return Ok(None);
    };

    if !valid_download(&update.download_url) || !signature_present(&update.signature) {
        return Err("更新包地址或签名无效，请稍后重试");
    }
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    Ok(Some(update))
}

#[tauri::command]
pub async fn check_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<DesktopRelease>, &'static str> {
    require_main(&window)?;
    Ok(find_release(&app).await?.map(|update| DesktopRelease {
        version: update.version,
        notes: update.body.unwrap_or_default(),
        portable: dirs::PORTABLE_FLAG.get().copied().unwrap_or(false),
    }))
}

#[tauri::command]
pub async fn install_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    version: String,
    on_progress: Channel<UpdateProgress>,
) -> Result<(), &'static str> {
    require_main(&window)?;
    if dirs::PORTABLE_FLAG.get().copied().unwrap_or(false) {
        return Err("便携版请手动下载更新");
    }
    let guard = INSTALL.try_lock().map_err(|_| "正在安装更新，请勿重复操作")?;
    // Recheck on confirmation. Never silently substitute a different release
    // or install bytes left in the old pending_update.bin cache.
    let update = find_release(&app)
        .await?
        .filter(|item| item.version == version)
        .ok_or("可用版本已变化，请重新检查更新")?;
    let mut downloaded = 0_u64;
    let mut last = Instant::now();
    let bytes = update
        .download(
            |size, total| {
                downloaded += size as u64;
                if last.elapsed() >= Duration::from_millis(150) || total == Some(downloaded) {
                    let _ = on_progress.send(UpdateProgress {
                        stage: "downloading",
                        downloaded,
                        total,
                    });
                    last = Instant::now();
                }
            },
            || {
                let _ = on_progress.send(UpdateProgress {
                    stage: "verifying",
                    downloaded: 0,
                    total: None,
                });
            },
        )
        .await
        .map_err(|error| {
            logging!(warn, Type::System, "下载或验证更新失败: {error}");
            "下载或签名校验失败，未安装更新，请重试"
        })?;
    require_main(&window)?;
    let _ = on_progress.send(UpdateProgress {
        stage: "installing",
        downloaded,
        total: Some(downloaded),
    });
    // Install only the same in-memory bytes just verified by the plugin.
    // Never apply a timeout that could allow a second concurrent installer.
    let guard = tauri::async_runtime::spawn_blocking(move || update.install(bytes).map(|()| guard))
        .await
        .map_err(|_| "安装任务异常，请重新打开应用")?
        .map_err(|error| {
            logging!(warn, Type::System, "安装更新失败: {error}");
            "安装失败，请确认应用所在目录可写后重试"
        })?;
    // On Windows the plugin has already handed off to NSIS and exited.
    feat::restart_app().await;
    drop(guard);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_only_direct_https_distribution_hosts() {
        let allowed = |url: &str| reqwest::Url::parse(url).is_ok_and(|url| valid_download(&url));
        assert!(allowed("https://dark-fo.rest/download/2.5.8/MuaCloud.app.tar.gz"));
        assert!(allowed("https://a.4iox.com/update/client.exe"));
        for url in [
            "http://dark-fo.rest/path",
            "https://dark-fo.rest.invalid/app",
            "https://user@dark-fo.rest/app",
            "https://dark-fo.rest:8443/file",
            "file:///tmp/not-an-update",
            "https://github.com/example/releases",
        ] {
            assert!(!allowed(url));
        }
    }

    #[test]
    fn rejects_placeholder_or_truncated_signature() {
        for s in [
            "",
            "...",
            "https://dark-fo.rest/file.sig",
            &STANDARD.encode("untrusted comment: missing"),
        ] {
            assert!(!signature_present(s));
        }
        let mut block = [0_u8; 74];
        block[..2].copy_from_slice(b"ED");
        let text = format!(
            "untrusted comment: example\n{}\ntrusted comment: example\n{}\n",
            STANDARD.encode(block),
            STANDARD.encode([0_u8; 64])
        );
        assert!(signature_present(&STANDARD.encode(text)));
    }
}
