use super::CmdResult;
use crate::config::IVerge;
use tauri::{Manager as _, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[tauri::command]
pub fn captcha_origin(window: WebviewWindow) -> CmdResult<String> {
    if window.label() != "main" {
        return Err("Access denied".into());
    }
    Ok(format!("http://127.0.0.1:{}", IVerge::get_singleton_port()))
}

/// A remote, private window with no main-window capabilities. Never pass a
/// session, email or subscription credential to the hosted support widget.
#[tauri::command]
pub async fn support_chat(window: WebviewWindow, site: Option<String>) -> CmdResult {
    if window.label() != "main" {
        return Err("Access denied".into());
    }
    let app = window.app_handle();
    if let Some(chat) = app.get_webview_window("support") {
        if site.is_none() {
            return chat.destroy().map_err(|_| "无法关闭客服窗口".into());
        }
        chat.unminimize().map_err(|_| "无法恢复客服窗口")?;
        chat.show().map_err(|_| "无法打开客服窗口")?;
        return chat.set_focus().map_err(|_| "无法激活客服窗口".into());
    }
    let Some(site) = site else { return Ok(()) };
    if site.len() != 36 || !site.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("客服地址无效".into());
    }
    let mut url = tauri::Url::parse("https://go.crisp.chat/chat/embed/").map_err(|_| "客服地址无效")?;
    url.query_pairs_mut().append_pair("website_id", &site);
    WebviewWindowBuilder::new(app, "support", WebviewUrl::External(url))
        .title("MuaCloud 在线客服")
        .inner_size(430.0, 640.0)
        .incognito(true)
        .on_navigation(|url| url.scheme() == "https" && url.host_str() == Some("go.crisp.chat"))
        .build()
        .map_err(|_| "无法打开在线客服，请使用工单联系支持")?;
    Ok(())
}
