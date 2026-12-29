//! Offline provisioning for fresh installations. Never import, overwrite,
//! contact the SSH host or enable a private route during setup.
use crate::{coordinator, nonce};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{fs, io::Write, path::Path};

fn create(path: &Path, contents: &str) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    tmp.write_all(contents.as_bytes())?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(path)
        .context("cannot publish new pairing file")?;
    Ok(())
}

pub fn init(alias: &str) -> Result<()> {
    let home = coordinator::home()?;
    initialize(&home, alias)?;
    eprintln!(
        "Created offline lab configuration in {}. Securely transfer pc-setup/.env.worker and optionally pc-setup/.env.webui to the Linux installation. See docs/native-executor.md.",
        home.display()
    );
    Ok(())
}

fn initialize(home: &Path, alias: &str) -> Result<()> {
    coordinator::validate_alias(alias)?;
    for item in fs::read_dir(home)? {
        let name = item?.file_name().to_string_lossy().to_ascii_lowercase();
        ensure!(
            !matches!(
                name.as_str(),
                "config.json" | "envs.json" | "pc-setup" | ".env"
            ) && !(name.starts_with(".env.") && name != ".env.example"),
            "existing configuration or pairing files detected. Merge native/config.example.json manually or use an empty DT_HOME"
        );
    }
    let mut config: Value = serde_json::from_str(include_str!("../config.example.json"))?;
    config["execution"]["workers"]["lab"]["hostAlias"] = alias.into();
    config["execution"]
        .as_object_mut()
        .unwrap()
        .remove("routes");
    config["tests"]["targets"]
        .as_object_mut()
        .unwrap()
        .remove("lab-orders");
    let worker = nonce();
    let ui = nonce();
    let webui = nonce();
    let pc = home.join("pc-setup");
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&pc)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(&pc)?;
    create(
        &pc.join(".env.worker"),
        &include_str!("../worker.env.example")
            .replace("DT_WORKER_TOKEN=", &format!("DT_WORKER_TOKEN={worker}")),
    )?;
    create(
        &pc.join(".env.webui"),
        &include_str!("../webui.env.example")
            .replace("DT_UI_TOKEN=", &format!("DT_UI_TOKEN={ui}"))
            .replace("WEBUI_SECRET_KEY=", &format!("WEBUI_SECRET_KEY={webui}")),
    )?;
    create(
        &home.join(".env"),
        &format!("DT_WORKER_TOKEN={worker}\nDT_UI_TOKEN={ui}\n"),
    )?;
    create(
        &home.join("config.json"),
        &(serde_json::to_string_pretty(&config)? + "\n"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provision_offline_pair_once() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        assert!(initialize(home, "-bad").is_err());
        assert_eq!(fs::read_dir(home).unwrap().count(), 0);
        initialize(home, "test-host").unwrap();
        let read = |name: &str| fs::read_to_string(home.join(name)).unwrap();
        let config: Value = serde_json::from_str(&read("config.json")).unwrap();
        assert_eq!(
            config["execution"]["workers"]["lab"]["hostAlias"],
            "test-host"
        );
        assert!(config["execution"].get("routes").is_none());
        assert_eq!(config["tests"]["targets"].as_object().unwrap().len(), 2);
        let laptop = read(".env");
        let worker = read("pc-setup/.env.worker");
        let ui = read("pc-setup/.env.webui");
        let secret = |s: &str, k: &str| {
            s.lines()
                .find_map(|line| line.strip_prefix(k))
                .unwrap()
                .to_string()
        };
        let a = secret(&laptop, "DT_WORKER_TOKEN=");
        let b = secret(&laptop, "DT_UI_TOKEN=");
        let c = secret(&ui, "WEBUI_SECRET_KEY=");
        assert!(
            [&a, &b, &c]
                .into_iter()
                .all(|s| crate::id(s) && !read("config.json").contains(s))
        );
        assert_eq!(secret(&worker, "DT_WORKER_TOKEN="), a);
        assert_eq!(secret(&ui, "DT_UI_TOKEN="), b);
        assert!(!worker.contains(&b) && !ui.contains(&a) && !laptop.contains(&c));
        assert!(initialize(home, "second").is_err());
        assert_eq!(read(".env"), laptop);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for name in [
                ".env",
                "config.json",
                "pc-setup",
                "pc-setup/.env.worker",
                "pc-setup/.env.webui",
            ] {
                assert_eq!(
                    fs::metadata(home.join(name)).unwrap().permissions().mode() & 0o077,
                    0
                );
            }
        }
    }

    #[test]
    fn existing_configuration_prevents_all_writes() {
        for file in ["config.json", "envs.json", ".env", ".env.dev", "pc-setup"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(file);
            fs::write(&path, "existing").unwrap();
            assert!(initialize(dir.path(), "test-host").is_err());
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
            assert_eq!(fs::read_to_string(&path).unwrap(), "existing");
        }
    }
}
