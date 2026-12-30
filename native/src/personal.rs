//! Single config, one loopback MCP endpoint. No pairing or session overlay.
use anyhow::{Context, Result, ensure};
use std::{env, path::PathBuf};
use tokio::process::Command;

pub async fn start(file: PathBuf) -> Result<()> {
    let path = file.canonicalize().context("open config.json")?;
    ensure!(
        path.is_file() && path.file_name().unwrap() == "config.json",
        "expected a path to config.json"
    );
    let home = path.parent().unwrap();
    let dir = env::current_exe()?.parent().unwrap().to_path_buf();
    let script = dir.join("dist/dt.js");
    let script = if script.exists() {
        script
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../dist/dt.js")
            .canonicalize()?
    };
    let mut node = Command::new("node");
    let port = env::var("DT_PORT")
        .unwrap_or_else(|_| "4000".into())
        .parse::<u16>()?;
    ensure!(port > 0, "invalid laptop port");
    let catalog = crate::catalog::Service::new(home, false).await?;
    catalog.configure(&mut node)?;
    for key in [
        "DT_NATIVE_URL",
        "DT_NATIVE_TOKEN",
        "DT_NATIVE_SEMANTIC",
        "DT_WORKER_TOKEN",
    ] {
        node.env_remove(key);
    }
    let _peers = crate::coordinator::attach(home, port, &mut node).await?;
    let mut child = node
        .arg(script)
        .arg("personal")
        .arg("--port")
        .arg(port.to_string())
        .env("DT_HOME", home)
        .env("DT_PERSONAL", "1")
        .kill_on_drop(true)
        .spawn()?;
    tokio::select! {
        r=catalog.serve()=>r?,
        r=child.wait()=>ensure!(r?.success(),"MCP server exited"),
        _=tokio::signal::ctrl_c()=>{child.kill().await?;}
    }
    Ok(())
}
