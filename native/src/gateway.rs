//! Runs inside a networkless Linux helper. No SSH key, worker token, route
//! capability, workspace mount or Docker access is present in this process.
use anyhow::{Result, bail, ensure};
use std::{
    net::{Ipv4Addr, SocketAddrV4},
    os::fd::AsRawFd,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream, UdpSocket, UnixStream},
    sync::Semaphore,
    time::timeout,
};

const SOCKET: &str = "/relay/route.sock";
const WAIT: Duration = Duration::from_secs(8);

// Linux conntrack retains the pre-redirect IPv4 destination for each TCP socket.
const SO_ORIGINAL_DST: libc::c_int = 80;
fn original(client: &TcpStream) -> Result<SocketAddrV4> {
    let mut addr = std::mem::MaybeUninit::<libc::sockaddr_in>::uninit();
    let mut len = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
    // SAFETY: the live fd and buffer match the SO_ORIGINAL_DST ABI. Read
    // the buffer only after checking both the return code and the length.
    let addr = unsafe {
        if libc::getsockopt(
            client.as_raw_fd(),
            libc::SOL_IP,
            SO_ORIGINAL_DST,
            addr.as_mut_ptr().cast(),
            &mut len,
        ) != 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        ensure!(
            len as usize == std::mem::size_of::<libc::sockaddr_in>(),
            "bad destination"
        );
        addr.assume_init()
    };
    ensure!(addr.sin_family == libc::AF_INET as u16, "not IPv4");
    let ip = Ipv4Addr::from(addr.sin_addr.s_addr.to_ne_bytes());
    ensure!(!ip.is_loopback(), "direct gateway access");
    Ok(SocketAddrV4::new(ip, u16::from_be(addr.sin_port)))
}

async fn tcp(mut client: TcpStream) -> Result<()> {
    let addr = original(&client)?;
    let mut stream = timeout(WAIT, async {
        let mut s = UnixStream::connect(SOCKET).await?;
        s.write_u8(2).await?;
        s.write_all(&addr.ip().octets()).await?;
        s.write_u16(addr.port()).await?;
        ensure!(s.read_u8().await? == 1, "connection denied");
        Ok::<_, anyhow::Error>(s)
    })
    .await??;
    tokio::io::copy_bidirectional(&mut client, &mut stream).await?;
    Ok(())
}

// Handle one uncompressed IN question. Never forward a raw DNS packet,
// EDNS options or client-supplied resolver details to the laptop.
fn question(packet: &[u8]) -> Result<(String, u16, usize)> {
    ensure!(
        packet.len() >= 17 && packet[2] & 0xf8 == 0 && packet[4..10] == [0, 1, 0, 0, 0, 0],
        "bad DNS header"
    );
    let mut labels = Vec::new();
    let mut pos = 12;
    loop {
        let n = usize::from(
            *packet
                .get(pos)
                .ok_or_else(|| anyhow::anyhow!("short query"))?,
        );
        pos += 1;
        if n == 0 {
            break;
        }
        ensure!(
            n <= 63 && pos + n <= packet.len() && pos + n <= 266,
            "bad label length"
        );
        let label = &packet[pos..pos + n];
        ensure!(
            label
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || *b == b'-'),
            "bad label"
        );
        labels.push(std::str::from_utf8(label)?);
        pos += n;
    }
    ensure!(
        !labels.is_empty() && pos + 4 <= packet.len() && packet[pos + 2..pos + 4] == [0, 1],
        "bad question"
    );
    Ok((
        labels.join("."),
        u16::from_be_bytes([packet[pos], packet[pos + 1]]),
        pos + 4,
    ))
}

async fn resolve(name: &str) -> Result<[u8; 4]> {
    let mut s = UnixStream::connect(SOCKET).await?;
    s.write_u8(1).await?;
    s.write_u8(name.len().try_into()?).await?;
    s.write_all(name.as_bytes()).await?;
    ensure!(s.read_u8().await? == 1, "name unavailable");
    let mut ip = [0; 4];
    s.read_exact(&mut ip).await?;
    Ok(ip)
}
async fn answer(packet: &[u8]) -> Result<Vec<u8>> {
    let (name, kind, end) = question(packet)?;
    let mut reply = packet[..end].to_vec();
    reply[2] = 0x80 | (packet[2] & 1);
    reply[3] = 0x80;
    reply[10..12].fill(0);
    if kind == 1 {
        match timeout(WAIT, resolve(&name)).await {
            Ok(Ok(addr)) => {
                reply[7] = 1;
                reply.extend_from_slice(&[0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 5, 0, 4]);
                reply.extend_from_slice(&addr);
            }
            _ => reply[3] |= 2,
        }
    }
    Ok(reply)
}

async fn dns_tcp(mut stream: TcpStream) -> Result<()> {
    let n = usize::from(stream.read_u16().await?);
    if n > 4096 {
        bail!("oversize question")
    }
    let mut packet = vec![0; n];
    stream.read_exact(&mut packet).await?;
    let reply = answer(&packet).await?;
    stream.write_u16(reply.len() as u16).await?;
    stream.write_all(&reply).await?;
    Ok(())
}

pub async fn serve() -> Result<()> {
    let sockets = Arc::new(Semaphore::new(32));
    let tcp_listener = TcpListener::bind("127.0.0.1:18080").await?;
    let dns_listener = TcpListener::bind("127.0.0.53:53").await?;
    let dns = Arc::new(UdpSocket::bind("127.0.0.53:53").await?);
    let mut buf = [0; 4096];
    std::fs::write("/tmp/ready", [])?;
    loop {
        tokio::select! {
            accepted=tcp_listener.accept()=>{
                let (s,_)=accepted?;
                let Ok(permit)=sockets.clone().try_acquire_owned() else {continue};
                tokio::spawn(async move{let _p=permit;let _=tcp(s).await;});
            }
            accepted=dns_listener.accept()=>{
                let (s,_)=accepted?;
                let Ok(permit)=sockets.clone().try_acquire_owned() else {continue};
                tokio::spawn(async move{let _p=permit;let _=timeout(WAIT,dns_tcp(s)).await;});
            }
            query=dns.recv_from(&mut buf)=>{
                let (n,from)=query?;
                let Ok(permit)=sockets.clone().try_acquire_owned() else {continue};
                let data=buf[..n].to_vec();
                let dns=dns.clone();
                tokio::spawn(async move{
                    let _p=permit;
                    if let Ok(bytes)=answer(&data).await {let _=dns.send_to(&bytes,from).await;}
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_dns_question() {
        let q =
            b"\x01\x02\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x03api\x04test\x00\x00\x01\x00\x01";
        assert_eq!(question(q).unwrap(), ("api.test".into(), 1, q.len()));
        for n in 0..q.len() {
            assert!(question(&q[..n]).is_err());
        }
        let mut evil = q.to_vec();
        evil[12] = 0xc0;
        assert!(question(&evil).is_err());
    }
}
