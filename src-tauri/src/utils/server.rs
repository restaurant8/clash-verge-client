use super::resolve;
use crate::{
    config::{Config, DEFAULT_PAC, IVerge},
    module::lightweight,
    process::AsyncHandler,
    utils::window_manager::WindowManager,
};
use anyhow::{Result, bail};
use clash_verge_logging::{Type, logging, logging_error};
use once_cell::sync::OnceCell;
use parking_lot::Mutex;
use reqwest::ClientBuilder;
use smartstring::alias::String;
use std::time::Duration;
use tokio::sync::oneshot;
use warp::Filter as _;

#[derive(serde::Deserialize, Debug)]
struct QueryParam {
    param: String,
}

// 关闭 embedded server 的信号发送端
static SHUTDOWN_SENDER: OnceCell<Mutex<Option<oneshot::Sender<()>>>> = OnceCell::new();

static LISTENER: Mutex<Option<std::net::TcpListener>> = Mutex::new(None);
const INSTANCE_ID: &str = "com.muacloud.client:desktop";

fn is_deep_link(value: &str) -> bool {
    tauri::Url::parse(value).is_ok_and(|url| matches!(url.scheme(), "muacloud" | "muacloud-client"))
}

fn launch_link(mut args: impl Iterator<Item = std::string::String>) -> Option<std::string::String> {
    args.find(|argument| is_deep_link(argument))
}

#[cfg(any(windows, target_os = "linux"))]
pub(super) fn current_launch_link() -> Option<std::string::String> {
    use crate::core::handle::Handle;
    use tauri_plugin_deep_link::DeepLinkExt as _;
    // The plugin records a single-URL launch before app.setup registers its
    // event listener. With additional CLI flags it records no current URL.
    let urls = Handle::app_handle()
        .deep_link()
        .get_current()
        .ok()
        .flatten()
        .unwrap_or_default();
    launch_link(
        urls.into_iter()
            .map(std::string::String::from)
            .chain(std::env::args().skip(1)),
    )
}

/// Reserve the listener before startup. Only terminate silently after another
/// MuaCloud instance acknowledges the request. Never forward a URL to an
/// unrecognised listener or an HTTP redirect.
pub async fn check_singleton() -> Result<bool> {
    let port = IVerge::get_singleton_port();
    match std::net::TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => {
            listener.set_nonblocking(true)?;
            *LISTENER.lock() = Some(listener);
            return Ok(true);
        }
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {}
        Err(error) => return Err(error.into()),
    }

    let client = ClientBuilder::new()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()?;
    let base = format!("http://127.0.0.1:{port}/commands");
    let identity = client.get(format!("{base}/identity")).send().await?;
    if !identity.status().is_success()
        || identity.content_length() != Some(INSTANCE_ID.len() as u64)
        || identity.text().await? != INSTANCE_ID
    {
        bail!("端口被其他程序占用，未转发链接");
    }
    let link = launch_link(std::env::args().skip(1));
    let request = if let Some(param) = link {
        client
            .get(format!("{base}/scheme"))
            .header("X-MuaCloud-Instance", INSTANCE_ID)
            .query(&[("param", param)])
    } else {
        client
            .get(format!("{base}/visible"))
            .header("X-MuaCloud-Instance", INSTANCE_ID)
    };
    let response = request.send().await.map_err(|_| anyhow::anyhow!("客户端唤醒超时"))?;
    if !response.status().is_success() || response.text().await? != "ok" {
        bail!("客户端未确认唤醒");
    }
    Ok(false)
}

