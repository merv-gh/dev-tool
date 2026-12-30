use crate::{
    Build, Tool,
    admission::{BUILD, POSTGRES},
    artifacts,
    worker::Task,
};
use anyhow::{Result, bail, ensure};
use std::{env, fs, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[cfg(unix)]
async fn forward(
    socket: &Path,
    port: u16,
    key: Option<String>,
    network: bool,
    stop: CancellationToken,
) -> Result<()> {
    use tokio::io::AsyncWriteExt;
    use tokio::net::{TcpStream, UnixListener};
    // Linux limits sun_path to 108 bytes. Resolve the parent by file descriptor
    // so long install paths and run IDs do not change the path seen by Docker.
    #[cfg(target_os = "linux")]
    let listener = {
        use std::os::fd::AsRawFd;
        let parent = fs::File::open(socket.parent().unwrap())?;
        let alias = std::path::PathBuf::from(format!("/proc/self/fd/{}", parent.as_raw_fd()));
        UnixListener::bind(alias.join(socket.file_name().unwrap()))?
    };
    #[cfg(not(target_os = "linux"))]
    let listener = UnixListener::bind(socket)?;
    tokio::spawn(async move {
        let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(32));
        loop {
            let Ok((mut client, _)) =
                (tokio::select! {_=stop.cancelled()=>return,c=listener.accept()=>c})
            else {
                return;
            };
            let Ok(slot) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let key = key.clone();
            let stop = stop.clone();
            tokio::spawn(async move {
                let _slot = slot;
                let relay = async {
                    let mut server = TcpStream::connect(("127.0.0.1", port)).await?;
                    if let Some(key) = key {
                        server.write_all(key.as_bytes()).await?;
                        if !network {
                            ensure!(server.read_u8().await? == 1, "denied");
                        }
                    }
                    tokio::io::copy_bidirectional(&mut client, &mut server).await?;
                    Ok::<_, anyhow::Error>(())
                };
                tokio::select! {_=stop.cancelled()=>(),_=relay=>()}
            });
        }
    });
    Ok(())
}
#[cfg(unix)]
pub async fn web_gateway(home: &Path) -> Result<()> {
    let path = home.join("ui");
    fs::create_dir_all(&path)?;
    let s = path.join("mcp.sock");
    if s.exists() {
        fs::remove_file(&s)?
    }
    forward(&s, 14000, None, false, CancellationToken::new()).await
}

pub(crate) async fn docker(args: &[&str]) -> Result<String> {
    let output = timeout(
        Duration::from_secs(30),
        Command::new("docker")
            .args(args)
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    ensure!(
        output.status.success(),
        "docker {} failed: {}",
        args[0],
        String::from_utf8_lossy(&output.stderr[..output.stderr.len().min(512)])
    );
    Ok(String::from_utf8(output.stdout)?.trim().to_owned())
}
pub async fn cleanup(run: &str) -> Result<()> {
    let filter = format!("label=dt.remote={run}");
    for id in docker(&["ps", "-aq", "--filter", &filter]).await?.lines() {
        docker(&["rm", "-fv", id]).await?;
    }
    for id in docker(&["network", "ls", "-q", "--filter", &filter])
        .await?
        .lines()
    {
        docker(&["network", "rm", id]).await?;
    }
    Ok(())
}

#[cfg(unix)]
fn uid() -> String {
    // SAFETY: these POSIX functions have no preconditions or failure cases.
    unsafe { format!("{}:{}", libc::geteuid(), libc::getegid()) }
}
#[cfg(not(unix))]
fn uid() -> String {
    "1000:1000".into()
}

pub(crate) fn image(var: &str, default: &str) -> String {
    env::var(var).unwrap_or_else(|_| default.into())
}

fn tool_image(tool: &Tool) -> String {
    match tool {
        Tool::Gradle => image("DT_GRADLE_IMAGE", "gradle:8.14-jdk21"),
        Tool::Maven => image("DT_MAVEN_IMAGE", "maven:3.9-eclipse-temurin-21"),
        Tool::Node => image("DT_NODE_IMAGE", "node:22-bookworm"),
    }
}
pub async fn missing_images(req: &crate::Requirements) -> Vec<&'static str> {
    let mut images = vec![("build", tool_image(&req.tool))];
    if req.postgres {
        images.push(("postgres", image("DT_PG_IMAGE", "postgres:16-alpine")));
    }
    if req.network {
        images.push(("network", image("DT_NETWORK_IMAGE", "dt-network:1")));
    }
    if req.relay && (!req.network || req.postgres) {
        images.push(("relay", image("DT_RELAY_IMAGE", "alpine/socat:latest")));
    }
    let mut missing = vec![];
    for (name, tag) in images {
        if !matches!(
            timeout(
                Duration::from_secs(3),
                docker(&["image", "inspect", "--format", "{{.Id}}", &tag])
            )
            .await,
            Ok(Ok(_))
        ) {
            missing.push(name);
        }
    }
    missing
}

