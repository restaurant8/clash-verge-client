//! Read-only service status. A stopped or uninstalled service cannot answer
//! pipe requests. On access errors fall back to the short, bounded IPC probe.
use windows_sys::Win32::{
    Foundation::{ERROR_SERVICE_DOES_NOT_EXIST, GetLastError},
    System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT, SERVICE_PAUSED,
        SERVICE_QUERY_STATUS, SERVICE_STATUS, SERVICE_STOP_PENDING, SERVICE_STOPPED,
    },
};

pub fn inactive() -> bool {
    // SAFETY: local default SCM, query rights only, null-terminated constant
    // service name; each successful open is closed exactly once below.
    unsafe {
        let manager = OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT);
        if manager.is_null() {
            return false;
        }
        let service = OpenServiceW(manager, windows_sys::w!("muacloud_service"), SERVICE_QUERY_STATUS);
        let inactive = if service.is_null() {
            GetLastError() == ERROR_SERVICE_DOES_NOT_EXIST
        } else {
            let mut status = SERVICE_STATUS::default();
            let queried = QueryServiceStatus(service, &mut status);
            CloseServiceHandle(service);
            queried != 0
                && matches!(
                    status.dwCurrentState,
                    SERVICE_STOPPED | SERVICE_STOP_PENDING | SERVICE_PAUSED
                )
        };
        CloseServiceHandle(manager);
        inactive
    }
}

pub async fn confirmed_inactive() -> bool {
    matches!(
        tokio::time::timeout(
            std::time::Duration::from_millis(450),
            tokio::task::spawn_blocking(inactive)
        )
        .await,
        Ok(Ok(true))
    )
}
