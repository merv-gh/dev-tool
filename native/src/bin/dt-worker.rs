#[tokio::main]
async fn main() -> anyhow::Result<()> {
    #[cfg(target_os = "linux")]
    if std::env::args().nth(1).as_deref() == Some("--network-helper") {
        return dt_executor::gateway::serve().await;
    }
    let _ = dotenvy::from_path(".env.worker");
    if std::env::args().nth(1).as_deref() == Some("--personal") {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:4102").await?;
        return tokio::select! {
            r=dt_executor::broker::provider::serve(listener,dt_executor::token()?)=>r,
            r=dt_executor::worker::serve(false)=>r,
        };
    }
    dt_executor::worker::serve(std::env::args().nth(1).as_deref() == Some("--trusted-host")).await
}
