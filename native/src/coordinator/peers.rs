//! One independent connection and durable dispatch journal per SSH destination.
use super::*;
use std::sync::RwLock;
use tokio::io::{AsyncBufReadExt, BufReader};

#[derive(Clone)]
pub(super) struct Peer {
    pub receipts: PathBuf,
    link: Arc<RwLock<Option<(String, String)>>>,
}
impl Peer {
    pub(super) fn endpoint(&self) -> (String, String) {
        // An invalid URL produces a request error without ever dialing a fallback.
        self.link.read().unwrap().clone().unwrap_or_default()
    }
    pub(super) fn routes(&self, worker: &str, target: &str) -> Result<Vec<(String, Route)>> {
        let via = target
            .strip_prefix(worker)
            .and_then(|n| n.strip_prefix("--via--"))
            .context("invalid placement")?;
        if via == "offline" {
            return Ok(vec![]);
        }
        ensure!(via == "local", "unsupported network provider");
        let route = Route {
            network: true,
            executor_routing: true,
            host: String::new(),
            port: 0,
            allowed_addresses: vec![],
            ttl_seconds: 3600,
            vpn_interface: String::new(),
            vpn_source: None,
            worker: worker.into(),
            dependency: "network".into(),
            environment: "personal".into(),
        };
        Ok(vec![(via.to_owned(), route)])
    }
    async fn connect(&self, ssh_dest: &str, mcp: u16, broker: u16) -> Result<()> {
        let (user, host) = match ssh_dest.split_once('@') {
            Some((u, h)) => (Some(u), h),
            None => (None, ssh_dest),
        };
        let mut command = ssh(host)?;
        if let Some(user) = user {
            validate_alias(user)?;
            command.args(["-l", user]);
        }
        let local = TcpListener::bind("127.0.0.1:0").await?.local_addr()?;
        let mut child = command
            .args([
                "-L",
                &format!("{local}:127.0.0.1:4101"),
                "-R",
                &format!("127.0.0.1:14000:127.0.0.1:{mcp}"),
                "-R",
                &format!("127.0.0.1:14200:127.0.0.1:{broker}"),
                host,
                "cat .local/share/dev-tool/worker.key && exec sleep infinity",
            ])
            .stdout(Stdio::piped())
            .spawn()?;
        let mut input = BufReader::new(child.stdout.take().unwrap()).lines();
        let key = tokio::time::timeout(Duration::from_secs(20), input.next_line())
            .await??
            .context("worker not installed")?;
        ensure!(id(&key), "invalid worker handshake");
        *self.link.write().unwrap() = Some((format!("http://{local}"), key));
        let result = child.wait().await;
        *self.link.write().unwrap() = None;
        bail!("SSH exited: {}", result?)
    }
}

pub(crate) async fn attach(
    home: &std::path::Path,
    port: u16,
    node: &mut Command,
) -> Result<Vec<fs::File>> {
    let config: Arc<Value> = Arc::new(serde_json::from_str(
        fs::read_to_string(home.join("config.json"))?.trim_start_matches('\u{feff}'),
    )?);
    let mut locks = vec![];
    let Some(workers) = config["execution"]["workers"]
        .as_object()
        .filter(|w| !w.is_empty())
    else {
        return Ok(locks);
    };
    let internal = TcpListener::bind("127.0.0.1:0").await?;
    let token = nonce();
    let mut app = Router::new();
    let (enable, ready) = tokio::sync::watch::channel(false);
    let cache = env::var_os("DT_CACHE_DIR")
        .filter(|p| !p.is_empty())
        .map_or_else(|| home.join("cache"), PathBuf::from);
    for (name, w) in workers {
        ensure!(
            !name.is_empty()
                && name.len() <= 24
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
            "invalid worker name"
        );
        let dest = w["ssh"]
            .as_str()
            .context("expected execution.workers.<name>.ssh")?
            .to_owned();
        let receipts = cache.join("personal-runs").join(name).join(digest(&dest));
        Dispatches::private_dir(&receipts)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(receipts.join("lock"))?;
        fs2::FileExt::try_lock_exclusive(&lock)
            .context("another laptop process owns this worker")?;
        locks.push(lock);
        let peer = Peer {
            receipts: receipts.clone(),
            link: Default::default(),
        };
        let broker = TcpListener::bind("127.0.0.1:0").await?;
        let broker_port = broker.local_addr()?.port();
        let c = Coordinator {
            peer: Some(peer.clone()),
            home: home.into(),
            worker: name.clone(),
            key: String::new(),
            base: String::new(),
            backend: String::new(),
            internal: token.clone(),
            config: config.clone(),
            connection: Some((
                home.join("config.json"),
                digest(fs::read(home.join("config.json"))?),
            )),
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            env_stamp: None,
            broker: Broker::default(),
            capacity: Scheduler::new(Resources::slots(2)),
            local: false,
            transfers: Default::default(),
            journal: Dispatches::open(&receipts)?,
        };
        app = app.nest(&format!("/peer/{name}"), internal_api(&c));
        let mut ready = ready.clone();
        tokio::spawn(async move {
            if ready.wait_for(|v| *v).await.is_err() {
                return;
            }
            let connection = async {
                loop {
                    if let Err(e) = peer.connect(&dest, port, broker_port).await {
                        eprintln!("Worker {} unavailable: {e}", c.worker);
                    }
                    c.broker.revoke(None, "tunnel_lost");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            };
            let recover = async {
                loop {
                    if !c.unchanged() {
                        c.broker.revoke(None, "config_changed");
                    }
                    if let Err(e) = c.reconcile().await {
                        eprintln!("Worker {} recovery: {e}", c.worker);
                    }
                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
            };
            tokio::select! {_=connection=>(),_=recover=>(),_=c.broker.clone().serve(broker)=>()}
        });
    }
    node.env(
        "DT_NATIVE_URL",
        format!("http://{}", internal.local_addr()?),
    )
    .env("DT_NATIVE_TOKEN", &token)
    .env("DT_NATIVE_ADMISSION", "1");
    // Open reverse tunnels only after Node has validated the profile and bound the MCP port.
    let app = app.route(
        "/ready",
        post(move |headers: HeaderMap| async move {
            if !auth(&headers, &token) {
                return StatusCode::UNAUTHORIZED;
            }
            enable.send_replace(true);
            StatusCode::NO_CONTENT
        }),
    );
    tokio::spawn(async move {
        let _ = axum::serve(internal, app).await;
    });
    Ok(locks)
}
