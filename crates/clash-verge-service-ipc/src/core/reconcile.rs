use crate::core::process::stop_previous_core;
use crate::core::runtime::{
    cleanup_core_socket, is_core_socket_reachable, read_core_runtime_record, remove_core_runtime_record,
};
use anyhow::Result;
use tracing::info;

pub async fn reconcile_service_startup() -> Result<()> {
    info!("Running service startup reconciliation");

    let Some(record) = read_core_runtime_record().await? else {
        return Ok(());
    };

    stop_previous_core(&record).await?;
    anyhow::ensure!(
        !is_core_socket_reachable(&record.ipc_path).await,
        "previous IPC endpoint is still in use, refusing to replace it"
    );
    cleanup_core_socket(&record.ipc_path).await;
    remove_core_runtime_record().await;
    Ok(())
}
