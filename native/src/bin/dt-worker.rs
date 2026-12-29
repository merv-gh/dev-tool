#[tokio::main]
async fn main() -> anyhow::Result<()> {
    #[cfg(target_os = "linux")]
    if std::env::args().nth(1).as_deref() == Some("--network-helper") {
        return dt_executor::gateway::serve().await;
    }
    let _ = dotenvy::from_path(".env.worker");
    dt_executor::worker::serve(std::env::args().nth(1).as_deref() == Some("--trusted-host")).await
}
