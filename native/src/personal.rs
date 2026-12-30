//! Single config, one loopback MCP endpoint. No pairing or session overlay.
use anyhow::{Context, Result, ensure};
use std::{env, path::PathBuf};
use tokio::process::Command;

fn config_home(input: PathBuf) -> Result<PathBuf> {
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
    directory
        .parent()
        .unwrap()
        .canonicalize()
        .context("open config folder")
}

pub async fn start(input: PathBuf) -> Result<()> {
    let home = &config_home(input)?;
    let (mut node, script, _runtime) = runtime()?;
    let port = env::var("DT_PORT")
        .unwrap_or_else(|_| "4000".into())
        .parse::<u16>()?;
    ensure!(port > 0, "invalid laptop port");
    let catalog = crate::catalog::Service::new(home, false).await?;
    catalog.configure(&mut node)?;
    // A personal MCP process never joins an inherited server or runner.
    // Credentials explicitly configured in this home are still checked.
    for key in [
        "DT_API_KEY",
        "DT_SECURITY_PROFILE",
        "DT_TRUST_NETWORK",
        "DT_RUNNER_URL",
        "DT_RUNNER_TOKEN",
        "DT_NATIVE_ADMISSION",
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
static ASSETS: &[(&str, &[u8])] = include!(env!("DT_EMBED_MANIFEST"));
#[cfg(not(feature = "embedded"))]
static ASSETS: &[(&str, &[u8])] = &[];

#[cfg(feature = "embedded")]
fn runtime() -> Result<(Command, PathBuf, Option<tempfile::TempDir>)> {
    use std::fs;
    let root = tempfile::Builder::new().prefix("dt-runtime-").tempdir()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700))?;
    }
    for &(name, data) in ASSETS {
        if name == "worker.tar" {
            continue;
        }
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

// No destination, worker name or local path is interpolated into this remote script.
// Only the two release files go over stdin. The installer verifies the archive.
const INSTALL: &str = r#"sh -c 'set -eu
umask 077
stage=$(mktemp -d)
trap "rm -rf -- \"\$stage\"" EXIT
tar -xf - -C "$stage" install_worker.sh dt-worker-linux-x64.tar.gz
DT_WORKER_ARCHIVE="$stage/dt-worker-linux-x64.tar.gz" sh "$stage/install_worker.sh" >&2'"#;

fn register(config: &mut serde_json::Value, name: &str, dest: &str) -> Result<bool> {
    use serde_json::json;
    ensure!(
        name.len() <= 24
            && name.starts_with(|c: char| c.is_ascii_lowercase())
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
            && !name.contains("--")
            && !matches!(name, "local" | "direct" | "offline"),
        "invalid worker name"
    );
    let root = config.as_object_mut().context("expected a config object")?;
    let execution = root
        .entry("execution")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("invalid execution config")?;
    let workers = execution
        .entry("workers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("invalid workers config")?;
    let entry = json!({"ssh":dest});
    if let Some(prior) = workers.get(name) {
        ensure!(
            *prior == entry,
            "worker name already in use; choose another --name"
        );
        return Ok(false);
    }
    ensure!(
        !workers.values().any(|v| v["ssh"] == dest),
        "SSH destination already registered under another name"
    );
    workers.insert(name.into(), entry);
    Ok(true)
}

pub async fn deploy(mut args: impl Iterator<Item = String>) -> Result<()> {
    use std::{fs, io::Write, process::Stdio, time::Duration};
    use tokio::io::AsyncWriteExt;
    let dest = args
        .next()
        .context("usage: dt deploy-worker USER@HOST [--config FILE_OR_FOLDER] [--name pc]")?;
    let mut name = "pc".to_owned();
    let mut input = env::var_os("DT_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--name" => name = args.next().context("missing worker name")?,
            "--config" => input = args.next().context("missing config folder")?.into(),
            _ => anyhow::bail!("expected --name or --config"),
        }
    }
    let file = config_home(input)?.join("config.json");
    ensure!(
        file.symlink_metadata()?.is_file(),
        "use a regular config.json to register a worker"
    );
    let original = fs::read_to_string(&file)?;
    let mut config = serde_json::from_str(original.trim_start_matches('\u{feff}'))?;
    let changed = register(&mut config, &name, &dest)?;
    let (mut cmd, host) = crate::coordinator::worker_ssh(&dest)?;
    let bundle = ASSETS
        .iter()
        .find(|(key,_)| *key=="worker.tar")
        .context("this build lacks the embedded worker; use a release binary or build with DT_WORKER_RELEASE")?.1;
    cmd.args(["-o", "ClearAllForwardings=yes", "--", host, INSTALL])
        .stdin(Stdio::piped())
        .stdout(Stdio::null());
    eprintln!("Deploying {name} via SSH to {dest}...");
    tokio::time::timeout(Duration::from_secs(1800), async {
        let mut child = cmd.spawn().context("start OpenSSH")?;
        let sent = child.stdin.take().unwrap().write_all(bundle).await;
        ensure!(
            child.wait().await?.success(),
            "remote worker installation failed; local config unchanged"
        );
        sent.context("send worker package")?;
        Ok::<(), anyhow::Error>(())
    })
    .await
    .context("SSH deployment timed out; check the worker before retrying")??;
    ensure!(
        fs::read_to_string(&file)? == original,
        "worker installed but config changed; retry to register"
    );
    if changed {
        let mut tmp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
        serde_json::to_writer_pretty(&mut tmp, &config)?;
        writeln!(tmp)?;
        tmp.as_file().sync_all()?;
        tmp.persist(&file)?;
    }
    println!(
        "{}",
        serde_json::json!({"worker":name,"ssh":dest,"installed":true,"configChanged":changed,"restartRequired":changed})
    );
    Ok(())
}