// Only the one-shot initializer gets NET_ADMIN inside the fresh, empty
// namespace. It has no mounts. Neither helper uses the host network, and
// the application gets neither a capability nor the worker socket.
#[cfg(target_os = "linux")]
async fn network(
    root: &Path,
    label: &str,
    key: String,
    task: &Task,
    stop: &CancellationToken,
) -> Result<String> {
    use crate::admission::RELAY;
    task.update(|s| s.message = "preparing isolated laptop network".into());
    let dir = root.parent().unwrap().join("network");
    fs::create_dir(&dir)?;
    forward(
        &dir.join("route.sock"),
        14200,
        Some(key),
        true,
        stop.clone(),
    )
    .await?;
    let tag = image("DT_NETWORK_IMAGE", "dt-network:1");
    let image = docker(&["image", "inspect", "--format", "{{.Id}}", &tag]).await?;
    ensure!(
        image.strip_prefix("sha256:").is_some_and(crate::id),
        "unknown network image"
    );
    let [mem, cpu] = RELAY.docker_limits();
    let relay = docker(&[
        "run",
        "-d",
        "--pull=never",
        "--network=none",
        "--dns=127.0.0.53",
        "--label",
        label,
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--read-only",
        "--pids-limit=32",
        "--sysctl",
        "net.ipv4.ip_unprivileged_port_start=0",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=1m,mode=1777",
        "--user",
        &uid(),
        &mem,
        &cpu,
        "-e",
        "TOKIO_WORKER_THREADS=2",
        "-v",
        &format!("{}:/relay:ro", dir.display()),
        "-v",
        &format!("{}:/dt-worker:ro", env::current_exe()?.display()),
        "--entrypoint",
        "/dt-worker",
        &image,
        "--network-helper",
    ])
    .await?;
    ensure!(crate::id(&relay), "invalid relay container");
    let net = format!("container:{relay}");
    ensure!(!task.stop.is_cancelled(), "cancelled");
    // All non-loopback TCP is locally delivered to the Rust relay. There
    // is no external interface or alternate route if SSH or the VPN fails.
    let setup = r#"ip route add local default dev lo src 127.0.0.1
nft add table ip dt
nft "add chain ip dt out { type nat hook output priority dstnat; policy accept; }"
nft add rule ip dt out ip daddr != 127.0.0.0/8 tcp dport 1-65535 redirect to :18080
nft "add chain ip dt filter { type filter hook output priority filter; policy accept; }"
nft add rule ip dt filter ip daddr != 127.0.0.0/8 drop"#;
    docker(&[
        "run",
        "--rm",
        "--pull=never",
        "--network",
        &net,
        "--label",
        label,
        "--cap-drop=ALL",
        "--cap-add=NET_ADMIN",
        "--read-only",
        "--security-opt=no-new-privileges",
        "--pids-limit=16",
        "--memory=32m",
        "--cpus=0.125",
        "--entrypoint",
        "sh",
        &image,
        "-ec",
        setup,
    ])
    .await?;
    docker(&["exec", &relay, "test", "-f", "/tmp/ready"]).await?;
    ensure!(!task.stop.is_cancelled(), "cancelled");
    Ok(net)
}

