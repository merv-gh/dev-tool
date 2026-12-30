//! Single config, one loopback MCP endpoint. No pairing or session overlay.
use anyhow::{Context, Result, ensure};
use std::{env, path::PathBuf};
use tokio::process::Command;

pub async fn start(input: PathBuf) -> Result<()> {
    let path = if input.is_dir() {
        input.join("config.json")
    } else {
        input
    };
    ensure!(
        path.is_file() && path.file_name().is_some_and(|name| name == "config.json"),
        "expected config.json or a folder containing config.json"
    );
    // Keep sibling .env files and data with the selected directory even if
    // config.json itself is a symlink.
    let directory = env::current_dir()?.join(path);
    let home = &directory
        .parent()
        .unwrap()
        .canonicalize()
        .context("open config folder")?;
    let (mut node, script, _runtime) = runtime()?;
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
    #[cfg(unix)]
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let shutdown = async {
        #[cfg(unix)]
        tokio::select! {_=tokio::signal::ctrl_c()=>(),_=term.recv()=>()}
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
    };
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
        _=shutdown=>{child.kill().await?;}
    }
    Ok(())
}

#[cfg(not(feature = "embedded"))]
fn runtime() -> Result<(Command, PathBuf, Option<tempfile::TempDir>)> {
    let dir = env::current_exe()?.parent().unwrap().to_path_buf();
    let script = dir.join("dist/dt.js");
    let script = if script.exists() {
        script
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../dist/dt.js")
            .canonicalize()?
    };
    Ok((Command::new("node"), script, None))
}

#[cfg(feature = "embedded")]
fn runtime() -> Result<(Command, PathBuf, Option<tempfile::TempDir>)> {
    use std::fs;
    let assets: &[(&str, &[u8])] = include!(env!("DT_EMBED_MANIFEST"));
    let root = tempfile::Builder::new().prefix("dt-runtime-").tempdir()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700))?;
    }
    for (name, data) in assets {
        let path = root.path().join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(path, data)?;
    }
    let node = root.path().join(format!("node{}", env::consts::EXE_SUFFIX));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&node, fs::Permissions::from_mode(0o700))?;
    }
    Ok((
        Command::new(node),
        root.path().join("dist/dt.js"),
        Some(root),
    ))
}
