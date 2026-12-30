//! A grant binds one run to the configured endpoint or network policy.
//! Pinned VPN and executor routing use the same per-connection checks.
pub(crate) mod audit;
mod interface;
mod network;
pub mod provider;
use crate::{Grant, nonce};
use anyhow::{Result, bail, ensure};
use audit::Audit;
use interface::Source;
use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream, lookup_host},
    time::{Instant, timeout},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Route {
    #[serde(skip)]
    pub(crate) provider: Option<provider::Provider>,
    #[serde(default)]
    pub network: bool,
    #[serde(default)]
    pub executor_routing: bool,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    pub allowed_addresses: Vec<String>,
    pub ttl_seconds: u64,
    #[serde(default)]
    pub vpn_interface: String,
    pub vpn_source: Option<std::net::Ipv4Addr>,
    pub worker: String,
    pub dependency: String,
    pub environment: String,
}
pub fn hostname(name: &str) -> bool {
    name.len() <= 253
        && name.contains('.')
        && name.parse::<IpAddr>().is_err()
        && name.split('.').all(|s| {
            !s.is_empty()
                && s.len() <= 63
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}
impl Route {
    pub async fn preflight(&self) -> Result<()> {
        socket(&self.source()?)?;
        timeout(Duration::from_secs(3), self.address()).await??;
        Ok(())
    }
    fn source(&self) -> Result<Option<Source>> {
        if self.executor_routing {
            ensure!(self.network, "executor routing requires a network grant");
            self.validate_network()?;
            return Ok(None);
        }
        Source::find(&self.vpn_interface, self.vpn_source).map(Some)
    }
    async fn address(&self) -> Result<Option<SocketAddr>> {
        if self.network {
            self.validate_network()?;
            return Ok(None);
        }
        ensure!(
            hostname(&self.host) && self.port > 0 && (1..=3600).contains(&self.ttl_seconds),
            "invalid route"
        );
        let addresses = lookup_host((&*self.host, self.port)).await?;
        self.validate_addresses(addresses).map(Some)
    }
    fn validate_addresses(
        &self,
        mut addresses: impl Iterator<Item = SocketAddr>,
    ) -> Result<SocketAddr> {
        let Some(addr) = addresses.next() else {
            bail!("route unavailable")
        };
        for a in std::iter::once(addr).chain(addresses) {
            let IpAddr::V4(ip) = a.ip() else {
                bail!("only pinned IPv4 routes supported")
            };
            ensure!(
                !ip.is_loopback()
                    && !ip.is_link_local()
                    && !ip.is_unspecified()
                    && !ip.is_multicast()
                    && !ip.is_broadcast()
                    && ip.octets()[0] != 0
                    && self.allowed_addresses.contains(&format!("{ip}/32")),
                "address outside route"
            );
        }
        Ok(addr)
    }
}
// Only an explicit executor-routing grant can select the OS routing table.
// Never retry a failed interface binding on the default route.
fn socket(source: &Option<Source>) -> Result<tokio::net::TcpSocket> {
    match source {
        Some(pin) => pin.socket(),
        None => Ok(tokio::net::TcpSocket::new_v4()?),
    }
}
struct Entry {
    audit: Audit,
    run: String,
    source: Option<Source>,
    dest: Option<SocketAddr>,
    route: Route,
    deadline: Instant,
    stop: CancellationToken,
    slots: tokio::sync::Semaphore,
}
impl Entry {
    fn close(&self, reason: &'static str) {
        self.audit.close(reason);
        self.stop.cancel();
    }

    fn check_source(&self) -> Result<()> {
        if self.route.source().as_ref().ok() != Some(&self.source) {
            self.close("interface_changed");
            bail!("VPN interface changed")
        }
        Ok(())
    }

    async fn check_dns(&self) -> Result<()> {
        // Check every answer on each new connection and periodically during
        // long streams. Never migrate a grant to a different destination.
        let current = timeout(Duration::from_secs(3), self.route.address()).await;
        if !matches!(current,Ok(Ok(dest)) if dest==self.dest) {
            self.close("dns_changed");
            bail!("DNS changed or unavailable")
        }
        Ok(())
    }

    async fn open(&self, mut client: TcpStream) -> Result<()> {
        self.check_source()
            .inspect_err(|_| self.audit.deny("interface_changed"))?;
        if let Some(provider) = &self.route.provider {
            let mut peer = provider.open().await?;
            self.audit.connections.fetch_add(1, Relaxed);
            return relay(&mut client, &mut peer, &self.audit, true).await;
        }
        let dest = if let Some(dest) = self.dest {
            self.check_dns()
                .await
                .inspect_err(|_| self.audit.deny("dns_changed"))?;
            dest
        } else {
            let answer = timeout(
                Duration::from_secs(5),
                self.route.request(&mut client, || self.check_source()),
            )
            .await
            .map_err(anyhow::Error::from)
            .and_then(|r| r)
            .inspect_err(|_| self.audit.deny("network_request_denied"))?;
            let Some(dest) = answer else { return Ok(()) };
            dest
        };
        // Recheck after DNS, before opening anything on the network.
        self.check_source()
            .inspect_err(|_| self.audit.deny("interface_changed"))?;
        let socket = socket(&self.source).inspect_err(|_| {
            self.audit.deny("interface_binding");
            self.close("interface_changed");
        })?;
        let mut peer = timeout(Duration::from_secs(5), socket.connect(dest))
            .await
            .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))
            .and_then(|r| r)
            .inspect_err(|_| self.audit.deny("connect_failed"))?;
        self.check_source()
            .inspect_err(|_| self.audit.deny("interface_changed"))?;
        ensure!(
            !self.stop.is_cancelled() && Instant::now() < self.deadline,
            "grant expired"
        );
        self.audit.connections.fetch_add(1, Relaxed);
        client.write_all(&[1]).await?;
        relay(&mut client, &mut peer, &self.audit, self.route.network).await
    }

    async fn monitor(&self) {
        let interface = async {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if self.check_source().is_err() {
                    break;
                }
            }
        };
        let dns = async {
            loop {
                tokio::time::sleep(Duration::from_secs(10)).await;
                if self.dest.is_some()
                    && self.slots.available_permits() < 8
                    && self.check_dns().await.is_err()
                {
                    break;
                }
            }
        };
        tokio::select! {
            _=self.stop.cancelled()=>(),
            _=tokio::time::sleep_until(self.deadline)=>self.close("expired"),
            _=interface=>(),
            _=dns=>(),
        }
    }
}

