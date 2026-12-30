//! The same two network operations as a build gateway, executed on a selected SSH peer.
use super::{
    Arc, AsyncReadExt, AsyncWriteExt, Duration, Result, Route, TcpListener, TcpStream, ensure,
    timeout,
};
use std::net::{Ipv4Addr, SocketAddr};
use subtle::ConstantTimeEq;

impl Route {
    pub(crate) fn personal(worker: &str) -> Self {
        Self {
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
            provider: None,
        }
    }
}
#[derive(Clone)]
pub(crate) struct Provider {
    addr: SocketAddr,
    key: String,
}
fn credential(key: &str) -> String {
    crate::digest(format!("dt.network/v1/{key}"))
}
impl Provider {
    pub(crate) fn new(addr: SocketAddr, key: &str) -> Self {
        Self {
            addr,
            key: credential(key),
        }
    }
    pub(super) async fn open(&self) -> Result<TcpStream> {
        let mut stream = timeout(Duration::from_secs(5), TcpStream::connect(self.addr)).await??;
        stream.write_all(self.key.as_bytes()).await?;
        Ok(stream)
    }
    pub(crate) async fn dial(&self, host: &str, port: u16) -> Result<TcpStream> {
        let ip = if let Ok(ip) = host.parse::<Ipv4Addr>() {
            ip
        } else {
            ensure!(host.len() <= 253, "invalid DNS name");
            let mut dns = self.open().await?;
            dns.write_all(&[1, host.len() as u8]).await?;
            dns.write_all(host.as_bytes()).await?;
            ensure!(dns.read_u8().await? == 1, "provider DNS failed");
            Ipv4Addr::from(dns.read_u32().await?)
        };
        let mut socket = self.open().await?;
        socket.write_u8(2).await?;
        socket.write_all(&ip.octets()).await?;
        socket.write_u16(port).await?;
        ensure!(socket.read_u8().await? == 1, "provider connection failed");
        Ok(socket)
    }
}
async fn handle(mut stream: TcpStream, key: &str) -> Result<()> {
    let dest = timeout(Duration::from_secs(8), async {
        let mut received = [0u8; 64];
        stream.read_exact(&mut received).await?;
        ensure!(
            bool::from(key.as_bytes().ct_eq(&received)),
            "invalid provider credential"
        );
        Route::personal("self")
            .request(&mut stream, || Ok(()))
            .await
    })
    .await??;
    if let Some(addr) = dest {
        let mut remote = timeout(Duration::from_secs(5), TcpStream::connect(addr)).await??;
        stream.write_u8(1).await?;
        tokio::io::copy_bidirectional(&mut stream, &mut remote).await?;
    }
    Ok(())
}
pub async fn serve(listener: TcpListener, key: String) -> Result<()> {
    let key = credential(&key);
    let slots = Arc::new(tokio::sync::Semaphore::new(128));
    loop {
        let (stream, _) = listener.accept().await?;
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let key = key.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let _ = handle(stream, &key).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn private_provider_rejects_bad_credentials_and_loopback() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let key = crate::nonce();
        let provider = Provider::new(addr, &key);
        let task = tokio::spawn(serve(listener, key));
        let bad = Provider::new(addr, "bad");
        assert!(bad.dial("192.0.2.1", 443).await.is_err());
        assert!(provider.dial("127.0.0.1", 443).await.is_err());
        assert!(provider.dial("bad host", 443).await.is_err());
        task.abort();
    }
}