/// The embed server only be used to implement singleton process
/// maybe it can be used as pac server later
pub fn embed_server() {
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    #[allow(clippy::expect_used)]
    SHUTDOWN_SENDER
        .set(Mutex::new(Some(shutdown_tx)))
        .expect("failed to set shutdown signal for embedded server");
    let Some(listener) = LISTENER.lock().take() else {
        logging!(error, Type::Setup, "缺少已保留的本地监听端口");
        return;
    };
    let identity = warp::path!("commands" / "identity").map(|| INSTANCE_ID.to_owned());
    let visible = warp::path!("commands" / "visible")
        .and(warp::header::exact("x-muacloud-instance", INSTANCE_ID))
        .and_then(|| async {
            logging!(info, Type::Window, "检测到从单例模式恢复应用窗口");
            if !lightweight::exit_lightweight_mode().await {
                WindowManager::show_main_window().await;
            } else {
                logging!(error, Type::Window, "轻量模式退出失败，无法恢复应用窗口");
            };
            Ok::<_, warp::Rejection>(warp::reply::with_status::<std::string::String>(
                "ok".to_string(),
                warp::http::StatusCode::OK,
            ))
        });

    let pac = warp::path!("commands" / "pac").and_then(|| async move {
        let verge_config = Config::verge().await;
        let clash_config = Config::clash().await;

        let verge_data = verge_config.data_arc();
        let clash_data = clash_config.data_arc();

        let pac_content = verge_data.pac_file_content.as_deref().unwrap_or(DEFAULT_PAC);

        let pac_port = verge_data
            .verge_mixed_port
            .unwrap_or_else(|| clash_data.get_mixed_port());
        let processed_content = pac_content.replace("%mixed-port%", &format!("{pac_port}"));
        Ok::<_, warp::Rejection>(
            warp::http::Response::builder()
                .header("Content-Type", "application/x-ns-proxy-autoconfig")
                .body(processed_content)
                .unwrap_or_default(),
        )
    });

    // Use map instead of and_then to avoid Send issues
    let scheme = warp::path!("commands" / "scheme")
        .and(warp::header::exact("x-muacloud-instance", INSTANCE_ID))
        .and(warp::query::<QueryParam>())
        .and_then(|query: QueryParam| async move {
            AsyncHandler::spawn(|| async move {
                logging_error!(Type::Setup, resolve::resolve_scheme(&query.param).await);
            });
            Ok::<_, warp::Rejection>(warp::reply::with_status::<std::string::String>(
                "ok".to_string(),
                warp::http::StatusCode::OK,
            ))
        });

    let captcha = warp::path!("captcha").map(|| warp::reply::html(include_str!("captcha.html").to_owned()));
    let commands = identity.or(visible).or(scheme).or(pac).or(captcha);

    AsyncHandler::spawn(move || async move {
        let Ok(incoming) = tokio::net::TcpListener::from_std(listener) else {
            logging!(error, Type::Setup, "本地监听端口初始化失败");
            return;
        };
        warp::serve(commands)
            .incoming(incoming)
            .graceful(async {
                shutdown_rx.await.ok();
            })
            .run()
            .await;
    });
}

pub fn shutdown_embedded_server() {
    logging!(info, Type::Window, "shutting down embedded server");
    if let Some(sender) = SHUTDOWN_SENDER.get()
        && let Some(sender) = sender.lock().take()
    {
        sender.send(()).ok();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn cold_and_warm_launch_select_at_most_one_supported_url() {
        let first = "muacloud-client://install-config?name=demo&url=https%3A%2F%2Fexample.test";
        let args = ["--silent", "https://example.test", first, first]
            .into_iter()
            .map(str::to_owned);
        assert_eq!(super::launch_link(args).as_deref(), Some(first));
        assert!(super::launch_link(std::iter::once("--silent".to_owned())).is_none());
    }

    #[test]
    fn only_forward_registered_schemes() {
        for scheme in ["muacloud", "muacloud-client"] {
            assert!(super::is_deep_link(&format!(
                "{scheme}://install-config?url=https%3A%2F%2Fexample.test"
            )));
        }
        for bad in ["clash://install-config", "--silent", "https://example.test"] {
            assert!(!super::is_deep_link(bad));
        }
    }
}
