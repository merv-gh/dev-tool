//! No CONNECT destination comes from the wire. A 32-byte random capability
//! selects exactly one operator route, one run and one pinned VPN interface.
use crate::{Grant, nonce};
use anyhow::{Result, bail, ensure};
use serde::Deserialize;
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpSocket, TcpStream, lookup_host},
    time::{Instant, timeout},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Route {
    pub host: String,
    pub port: u16,
    pub allowed_addresses: Vec<String>,
    pub ttl_seconds: u64,
    pub vpn_interface: String,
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
        self.source()?;
        timeout(Duration::from_secs(3), self.address()).await??;
        Ok(())
    }
    fn source(&self) -> Result<IpAddr> {
        ensure!(!self.vpn_interface.is_empty(), "VPN interface required");
        let list = if_addrs::get_if_addrs()?;
        list.into_iter()
            .find(|i| i.name == self.vpn_interface && !i.is_loopback() && i.ip().is_ipv4())
            .map(|i| i.ip())
            .ok_or_else(|| anyhow::anyhow!("configured VPN interface unavailable"))
    }
    async fn address(&self) -> Result<SocketAddr> {
        ensure!(
            hostname(&self.host) && self.port > 0 && (1..=3600).contains(&self.ttl_seconds),
            "invalid route"
        );
        let addresses = lookup_host((&*self.host, self.port)).await?;
        self.validate_addresses(addresses)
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
                    && self.allowed_addresses.contains(&format!("{ip}/32")),
                "address outside route"
            );
        }
        Ok(addr)
    }
}
struct Entry {
    run: String,
    source: IpAddr,
    dest: SocketAddr,
    route: Route,
    deadline: Instant,
    stop: CancellationToken,
    slots: tokio::sync::Semaphore,
}
#[derive(Clone, Default)]
pub struct Broker(Arc<Mutex<HashMap<String, Arc<Entry>>>>);
impl Broker {
    pub async fn issue(&self, run: &str, r: Route, ttl: u64) -> Result<Grant> {
        let source = r.source()?;
        let dest = timeout(Duration::from_secs(5), r.address()).await??;
        let key = nonce();
        let grant = Grant {
            host: r.host.clone(),
            port: r.port,
            capability: key.clone(),
        };
        let entry = Arc::new(Entry {
            run: run.into(),
            source,
            dest,
            deadline: Instant::now() + Duration::from_secs(ttl.min(r.ttl_seconds)),
            route: r,
            stop: CancellationToken::new(),
            slots: tokio::sync::Semaphore::new(8),
        });
        self.0.lock().unwrap().insert(key.clone(), entry.clone());
        let broker = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                 _=entry.stop.cancelled()=>break,
                 _=tokio::time::sleep_until(entry.deadline)=>break,
                 _=tokio::time::sleep(Duration::from_secs(1))=>if entry.route.source().ok()!=Some(source){break}
                }
            }
            entry.stop.cancel();
            broker.0.lock().unwrap().remove(&key);
        });
        Ok(grant)
    }
    pub fn revoke(&self, run: Option<&str>) {
        self.0.lock().unwrap().retain(|_, e| {
            if run.is_none_or(|id| id == e.run) {
                e.stop.cancel();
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
        let _permit = e.slots.try_acquire()?;
        ensure!(
            Instant::now() < e.deadline && e.route.source()? == e.source,
            "grant unavailable"
        );
        tokio::select! {
         biased;
         _=e.stop.cancelled()=>(),
         _=tokio::time::sleep_until(e.deadline)=>(),
         r=async {
          ensure!(e.route.address().await?==e.dest,"DNS changed");
          relay(client,e.source,e.dest).await
         }=>r?
        }
        Ok(())
    }
}
async fn relay(mut client: TcpStream, source: IpAddr, dest: SocketAddr) -> Result<()> {
    let socket = TcpSocket::new_v4()?;
    socket.bind(SocketAddr::new(source, 0))?;
    let mut peer = timeout(Duration::from_secs(5), socket.connect(dest)).await??;
    client.write_all(&[1]).await?;
    let (a, b) = client.split();
    let (c, d) = peer.split();
    tokio::try_join!(pump(a, d), pump(c, b))?;
    Ok(())
}

async fn pump(
    mut input: impl tokio::io::AsyncRead + Unpin,
    mut output: impl tokio::io::AsyncWrite + Unpin,
) -> Result<()> {
    let mut buf = [0; 16384];
    let mut bytes = 0;
    let idle = Duration::from_secs(60);
    loop {
        let n = timeout(idle, input.read(&mut buf)).await??;
        if n == 0 {
            output.shutdown().await?;
            break;
        }
        bytes += n;
        ensure!(bytes <= 64 << 20, "stream quota");
        timeout(idle, output.write_all(&buf[..n])).await??;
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

    fn fixture() -> Route {
        Route {
            host: "orders.dev.example".into(),
            port: 443,
            allowed_addresses: vec!["192.0.2.18/32".into()],
            ttl_seconds: 60,
            vpn_interface: "does-not-exist".into(),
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
        let broker = Broker::default();
        assert!(broker.issue("test", fixture(), 60).await.is_err());
        assert!(broker.0.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn scoped_revocation() {
        let broker = Broker::default();
        let stop = CancellationToken::new();
        broker.0.lock().unwrap().insert(
            nonce(),
            Arc::new(Entry {
                run: "first".into(),
                source: "127.0.0.1".parse().unwrap(),
                dest: "127.0.0.1:1234".parse().unwrap(),
                route: fixture(),
                deadline: Instant::now() + Duration::from_secs(60),
                stop: stop.clone(),
                slots: tokio::sync::Semaphore::new(1),
            }),
        );
        broker.revoke(Some("second"));
        assert!(!stop.is_cancelled());
        broker.revoke(Some("first"));
        assert!(stop.is_cancelled());
    }
    #[tokio::test]
    async fn byte_stream_preserves_half_close() {
        let edge = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut request = TcpStream::connect(edge.local_addr().unwrap())
            .await
            .unwrap();
        let (client, _) = edge.accept().await.unwrap();
        let running = tokio::spawn(relay(
            client,
            "127.0.0.1".parse().unwrap(),
            target.local_addr().unwrap(),
        ));
        let (mut service, _) = target.accept().await.unwrap();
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