#[derive(Clone, Default)]
pub struct Broker(Arc<Mutex<HashMap<String, Arc<Entry>>>>);
impl Broker {
    pub(crate) async fn issue(&self, run: &str, r: Route, ttl: u64, audit: Audit) -> Result<Grant> {
        let source = r
            .source()
            .and_then(|s| {
                socket(&s)?;
                Ok(s)
            })
            .inspect_err(|_| {
                audit.deny("interface_unavailable");
                audit.close("denied");
            })?;
        let dest = async { timeout(Duration::from_secs(5), r.address()).await? }
            .await
            .inspect_err(|_| {
                audit.deny("dns_or_address");
                audit.close("denied");
            })?;
        let key = nonce();
        let grant = Grant {
            network: r.network,
            host: r.host.clone(),
            port: r.port,
            capability: key.clone(),
        };
        let entry = Arc::new(Entry {
            run: run.into(),
            source,
            audit,
            dest,
            deadline: Instant::now() + Duration::from_secs(ttl.min(r.ttl_seconds)),
            route: r,
            stop: CancellationToken::new(),
            slots: tokio::sync::Semaphore::new(if grant.network { 32 } else { 8 }),
        });
        self.0.lock().unwrap().insert(key.clone(), entry.clone());
        let broker = self.clone();
        tokio::spawn(async move {
            entry.monitor().await;
            broker.0.lock().unwrap().remove(&key);
        });
        Ok(grant)
    }
    pub(crate) fn revoke(&self, run: Option<&str>, reason: &'static str) {
        self.0.lock().unwrap().retain(|_, e| {
            if run.is_none_or(|id| id == e.run) {
                e.close(reason);
                false
            } else {
                true
            }
        })
    }
    pub async fn serve(self, listener: TcpListener) -> Result<()> {
        let slots = Arc::new(tokio::sync::Semaphore::new(128));
        loop {
            let (client, _) = listener.accept().await?;
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let broker = self.clone();
            tokio::spawn(async move {
                let _p = permit;
                let _ = broker.connect(client).await;
            });
        }
    }
    async fn connect(&self, mut client: TcpStream) -> Result<()> {
        let mut key = [0; 64];
        timeout(Duration::from_secs(3), client.read_exact(&mut key)).await??;
        let e = self
            .0
            .lock()
            .unwrap()
            .get(std::str::from_utf8(&key)?)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("invalid grant"))?;
        let _permit = e
            .slots
            .try_acquire()
            .inspect_err(|_| e.audit.deny("connection_limit"))?;
        tokio::select! {
            biased;
            _=e.stop.cancelled()=>(),
            _=tokio::time::sleep_until(e.deadline)=>e.close("expired"),
            result=e.open(client)=>result?
        }
        Ok(())
    }
}
const NORMAL_LIMIT: usize = 64 << 20;
const DOWNLOAD_LIMIT: usize = 512 << 20;
async fn relay(
    client: &mut TcpStream,
    peer: &mut TcpStream,
    audit: &Audit,
    network: bool,
) -> Result<()> {
    let (a, b) = client.split();
    let (c, d) = peer.split();
    // A wrapper distribution can be hundreds of MiB. A long download is
    // still active while the client is silent, so track idle time per socket.
    let activity = tokio::sync::Notify::new();
    let inbound = if network {
        DOWNLOAD_LIMIT
    } else {
        NORMAL_LIMIT
    };
    let transfer = async {
        tokio::try_join!(
            pump(a, d, &audit.sent, audit, NORMAL_LIMIT, &activity),
            pump(c, b, &audit.received, audit, inbound, &activity)
        )
    };
    let idle = async {
        while timeout(Duration::from_secs(60), activity.notified())
            .await
            .is_ok()
        {}
    };
    tokio::select! {
        result=transfer=>{result?;},
        _=idle=>bail!("idle connection"),
    }
    Ok(())
}

