//! One rootless engine per JVM build. Only its Unix socket is mounted into
//! the build. Published ports live in the job network namespace. The engine
//! has no access to the worker, the host daemon, or other jobs' volumes.
use crate::{Build, Tool, admission::Resources, runtime::docker, worker::Task};
use anyhow::{Context, Result, ensure};
use std::{collections::BTreeSet, fs, path::Path, process::Stdio, time::Duration};
use tokio::{process::Command, time::timeout};

const IMAGE: &str = "docker:28.5.2-dind-rootless";
const ENGINE: Resources = Resources {
    slots: 0,
    memory_mib: 3072,
    cpu_millis: 2000,
};

pub(crate) async fn installed(host: bool) -> Option<String> {
    if host || !cfg!(target_os = "linux") || !Path::new("/dev/net/tun").exists() {
        return None;
    }
    let id = docker(&["image", "inspect", "--format", "{{.Id}}", IMAGE])
        .await
        .ok()?;
    id.strip_prefix("sha256:")
        .is_some_and(crate::id)
        .then_some(id)
}

// Avoid starving small workers or charging a Node or lease job for an
// engine. Capacity is reserved until all labelled containers are gone.
pub(crate) fn reserve(tool: Tool, mut cost: Resources, total: Resources) -> Option<Resources> {
    if tool == Tool::Node {
        return None;
    }
    cost.memory_mib += ENGINE.memory_mib;
    cost.cpu_millis += ENGINE.cpu_millis;
    cost.fits(total).then_some(cost)
}

