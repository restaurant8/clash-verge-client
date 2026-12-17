//! Local diagnostics for intermittent Windows event-loop stalls.
//! Keep at most one callback outstanding, even if the window never responds.
use crate::{core::handle::Handle, process::AsyncHandler};
use clash_verge_logging::{Type, logging};
use std::time::Duration;
use tokio::{
    sync::oneshot,
    time::{Instant, sleep, timeout},
};

pub(crate) fn start(app: tauri::AppHandle) {
    AsyncHandler::spawn(move || async move {
        loop {
            sleep(Duration::from_secs(15)).await;
            if Handle::global().is_exiting() {
                return;
            }
            let (ack, mut received) = oneshot::channel();
            let sent = Instant::now();
            if app
                .run_on_main_thread(move || {
                    let _ = ack.send(());
                })
                .is_err()
            {
                return;
            }
            match timeout(Duration::from_secs(5), &mut received).await {
                Ok(Ok(())) => continue,
                Ok(Err(_)) => return,
                Err(_) if Handle::global().is_exiting() => return,
                Err(_) => {
                    // A suspend/resume can also expire a timer. Ignore long clock gaps.
                    let warn = sent.elapsed() < Duration::from_secs(10);
                    if warn {
                        logging!(warn, Type::Window, "Windows 窗口主线程超过 5 秒未响应");
                    }
                    if received.await.is_err() {
                        return;
                    }
                    if warn && !Handle::global().is_exiting() {
                        logging!(
                            warn,
                            Type::Window,
                            "Windows 窗口主线程恢复响应，耗时 {} ms",
                            sent.elapsed().as_millis()
                        );
                    }
                }
            }
        }
    });
}
