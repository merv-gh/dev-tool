//! An IP address alone cannot select an outgoing interface on a multihomed
//! machine. Pin the kernel socket before connect and reject fallback routes.
use anyhow::{Context, Result, ensure};
use std::{
    net::{Ipv4Addr, SocketAddr},
    num::NonZeroU32,
};
use tokio::net::TcpSocket;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Source {
    address: Ipv4Addr,
    index: NonZeroU32,
    #[cfg(windows)]
    adapter: String,
}

impl Source {
    pub fn find(name: &str, address: Option<Ipv4Addr>) -> Result<Self> {
        ensure!(!name.trim().is_empty(), "VPN interface required");
        Self::select(name, address, if_addrs::get_if_addrs()?)
    }

    fn select(
        name: &str,
        address: Option<Ipv4Addr>,
        interfaces: Vec<if_addrs::Interface>,
    ) -> Result<Self> {
        let mut selected = None;
        for i in interfaces {
            let std::net::IpAddr::V4(ip) = i.ip() else {
                continue;
            };
            let matches = i.name == name;
            #[cfg(windows)]
            let matches = matches || i.adapter_name.eq_ignore_ascii_case(name);
            if !matches
                || !i.is_oper_up()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_broadcast()
                || address.is_some_and(|a| a != ip)
            {
                continue;
            }
            let candidate = Self {
                address: ip,
                index: i
                    .index
                    .and_then(NonZeroU32::new)
                    .context("VPN interface has no IPv4 index")?,
                #[cfg(windows)]
                adapter: i.adapter_name,
            };
            ensure!(
                selected.as_ref().is_none_or(|s| s == &candidate),
                "ambiguous VPN interface, configure vpnSource"
            );
            selected = Some(candidate);
        }
        selected.context("configured VPN interface unavailable")
    }

    pub fn socket(&self) -> Result<TcpSocket> {
        let socket = TcpSocket::new_v4()?;
        pin(&socket, self.index).context("cannot pin socket to VPN interface")?;
        socket
            .bind(SocketAddr::new(self.address.into(), 0))
            .context("cannot bind VPN source")?;
        Ok(socket)
    }

    #[cfg(test)]
    pub fn loopback() -> Self {
        let i = if_addrs::get_if_addrs()
            .unwrap()
            .into_iter()
            .find(|i| i.ip() == Ipv4Addr::LOCALHOST)
            .unwrap();
        Self {
            address: Ipv4Addr::LOCALHOST,
            index: NonZeroU32::new(i.index.unwrap()).unwrap(),
            #[cfg(windows)]
            adapter: i.adapter_name,
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn pin(socket: &TcpSocket, index: NonZeroU32) -> Result<()> {
    let socket = socket2::SockRef::from(socket);
    socket.bind_device_by_index_v4(Some(index))?;
    ensure!(
        socket.device_index_v4()? == Some(index),
        "VPN interface binding mismatch"
    );
    Ok(())
}

#[cfg(windows)]
fn pin(socket: &TcpSocket, index: NonZeroU32) -> Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{
        IP_UNICAST_IF, IPPROTO_IP, SOCKET_ERROR, WSAGetLastError, setsockopt,
    };
    // Winsock takes a DWORD in network byte order. The socket and the four
    // bytes are borrowed for this synchronous call only.
    let bytes = index.get().to_be_bytes();
    // SAFETY: AsRawSocket supplies a live socket, bytes is a valid four-byte input.
    let status = unsafe {
        setsockopt(
            socket.as_raw_socket() as _,
            IPPROTO_IP,
            IP_UNICAST_IF,
            bytes.as_ptr(),
            bytes.len() as i32,
        )
    };
    if status == SOCKET_ERROR {
        // SAFETY: read Winsock's thread-local error immediately after failure.
        return Err(std::io::Error::from_raw_os_error(unsafe { WSAGetLastError() }).into());
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn pin(_: &TcpSocket, _: NonZeroU32) -> Result<()> {
    anyhow::bail!("VPN interface pinning unsupported on this platform")
}

#[cfg(test)]
mod tests {
    use super::*;
    use if_addrs::{IfAddr, IfOperStatus, Interface};
    fn fixture(ip: Ipv4Addr) -> Interface {
        let mut i = if_addrs::get_if_addrs()
            .unwrap()
            .into_iter()
            .find(|i| i.ip() == Ipv4Addr::LOCALHOST)
            .unwrap();
        i.name = "test-vpn".into();
        i.oper_status = IfOperStatus::Up;
        let IfAddr::V4(addr) = &mut i.addr else {
            unreachable!()
        };
        addr.ip = ip;
        i
    }
    #[test]
    fn ambiguous_down_and_renumbered_interfaces_fail_closed() {
        let a = Ipv4Addr::new(192, 0, 2, 17);
        let b = Ipv4Addr::new(192, 0, 2, 18);
        let find = |ip, items| Source::select("test-vpn", ip, items);
        assert!(find(None, vec![fixture(a), fixture(b)]).is_err());
        let pinned = find(Some(b), vec![fixture(a), fixture(b)]).unwrap();
        assert_eq!(pinned.address, b);
        let mut other = fixture(b);
        other.index = Some(pinned.index.get() + 1);
        assert_ne!(pinned, find(Some(b), vec![other.clone()]).unwrap());
        other.oper_status = IfOperStatus::Down;
        assert!(find(Some(b), vec![other]).is_err());
        assert!(find(Some(a), vec![fixture(b)]).is_err());
        assert!(find(None, vec![fixture(Ipv4Addr::LOCALHOST)]).is_err());
    }
}