// Only seed public, versioned service images explicitly referenced by the
// submitted project. Never let the build enumerate or export host images.
fn public_tag(s: &str) -> bool {
    let Some((repo, tag)) = s.split_once(':') else {
        return false;
    };
    matches!(
        repo,
        "postgres"
            | "redis"
            | "confluentinc/cp-kafka"
            | "apache/kafka"
            | "rabbitmq"
            | "mysql"
            | "mariadb"
            | "mongo"
    ) && tag.len() <= 40
        && tag.starts_with(|c: char| c.is_ascii_digit())
        && tag
            .trim_end_matches("-alpine")
            .split('.')
            .all(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
}
fn requested(files: &[crate::File], root: &Path) -> BTreeSet<String> {
    let mut tags = BTreeSet::new();
    for file in files {
        if file.size > 1024 * 1024
            || !matches!(
                Path::new(&file.path).extension().and_then(|s| s.to_str()),
                Some(
                    "gradle"
                        | "kts"
                        | "kt"
                        | "java"
                        | "groovy"
                        | "scala"
                        | "properties"
                        | "yml"
                        | "yaml"
                        | "xml"
                        | "toml"
                )
            )
        {
            continue;
        }
        let Ok(text) = fs::read_to_string(root.join(&file.path)) else {
            continue;
        };
        for token in text.split(|c: char| !(c.is_ascii_alphanumeric() || "._-/:".contains(c))) {
            if public_tag(token) {
                tags.insert(token.to_owned());
                if tags.len() == 8 {
                    return tags;
                }
            }
        }
    }
    tags
}
async fn seed(engine: &str, tags: BTreeSet<String>) -> Result<()> {
    let mut images = vec![];
    for tag in tags {
        let Ok(digests) = docker(&[
            "image",
            "inspect",
            "--format",
            "{{range .RepoDigests}}{{println .}}{{end}}",
            &tag,
        ])
        .await
        else {
            continue;
        };
        let prefix = format!("{}@sha256:", tag.split_once(':').unwrap().0);
        if digests
            .lines()
            .any(|d| d.strip_prefix(&prefix).is_some_and(crate::id))
        {
            images.push(tag)
        }
    }
    if images.is_empty() {
        return Ok(());
    }
    let mut save = Command::new("docker")
        .arg("save")
        .args(images)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let pipe: Stdio = save.stdout.take().unwrap().try_into()?;
    let loaded = Command::new("docker")
        .args(["exec", "-i", engine, "docker", "load", "--quiet"])
        .stdin(pipe)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .status()
        .await?;
    ensure!(
        save.wait().await?.success() && loaded.success(),
        "loading cached Testcontainers images failed"
    );
    Ok(())
}

pub(crate) async fn attach(
    cmd: &mut Command,
    b: &Build,
    root: &Path,
    net: &str,
    task: &Task,
    image: &str,
) -> Result<String> {
    task.update(|s| s.message = "starting private Testcontainers engine".into());
    let dir = root.parent().unwrap().join("testcontainers");
    fs::create_dir(&dir)?;
    // The parent worker home is 0700. The image's rootless user (1000)
    // can differ from the uid running the worker and the build.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        use std::os::unix::fs::PermissionsExt;
        let mode = if dir.metadata()?.uid() == 1000 {
            0o700
        } else {
            0o777
        };
        fs::set_permissions(&dir, fs::Permissions::from_mode(mode))?;
    }
    let [mem, cpu] = ENGINE.docker_limits();
    // Ubuntu ships an explicit userns profile for RootlessKit. Only this
    // sidecar needs nested mounts and user namespaces, never the build.
    let profile = if Path::new("/etc/apparmor.d/rootlesskit").is_file() {
        "apparmor=rootlesskit"
    } else {
        "apparmor=unconfined"
    };
    let engine = docker(&[
        "run",
        "-d",
        "--pull=never",
        "--label",
        &format!("dt.remote={}", b.run),
        "--network",
        net,
        "--user=1000:1000",
        "--cap-drop=ALL",
        "--cap-add=SETUID",
        "--cap-add=SETGID",
        "--device=/dev/net/tun",
        "--security-opt=seccomp=unconfined",
        "--security-opt=systempaths=unconfined",
        "--security-opt",
        profile,
        "--pids-limit=768",
        &mem,
        &cpu,
        "-e",
        "DOCKERD_ROOTLESS_ROOTLESSKIT_NET=slirp4netns",
        "-e",
        "DOCKER_HOST=unix:///dt/docker.sock",
        "-v",
        &format!("{}:/dt", dir.display()),
        "-v",
        &format!("{}:/src:ro", root.display()),
        image,
        "dockerd",
        "--host=unix:///dt/docker.sock",
        "--storage-driver=overlay2",
        "--log-level=warn",
    ])
    .await
    .context("starting the private Testcontainers engine failed")?;
    ensure!(crate::id(&engine), "invalid Testcontainers engine id");
    let socket = dir.join("docker.sock");
    let ready = async {
        loop {
            if socket.exists()
                && docker(&[
                    "exec",
                    &engine,
                    "docker",
                    "info",
                    "--format",
                    "{{.ServerVersion}}",
                ])
                .await
                .is_ok()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    };
    tokio::select! {
        _=task.stop.cancelled()=>anyhow::bail!("cancelled"),
        r=timeout(Duration::from_secs(15),ready)=>r.context("rootless Docker did not start; check user namespaces and overlayfs on the PC")?,
    }
    docker(&["exec", &engine, "chmod", "666", "/dt/docker.sock"]).await?;
    task.update(|s| s.message = "loading cached Testcontainers images".into());
    let files = b.files.clone();
    let path = root.to_path_buf();
    let tags = tokio::task::spawn_blocking(move || requested(&files, &path)).await?;
    tokio::select! {
        _=task.stop.cancelled()=>anyhow::bail!("cancelled"),
        r=timeout(Duration::from_secs(120),seed(&engine,tags))=> {
            // Cache misses can still use the job's normal registry route.
            if !matches!(r, Ok(Ok(()))) {
                task.update(|s| s.output.push_str("Could not preload all cached Testcontainers images. Missing images require registry access.\n"));
            }
        },
    }
    // The worker removes the whole daemon and anonymous volumes even on
    // cancellation or recovery, so Ryuk and its socket bind are unnecessary.
    cmd.args([
        "--mount",
        &format!(
            "type=bind,src={},dst=/var/run/docker.sock,readonly",
            socket.display()
        ),
        "-e",
        "DOCKER_HOST=unix:///var/run/docker.sock",
        "-e",
        "TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1",
        "-e",
        "TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/dt/docker.sock",
        "-e",
        "TESTCONTAINERS_RYUK_DISABLED=true",
        "-e",
        "TESTCONTAINERS_CHECKS_DISABLE=true",
    ]);
    Ok(if net.starts_with("container:") {
        net.to_owned()
    } else {
        format!("container:{engine}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_release_tags_of_public_services_can_be_seeded() {
        for value in [
            "postgres:14",
            "postgres:16-alpine",
            "confluentinc/cp-kafka:6.2.1",
            "redis:7-alpine",
        ] {
            assert!(public_tag(value))
        }
        for value in [
            "db:14",
            "private/postgres:14",
            "postgres:14-private",
            "postgres:latest",
            "postgres:",
            "--help",
            "postgres:14@sha256:abcd",
        ] {
            assert!(!public_tag(value))
        }
    }
    #[test]
    fn engine_budget_is_additive_and_never_oversubscribed() {
        let cost = Resources::routed(true, 1, true);
        assert!(reserve(Tool::Node, cost, Resources::slots(2)).is_none());
        assert!(reserve(Tool::Gradle, cost, cost).is_none());
        let job = reserve(Tool::Maven, cost, Resources::slots(2)).unwrap();
        assert_eq!(job.memory_mib, cost.memory_mib + ENGINE.memory_mib);
        assert_eq!(job.cpu_millis, cost.cpu_millis + ENGINE.cpu_millis);
        assert_eq!(job.slots, 1);
    }
}
