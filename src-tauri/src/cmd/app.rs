use super::CmdResult;
use crate::core::autostart;
use crate::{cmd::StringifyErr as _, feat, utils::dirs};
use smartstring::alias::String;
use tauri::{AppHandle, Manager as _};

// Opening a URL or folder can synchronously wait on the shell. Never run
// that wait on the WebView event loop or an async executor worker.
async fn open_external(target: impl AsRef<std::ffi::OsStr> + Send + 'static) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || open::that(target).stringify_err())
        .await
        .map_err(|_| "Failed to open external target")?
}

/// 打开应用程序所在目录
#[tauri::command]
pub async fn open_app_dir() -> CmdResult<()> {
    let app_dir = dirs::app_home_dir().stringify_err()?;
    open_external(app_dir).await
}

/// 打开核心所在目录
#[tauri::command]
pub async fn open_core_dir() -> CmdResult<()> {
    let core_dir = tauri::utils::platform::current_exe().stringify_err()?;
    let core_dir = core_dir.parent().ok_or("failed to get core dir")?;
    open_external(core_dir.to_path_buf()).await
}

/// 打开日志目录
#[tauri::command]
pub async fn open_logs_dir() -> CmdResult<()> {
    let log_dir = dirs::app_logs_dir().stringify_err()?;
    open_external(log_dir).await
}

/// 打开网页链接
#[tauri::command]
pub async fn open_web_url(window: tauri::WebviewWindow, url: String) -> CmdResult<()> {
    open_external(web_target(window.label(), &url)?).await
}

fn web_target(label: &str, raw: &str) -> CmdResult<std::string::String> {
    if label != "main" || raw.chars().any(char::is_control) {
        return Err("无权打开链接".into());
    }
    let parsed = tauri::Url::parse(raw).map_err(|_| "无效网页地址")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("仅允许打开网页地址".into());
    }
    Ok(parsed.into())
}

#[test]
fn only_the_main_window_can_open_http_pages() {
    assert!(web_target("main", "http://127.0.0.1:9090/ui").is_ok());
    assert!(web_target("main", "https://example.test/checkout?q=a%20b").is_ok());
    assert!(web_target("support", "https://example.test").is_err());
    for url in [
        "file:///example",
        "javascript:void(0)",
        "muacloud://test",
        "https://a@b.test/",
        "https://a.test/\n",
        "relative/path",
    ] {
        assert!(web_target("main", url).is_err());
    }
}

/// 打开/关闭开发者工具
#[tauri::command]
pub fn open_devtools(app_handle: AppHandle) {
    if let Some(window) = app_handle.get_webview_window("main") {
        if !window.is_devtools_open() {
            window.open_devtools();
        } else {
            window.close_devtools();
        }
    }
}

/// 退出应用
#[tauri::command]
pub async fn exit_app() {
    feat::quit().await;
}

/// 重启应用
#[tauri::command]
pub async fn restart_app() -> CmdResult<()> {
    feat::restart_app().await;
    Ok(())
}

/// 获取便携版标识
#[tauri::command]
pub fn get_portable_flag() -> bool {
    *dirs::PORTABLE_FLAG.get().unwrap_or(&false)
}

/// 获取应用目录
#[tauri::command]
pub fn get_app_dir() -> CmdResult<String> {
    let app_home_dir = dirs::app_home_dir().stringify_err()?.to_string_lossy().into();
    Ok(app_home_dir)
}

/// 获取当前自启动状态
#[tauri::command]
pub async fn get_auto_launch_status() -> CmdResult<bool> {
    tauri::async_runtime::spawn_blocking(|| autostart::get_launch_status().stringify_err())
        .await
        .map_err(|_| "Failed to query startup settings")?
}

/// 下载图标缓存
#[tauri::command]
pub async fn download_icon_cache(url: String, name: String) -> CmdResult<String> {
    feat::download_icon_cache(url, name).await
}

/// 复制图标文件
#[tauri::command]
pub async fn copy_icon_file(path: String, icon_info: feat::IconInfo) -> CmdResult<String> {
    feat::copy_icon_file(path, icon_info).await
}