// A networked build must never put PostgreSQL (including a restored SQL
// script) in the VPN relay's network namespace. The only shared filesystem
// is a job-local socket directory, mounted read-only by a separate client.
// Neither the database nor the build receives the route socket.
async fn start_postgres(
    net: &str,
    label: &str,
    task: &Task,
    socket: Option<&Path>,
) -> Result<String> {
    task.update(|s| s.message = "starting disposable PostgreSQL".into());
    let [memory, cpu] = POSTGRES.docker_limits();
    let pg_image = image("DT_PG_IMAGE", "postgres:16-alpine");
    let mount;
    let mut args = vec![
        "run",
        "-d",
        "--pull=never",
        "--label",
        label,
        &memory,
        &cpu,
        "--tmpfs",
        "/var/lib/postgresql/data",
        "-e",
        "POSTGRES_USER=dt",
        "-e",
        "POSTGRES_PASSWORD=dt",
        "-e",
        "POSTGRES_DB=dt",
    ];
    if let Some(dir) = socket {
        fs::create_dir(dir)?;
        // The parent is private to the worker. The image's postgres UID must
        // be able to publish a socket even when it differs from the operator.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o733))?;
        }
        mount = format!("{}:/dt-pg", dir.display());
        args.extend([
            "--network=none",
            "-v",
            &mount,
            &pg_image,
            "postgres",
            "-c",
            "unix_socket_directories=/var/run/postgresql,/dt-pg",
        ]);
    } else {
        args.extend(["--network", net, "--network-alias", "postgres", &pg_image]);
    }
    let pg = docker(&args).await?;
    ensure!(crate::id(&pg), "invalid database container");
    for _ in 0..45 {
        ensure!(!task.stop.is_cancelled(), "cancelled");
        if docker(&["exec", &pg, "pg_isready", "-h", "127.0.0.1", "-U", "dt"])
            .await
            .is_ok()
        {
            if let Some(dir) = socket {
                docker(&["exec", &pg, "pg_isready", "-h", "/dt-pg", "-U", "dt"]).await?;
                let [memory, cpu] = crate::admission::RELAY.docker_limits();
                let client = docker(&[
                    "run",
                    "-d",
                    "--pull=never",
                    "--network",
                    net,
                    "--label",
                    label,
                    "--user",
                    &uid(),
                    "--cap-drop=ALL",
                    "--security-opt=no-new-privileges",
                    "--read-only",
                    &memory,
                    &cpu,
                    "--pids-limit=64",
                    "-v",
                    &format!("{}:/pg:ro", dir.display()),
                    &image("DT_RELAY_IMAGE", "alpine/socat:latest"),
                    "TCP4-LISTEN:5432,bind=127.0.0.1,fork,reuseaddr",
                    "UNIX-CONNECT:/pg/.s.PGSQL.5432",
                ])
                .await?;
                ensure!(crate::id(&client), "invalid database relay");
                docker(&[
                    "exec",
                    &client,
                    "socat",
                    "-u",
                    "OPEN:/dev/null",
                    "TCP4:127.0.0.1:5432,retry=10,interval=0.1",
                ])
                .await?;
            }
            return Ok(pg);
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    bail!("PostgreSQL readiness timeout")
}

async fn dependencies(
    b: &Build,
    root: &Path,
    net: &str,
    label: &str,
    task: &Task,
    stop: &CancellationToken,
) -> Result<Option<String>> {
    #[cfg(not(unix))]
    {
        let _ = (root, stop);
        ensure!(b.routes.is_empty(), "requires a Linux worker");
    }
    docker(&["network", "create", "--internal", "--label", label, net]).await?;
    let pg_id = if b.postgres {
        Some(start_postgres(net, label, task, None).await?)
    } else {
        None
    };
    #[cfg(unix)]
    for (i, r) in b.routes.iter().enumerate() {
        ensure!(!task.stop.is_cancelled(), "cancelled");
        let dir = root.parent().unwrap().join(format!("relay-{i}"));
        fs::create_dir(&dir)?;
        forward(
            &dir.join("route.sock"),
            14200,
            Some(r.capability.clone()),
            false,
            stop.clone(),
        )
        .await?;
        let [memory, cpu] = crate::admission::RELAY.docker_limits();
        docker(&[
            "run",
            "-d",
            "--pull=never",
            "--network",
            net,
            "--network-alias",
            &r.host,
            "--label",
            label,
            "--user",
            &uid(),
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--read-only",
            &memory,
            &cpu,
            "--pids-limit=32",
            "--sysctl",
            "net.ipv4.ip_unprivileged_port_start=0",
            "-v",
            &format!("{}:/relay:ro", dir.display()),
            &image("DT_RELAY_IMAGE", "alpine/socat:latest"),
            &format!("TCP-LISTEN:{},fork,reuseaddr", r.port),
            "UNIX-CONNECT:/relay/route.sock",
        ])
        .await?;
    }
    Ok(pg_id)
}

// Gradle fingerprints task inputs and classpaths itself. Also isolate its
// local output cache across toolchains, wrappers and dependency definitions.
fn gradle_cache_key(b: &Build, platform: &str) -> Result<String> {
    let inputs: Vec<_> = b
        .files
        .iter()
        .filter(|f| {
            let name = f.path.rsplit('/').next().unwrap();
            name.starts_with("gradlew")
                || name.ends_with(".gradle")
                || name.ends_with(".gradle.kts")
                || name.ends_with(".lockfile")
                || name.ends_with(".toml")
                || name.starts_with("gradle-wrapper.")
                || f.path.starts_with("buildSrc/")
                || f.path.starts_with("build-logic/")
        })
        .collect();
    Ok(crate::digest(serde_json::to_vec(&(
        platform,
        std::env::consts::ARCH,
        std::env::consts::OS,
        b.use_image_tool,
        inputs,
    ))?))
}
fn gradle_hits(output: &str) -> Result<usize> {
    let mut hits = 0;
    for line in output
        .lines()
        .filter_map(|line| line.strip_prefix("> Task "))
    {
        let Some((task, state)) = line.split_once(' ') else {
            continue;
        };
        let name = task.rsplit(':').next().unwrap_or_default();
        ensure!(
            !(name == "test" && matches!(state, "FROM-CACHE" | "UP-TO-DATE")),
            "Gradle reused test results instead of executing tests"
        );
        if state == "FROM-CACHE" && name.starts_with("compile") {
            hits += 1;
        }
    }
    Ok(hits)
}
fn profile(b: &Build, root: &Path) -> Result<Vec<String>> {
    let mut args = vec![];
    match b.tool {
        Tool::Node => {
            fs::write(
                root.join(".dt-reporter.cjs"),
                include_bytes!("reporter.cjs"),
            )?;
            args.extend(
                [
                    "node",
                    "--test",
                    "--test-reporter=./.dt-reporter.cjs",
                    "--test-reporter-destination=.dt-report.jsonl",
                ]
                .map(String::from),
            );
            args.extend(b.selectors.clone());
        }
        Tool::Gradle => {
            if !b.use_image_tool && root.join("gradlew").is_file() {
                args.extend(["sh", "gradlew"].map(String::from))
            } else {
                args.push("gradle".into())
            }
            if !b.resolve_dependencies {
                args.push("--offline".into());
            }
            if b.gradle_build_cache {
                let script = ".dt-worker-cache.gradle";
                let path = root.join(script);
                ensure!(!path.try_exists()?, "reserved worker cache script name");
                fs::write(path, include_bytes!("worker-cache.gradle"))?;
                args.extend([
                    "--build-cache".into(),
                    "--init-script".into(),
                    script.into(),
                ]);
            } else {
                args.push("--no-build-cache".into());
            }
            args.extend(
                [
                    "--no-daemon",
                    "--max-workers=2",
                    "--console=plain",
                    "--no-watch-fs",
                ]
                .map(String::from),
            );
            args.push(if b.module == "." {
                "test".into()
            } else {
                format!(":{}:test", b.module.replace('/', ":"))
            });
            for s in &b.selectors {
                args.extend(["--tests".into(), s.replace('#', ".")])
            }
        }
        Tool::Maven => {
            if !b.use_image_tool && root.join("mvnw").is_file() {
                args.extend(["sh", "mvnw"].map(String::from))
            } else {
                args.push("mvn".into())
            }
            if !b.resolve_dependencies {
                args.push("-o".into());
            }
            args.extend(["-B", "-ntp", "test"].map(String::from));
            if !b.selectors.is_empty() {
                args.push(format!("-Dtest={}", b.selectors.join(",")))
            }
            if b.module != "." {
                args.extend(["-pl".into(), b.module.clone(), "-am".into()])
            }
        }
    }
    Ok(args)
}

async fn output(mut reader: impl AsyncRead + Unpin, task: Task) {
    let mut buf = [0; 4096];
    while let Ok(n) = reader.read(&mut buf).await {
        if n == 0 {
            break;
        }
        task.update(|s| {
            s.output.push_str(&String::from_utf8_lossy(&buf[..n]));
            if s.output.len() > 131072 {
                let mut start = s.output.len() - 98304;
                while !s.output.is_char_boundary(start) {
                    start += 1
                }
                s.output.drain(..start);
            }
        })
    }
}

async fn execute(
    b: &Build,
    root: &Path,
    home: &Path,
    task: &Task,
    host: bool,
    stop: &CancellationToken,
    mut database: Option<&mut crate::database::Session>,
) -> Result<()> {
    let prepare = b.database.as_ref().is_some_and(|c| c.prepare_only);
    let mut args = if prepare { vec![] } else { profile(b, root)? };
    let mut pg_id = None;
    let cache = home.join("cache").join(&b.scope);
    fs::create_dir_all(&cache)?;
    let mut image = tool_image(&b.tool);
    if b.gradle_build_cache {
        let platform = if host {
            format!(
                "trusted-local:{:?}:{:?}",
                env::var_os("JAVA_HOME"),
                env::var_os("PATH")
            )
        } else {
            // Run the exact local image used for the cache identity.
            image = docker(&["image", "inspect", "--format", "{{.Id}}", &image]).await?;
            ensure!(
                image.strip_prefix("sha256:").is_some_and(crate::id),
                "unknown image identity"
            );
            image.clone()
        };
        args.push(format!(
            "-Ddt.localCacheKey={}",
            gradle_cache_key(b, &platform)?
        ));
    }
    if b.tool == Tool::Maven {
        let repo = if host {
            cache.join("m2")
        } else {
            std::path::PathBuf::from("/cache/m2")
        };
        args.push(format!("-Dmaven.repo.local={}", repo.display()));
    }
    let mut cmd = if host {
        let mut c = Command::new(args.remove(0));
        c.current_dir(root)
            .env_clear()
            .env("PATH", env::var_os("PATH").unwrap_or_default())
            .env("HOME", &cache)
            .env("GRADLE_USER_HOME", cache.join("gradle"));
        // Windows needs its system directory for Node's platform initialization.
        #[cfg(windows)]
        {
            c.env("SystemRoot", env::var("SystemRoot")?)
                .env("TEMP", &cache)
                .env("TMP", &cache);
        }
        if let Some(java) = env::var_os("JAVA_HOME") {
            c.env("JAVA_HOME", java);
        }
        task.update(|s| s.root = root.to_string_lossy().to_string());
        c
    } else {
        let label = format!("dt.remote={}", b.run);
        let private = b.postgres || !b.routes.is_empty();
        let net = if let Some(pin) = &task.pin {
            pin.network().await?
        } else if let Some(grant) = b.routes.first().filter(|r| r.network) {
            #[cfg(target_os = "linux")]
            {
                network(root, &label, grant.capability.clone(), task, stop).await?
            }
            #[cfg(not(target_os = "linux"))]
            {
                let _ = grant;
                bail!("a laptop network requires a Linux worker")
            }
        } else if private {
            let net = format!("dt-{}", b.run);
            pg_id = dependencies(b, root, &net, &label, task, stop).await?;
            net
        } else {
            "none".into()
        };
        let network_db = b.postgres && b.routes.first().is_some_and(|r| r.network);
        if network_db {
            let socket = root.parent().unwrap().join("pg-socket");
            pg_id = Some(start_postgres(&net, &label, task, Some(&socket)).await?);
        }
        if let Some(session) = database.as_deref_mut() {
            let pg = pg_id
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("missing PostgreSQL container"))?;
            task.update(|s| s.message = "preparing PostgreSQL database".into());
            tokio::select! {
                _=task.stop.cancelled()=>bail!("cancelled"),
                result=session.restore(pg,b,root)=>result?,
            }
            if prepare {
                checkpoint(session, pg, b, task).await?;
                task.update(|s| {
                    s.code = Some(0);
                    s.message = "database prepared without running tests".into()
                });
                return Ok(());
            }
        }
        let [memory, cpu] = BUILD.docker_limits();
        let mut c = Command::new("docker");
        c.arg("run");
        let net = if let Some(engine) = &task.engine {
            match crate::testcontainers::attach(&mut c, b, root, &net, task, engine).await {
                Ok(shared) => shared,
                Err(e) if task.stop.is_cancelled() => return Err(e),
                Err(e) => {
                    // Unsupported nested user namespaces must not break ordinary builds.
                    // Failed sidecars still belong to this run's cleanup and reservation.
                    eprintln!("private Testcontainers engine unavailable: {e:#}");
                    task.update(|s| s.output.push_str("Private Docker unavailable. Check rootless Docker support on the PC. Continuing without Testcontainers.\n"));
                    net
                }
            }
        } else {
            net
        };
        c.args([
            "--pull=never",
            "--label",
            &label,
            "--network",
            &net,
            &memory,
            &cpu,
            "--pids-limit=512",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--user",
            &uid(),
            "-v",
            &format!("{}:/src", root.display()),
            "-v",
            &format!("{}:/cache", cache.display()),
            "-w",
            "/src",
            "-e",
            "HOME=/cache",
            "-e",
            if b.repository.is_some() {
                "GRADLE_USER_HOME=/run/dt-gradle"
            } else {
                "GRADLE_USER_HOME=/cache/gradle"
            },
            "-e",
            "CI=true",
        ]);
        if b.lease.as_ref().is_some_and(|l| l.binding == "redis") {
            c.args([
                "-e",
                "REDIS_URL=redis://redis:6379",
                "-e",
                "SPRING_DATA_REDIS_HOST=redis",
                "-e",
                "SPRING_DATA_REDIS_PORT=6379",
            ]);
        }
        if b.postgres || b.lease.as_ref().is_some_and(|l| l.binding == "postgres") {
            let host = if network_db { "127.0.0.1" } else { "postgres" };
            c.args([
                "-e",
                &format!("SPRING_DATASOURCE_URL=jdbc:postgresql://{host}:5432/dt"),
                "-e",
                "SPRING_DATASOURCE_USERNAME=dt",
                "-e",
                "SPRING_DATASOURCE_PASSWORD=dt",
                "-e",
                &format!("DATABASE_URL=postgres://dt:dt@{host}:5432/dt"),
            ]);
        }
        for (key, value) in &b.bindings {
            c.args(["-e", &format!("{key}={value}")]);
        }
        if let Ok(seed) = env::var("DT_GRADLE_SEED") {
            c.args([
                "-v",
                &format!("{}:/seed:ro", fs::canonicalize(seed)?.display()),
                "-e",
                "GRADLE_RO_DEP_CACHE=/seed",
            ]);
        }
        if b.repository.is_some() {
            c.args([
                "-i",
                "--tmpfs",
                "/run/dt-gradle:rw,nosuid,nodev,size=128m,mode=1777",
                "--entrypoint",
                "/bin/sh",
            ]);
            c.arg(image)
                .args(["-c", crate::repository::BOOT, "dt-gradle"]);
        } else {
            c.arg(image);
        }
        task.update(|s| s.root = "/src".into());
        c
    };
    ensure!(!task.stop.is_cancelled(), "cancelled");
    task.update(|s| s.message = "executing tests".into());
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .args(args)
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(if b.repository.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .spawn()?;
    if let Some(r) = &b.repository {
        use tokio::io::AsyncWriteExt;
        let mut stdin = child.stdin.take().unwrap();
        let data = r.input();
        tokio::select! {
            _=task.stop.cancelled()=>bail!("cancelled"),
            sent=stdin.write_all(&data)=>sent?,
        }
    }
    let a = tokio::spawn(output(child.stdout.take().unwrap(), task.clone()));
    let d = tokio::spawn(output(child.stderr.take().unwrap(), task.clone()));
    let code = tokio::select! {
     r=child.wait()=>r?.code().unwrap_or(-1),
     _=task.stop.cancelled()=>{
      #[cfg(unix)] if let Some(pid)=child.id(){
       // SAFETY: child is unreaped and owns the process group created above.
       unsafe{libc::kill(-(pid as i32),libc::SIGKILL);}
      }
      let _=child.kill().await;
      bail!("build cancelled");
     }
    };
    timeout(Duration::from_secs(5), async {
        let _ = tokio::join!(a, d);
    })
    .await?;
    if b.gradle_build_cache {
        let hits = gradle_hits(&task.status().output)?;
        task.update(|s| s.gradle_compile_hits = Some(hits));
    }
    let reports = artifacts::reports(root, b.tool == Tool::Node)?;
    if code == 0
        && let Some(session) = database
        && session.receipt.mode == crate::database::Mode::Persistent
    {
        checkpoint(session, pg_id.as_ref().unwrap(), b, task).await?;
    }
    task.update(|s| {
        s.code = Some(code);
        s.reports = reports;
        s.message = "reports collected".into()
    });
    Ok(())
}
async fn checkpoint(
    session: &mut crate::database::Session,
    pg: &str,
    b: &Build,
    task: &Task,
) -> Result<()> {
    task.update(|s| s.message = "saving PostgreSQL checkpoint".into());
    tokio::select! {
        _=task.stop.cancelled()=>bail!("cancelled"),
        result=session.capture(pg,&b.run)=>result,
    }
}
pub async fn run(
    b: &Build,
    root: &Path,
    home: &Path,
    task: &Task,
    host: bool,
    database: Option<&mut crate::database::Session>,
) -> Result<()> {
    let stop = CancellationToken::new();
    let result = execute(b, root, home, task, host, &stop, database).await;
    stop.cancel();
    if !host && let Err(e) = cleanup(&b.run).await {
        task.update(|s| s.cleanup_pending = true);
        bail!("cleanup pending: {e}")
    }
    result
}

#[cfg(test)]
mod tests {
    #[test]
    fn cached_test_is_never_a_fresh_verdict() {
        let read = super::gradle_hits;
        assert_eq!(
            read("> Task :m:compileTestJava FROM-CACHE\n> Task :m:test").unwrap(),
            1
        );
        assert!(read("> Task :test FROM-CACHE").is_err());
        assert!(read("> Task :a:test UP-TO-DATE").is_err());
    }
}
