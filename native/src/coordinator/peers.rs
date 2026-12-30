//! One independent connection and durable dispatch journal per SSH destination.
use super::*;
use crate::broker::provider::Provider;
use std::sync::RwLock;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

type Link = Arc<RwLock<Option<Connection>>>;
struct Connection {
    base: String,
    key: String,
    provider: Provider,
}

#[derive(Clone)]
pub(super) struct Peer {
    pub receipts: PathBuf,
    link: Link,
    links: Arc<BTreeMap<String, Link>>,
}
impl Peer {
    pub(super) fn endpoint(&self) -> (String, String) {
        // An invalid URL produces a request error without ever dialing a fallback.
        self.link
            .read()
            .unwrap()
            .as_ref()
            .map(|l| (l.base.clone(), l.key.clone()))
            .unwrap_or_default()
    }
    fn provider(&self, name: &str) -> Result<Provider> {
        self.links
            .get(name)
            .context("unknown network provider")?
            .read()
            .unwrap()
            .as_ref()
            .map(|l| l.provider.clone())
            .with_context(|| format!("network provider {name} is disconnected"))
    }
    pub(super) fn routes(&self, worker: &str, target: &str) -> Result<Vec<(String, Route)>> {
        let via = target
            .strip_prefix(worker)
            .and_then(|n| n.strip_prefix("--via--"))
            .context("invalid placement")?;
        ensure!(
            self.link.read().unwrap().is_some(),
            "worker {worker} is disconnected"
        );
        if via == "offline" {
            return Ok(vec![]);
        }
        let mut route = Route::personal(worker);
        if via != "local" {
            route.provider = Some(self.provider(if via == "direct" { worker } else { via })?);
        }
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
        let reservation = TcpListener::bind("127.0.0.1:0").await?;
        let local = reservation.local_addr()?;
        let provider = TcpListener::bind("127.0.0.1:0").await?.local_addr()?;
        drop(reservation);
        let mut child = command
            .args([
                "-L",
                &format!("{local}:127.0.0.1:4101"),
                "-L",
                &format!("{provider}:127.0.0.1:4102"),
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
        *self.link.write().unwrap() = Some(Connection {
            base: format!("http://{local}"),
            provider: Provider::new(provider, &key),
            key,
        });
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
    let contents = fs::read_to_string(home.join("config.json"))?;
    let config: Arc<Value> = Arc::new(serde_json::from_str(
        contents.trim_start_matches('\u{feff}'),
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
    let links: Arc<BTreeMap<String, Link>> = Arc::new(
        workers
            .keys()
            .map(|n| (n.clone(), Link::default()))
            .collect(),
    );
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
            link: links[name].clone(),
            links: links.clone(),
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
            connection: Some((home.join("config.json"), digest(&contents))),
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

// Hand a single preconnected stream to the laptop client without sharing the worker key.
#[derive(Deserialize)]
pub(super) struct Dial {
    host: String,
    port: u16,
}
pub(super) async fn dial(State(c): State<Coordinator>, Json(q): Json<Dial>) -> Api<Value> {
    Ok(Json(open_stream(c, q).await?))
}
async fn open_stream(c: Coordinator, q: Dial) -> Result<Value> {
    use subtle::ConstantTimeEq;
    ensure!(c.unchanged(), "restart dt after configuration changes");
    let provider = c
        .peer
        .context("personal worker required")?
        .provider(&c.worker)?;
    let mut remote = tokio::time::timeout(Duration::from_secs(12), provider.dial(&q.host, q.port))
        .await
        .context("connection timed out")??;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let key = nonce();
    let result = json!({"port":port,"key":key});
    tokio::spawn(async move {
        let handshake = async {
            let (mut client, _) = listener.accept().await?;
            let mut buf = [0; 64];
            client.read_exact(&mut buf).await?;
            ensure!(bool::from(key.as_bytes().ct_eq(&buf)), "invalid socket key");
            client.write_u8(1).await?;
            Ok::<_, anyhow::Error>(client)
        };
        if let Ok(Ok(mut client)) = tokio::time::timeout(Duration::from_secs(5), handshake).await {
            drop(listener);
            let _ = tokio::io::copy_bidirectional(&mut client, &mut remote).await;
        }
    });
    Ok(result)
}