async fn pump(
    mut input: impl tokio::io::AsyncRead + Unpin,
    mut output: impl tokio::io::AsyncWrite + Unpin,
    traffic: &AtomicU64,
    audit: &Audit,
    limit: usize,
    activity: &tokio::sync::Notify,
) -> Result<()> {
    let mut buf = [0; 16384];
    let mut bytes = 0;
    let idle = Duration::from_secs(60);
    loop {
        let n = input.read(&mut buf).await?;
        if n == 0 {
            output.shutdown().await?;
            break;
        }
        bytes += n;
        if bytes > limit {
            audit.deny("stream_quota");
            bail!("stream quota")
        }
        let mut written = 0;
        while written < n {
            let count = timeout(idle, output.write(&buf[written..n])).await??;
            ensure!(count > 0, "stream closed");
            written += count;
            traffic.fetch_add(count as u64, Relaxed);
            activity.notify_one();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn bad_grant_does_not_connect() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut c = TcpStream::connect(l.local_addr().unwrap()).await.unwrap();
        let (s, _) = l.accept().await.unwrap();
        c.write_all(nonce().as_bytes()).await.unwrap();
        assert!(Broker::default().connect(s).await.is_err());
    }

    fn audit(home: &tempfile::TempDir) -> Audit {
        let db = crate::dispatch::Dispatches::open(home.path()).unwrap();
        let run = nonce();
        db.reserve(&run, &nonce(), "t", "lab", None).unwrap();
        Audit::begin(db, &run, "orders").unwrap()
    }
    fn fixture() -> Route {
        Route {
            provider: None,
            network: false,
            executor_routing: false,
            host: "orders.dev.example".into(),
            port: 443,
            allowed_addresses: vec!["192.0.2.18/32".into()],
            ttl_seconds: 60,
            vpn_interface: "does-not-exist".into(),
            vpn_source: None,
            worker: "lab".into(),
            dependency: "orders".into(),
            environment: "dev".into(),
        }
    }
    #[test]
    fn deny_partial_dns_match() {
        let valid = "192.0.2.18:443".parse().unwrap();
        let foreign = "192.0.2.21:443".parse().unwrap();
        assert!(
            fixture()
                .validate_addresses([valid, foreign].into_iter())
                .is_err()
        );
        assert_eq!(
            fixture().validate_addresses([valid].into_iter()).unwrap(),
            valid
        );
        let mut r = fixture();
        r.allowed_addresses = vec!["127.0.0.1/32".into()];
        assert!(
            r.validate_addresses(["127.0.0.1:443".parse().unwrap()].into_iter())
                .is_err()
        );
    }
    #[tokio::test]
    async fn no_interface_no_grant() {
        let home = tempfile::tempdir().unwrap();
        let broker = Broker::default();
        assert!(
            broker
                .issue("test", fixture(), 60, audit(&home))
                .await
                .is_err()
        );
        assert!(broker.0.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn scoped_revocation() {
        let home = tempfile::tempdir().unwrap();
        let broker = Broker::default();
        let stop = CancellationToken::new();
        broker.0.lock().unwrap().insert(
            nonce(),
            Arc::new(Entry {
                run: "first".into(),
                audit: audit(&home),
                source: Some(Source::loopback()),
                dest: Some("127.0.0.1:1234".parse().unwrap()),
                route: fixture(),
                deadline: Instant::now() + Duration::from_secs(60),
                stop: stop.clone(),
                slots: tokio::sync::Semaphore::new(1),
            }),
        );
        broker.revoke(Some("second"), "test");
        assert!(!stop.is_cancelled());
        broker.revoke(Some("first"), "test");
        assert!(stop.is_cancelled());
    }
    #[tokio::test]
    async fn large_artifact_download_keeps_upload_limit() {
        let home = tempfile::tempdir().unwrap();
        let log = audit(&home);
        let activity = tokio::sync::Notify::new();
        let size = (NORMAL_LIMIT + 1024) as u64;
        let body = || tokio::io::repeat(0).take(size);
        pump(
            body(),
            tokio::io::sink(),
            &log.received,
            &log,
            DOWNLOAD_LIMIT,
            &activity,
        )
        .await
        .unwrap();
        assert_eq!(log.received.load(Relaxed), size);
        assert!(
            pump(
                body(),
                tokio::io::sink(),
                &log.sent,
                &log,
                NORMAL_LIMIT,
                &activity
            )
            .await
            .is_err()
        );
        assert_eq!(log.sent.load(Relaxed), NORMAL_LIMIT as u64);
    }
    #[tokio::test]
    async fn byte_stream_preserves_half_close() {
        let home = tempfile::tempdir().unwrap();
        let edge = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut request = TcpStream::connect(edge.local_addr().unwrap())
            .await
            .unwrap();
        let (client, _) = edge.accept().await.unwrap();
        let dest = target.local_addr().unwrap();
        let running = tokio::spawn(async move {
            let mut client = client;
            let mut peer = Source::loopback().socket()?.connect(dest).await?;
            client.write_all(&[1]).await?;
            let audit = audit(&home);
            relay(&mut client, &mut peer, &audit, false).await?;
            assert_eq!(audit.sent.load(Relaxed), 7);
            assert_eq!(audit.received.load(Relaxed), 6);
            Ok::<_, anyhow::Error>(())
        });
        let (mut service, _) = timeout(Duration::from_secs(5), target.accept())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(request.read_u8().await.unwrap(), 1);
        request.write_all(b"request").await.unwrap();
        request.shutdown().await.unwrap();
        let mut b = Vec::new();
        service.read_to_end(&mut b).await.unwrap();
        assert_eq!(b, b"request");
        service.write_all(b"result").await.unwrap();
        service.shutdown().await.unwrap();
        b.clear();
        request.read_to_end(&mut b).await.unwrap();
        assert_eq!(b, b"result");
        running.await.unwrap().unwrap();
    }
}
