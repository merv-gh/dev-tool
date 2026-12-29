#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::from_path(".env.worker");
    dt_executor::worker::serve(std::env::args().nth(1).as_deref() == Some("--trusted-host")).await
}
