//! A network grant scopes one isolated workload to operator-approved private
//! IPv4 prefixes or the explicitly enabled executor routing table. Even a direct-IP connection goes through the same checks.
use super::Route;
use anyhow::{Context, Result, bail, ensure};
use std::net::{Ipv4Addr, SocketAddr};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, lookup_host},
};

fn prefix(s: &str) -> Result<(u32, u32)> {
    let (addr, bits) = s.split_once('/').context("network needs a CIDR prefix")?;
    let ip = addr.parse::<Ipv4Addr>()?;
    let bits = bits.parse::<u32>()?;
    ensure!((8..=32).contains(&bits), "invalid network prefix length");
    let mask = u32::MAX << (32 - bits);
    let start = u32::from(ip);
    ensure!(start & !mask == 0, "network has host bits set");
    let end = Ipv4Addr::from(start | !mask);
    // Keep public Internet, link-local metadata, loopback and multicast
    // outside this profile. Documentation networks are used by the VM test.
    ensure!(
        ip.is_private() && end.is_private() || ip.is_documentation() && end.is_documentation(),
        "only private IPv4 networks are supported"
    );
    Ok((start, mask))
}
impl Route {
    pub(super) fn validate_network(&self) -> Result<()> {
        ensure!(
            self.host.is_empty()
                && self.port == 0
                && (1..=3600).contains(&self.ttl_seconds)
                && if self.executor_routing {
                    self.vpn_interface.is_empty()
                        && self.vpn_source.is_none()
                        && self.allowed_addresses.is_empty()
                } else {
                    (1..=32).contains(&self.allowed_addresses.len())
                },
            "invalid laptop network policy"
        );
        for s in &self.allowed_addresses {
            prefix(s)?;
        }
        Ok(())
    }
    fn check_ip(&self, ip: Ipv4Addr) -> Result<()> {
        if self.executor_routing {
            // Keep host-only, special-use and infrastructure addresses outside
            // the grant even when supplied as a DNS answer or a numeric IP.
            let [a, b, c, d] = ip.octets();
            ensure!(
                a != 0
                    && a != 127
                    && a < 224
                    && !ip.is_link_local()
                    && [a, b, c, d] != [168, 63, 129, 16]
                    && [a, b, c, d] != [100, 100, 100, 200],
                "address outside executor network"
            );
            return Ok(());
        }
        ensure!(
            self.allowed_addresses
                .iter()
                .any(|s| prefix(s).is_ok_and(|(start, mask)| u32::from(ip) & mask == start)),
            "address outside approved networks"
        );
        Ok(())
    }
}
impl Route {
    fn permitted(&self, ip: Ipv4Addr) -> Result<()> {
        self.check_ip(ip)?;
        ensure!(
            !if_addrs::get_if_addrs()?
                .iter()
                .any(|i| i.ip() == std::net::IpAddr::V4(ip)),
            "connections to laptop interfaces are disabled"
        );
        Ok(())
    }
    pub(super) async fn request(
        &self,
        stream: &mut TcpStream,
        check: impl Fn() -> Result<()>,
    ) -> Result<Option<SocketAddr>> {
        match stream.read_u8().await? {
            1 => {
                let len = usize::from(stream.read_u8().await?);
                let mut buf = vec![0; len];
                stream.read_exact(&mut buf).await?;
                let name = std::str::from_utf8(&buf)?;
                ensure!(
                    super::hostname(name)
                        || (!name.contains('.') && super::hostname(&format!("{name}.invalid"))),
                    "invalid DNS name"
                );
                check()?;
                let mut answer = None;
                for addr in lookup_host((name, 0)).await? {
                    if let SocketAddr::V4(addr) = addr {
                        self.permitted(*addr.ip())?;
                        answer.get_or_insert(*addr.ip());
                    }
                }
                let ip = answer.context("no approved IPv4 answer")?;
                check()?;
                stream.write_u8(1).await?;
                stream.write_all(&ip.octets()).await?;
                Ok(None)
            }
            2 => {
                let ip = Ipv4Addr::from(stream.read_u32().await?);
                let port = stream.read_u16().await?;
                ensure!(port > 0, "invalid network port");
                self.permitted(ip)?;
                Ok(Some(SocketAddr::from((ip, port))))
            }
            _ => bail!("unknown network operation"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn executor_routing_is_explicit_and_never_weakens_a_pinned_route() {
        let mut r:Route=serde_json::from_value(serde_json::json!({"network":true,"executorRouting":true,"allowedAddresses":[],"ttlSeconds":300,"worker":"lab","dependency":"test","environment":"dev"})).unwrap();
        assert!(r.source().unwrap().is_none());
        for addr in [
            "127.1.1.1",
            "0.0.0.0",
            "169.254.169.254",
            "224.0.0.1",
            "255.255.255.255",
            "100.100.100.200",
            "168.63.129.16",
        ] {
            assert!(r.check_ip(addr.parse().unwrap()).is_err());
        }
        for addr in ["10.1.1.1", "192.0.2.17", "1.1.1.1"] {
            assert!(r.check_ip(addr.parse().unwrap()).is_ok());
        }
        r.vpn_interface = "vpn0".into();
        assert!(r.source().is_err());
        r.vpn_interface.clear();
        r.allowed_addresses.push("10.0.0.0/8".into());
        assert!(r.source().is_err());
        r.allowed_addresses.clear();
        r.network = false;
        assert!(r.source().is_err());
        r.executor_routing = false;
        assert!(r.source().is_err());
    }
    #[test]
    fn only_aligned_private_networks_are_grantable() {
        for denied in [
            "0.0.0.0/0",
            "10.0.0.0/7",
            "10.0.0.1/16",
            "127.0.0.0/8",
            "169.254.0.0/16",
            "172.16.0.0/11",
            "192.0.0.0/8",
            "::/0",
            "192.0.2.1/33",
        ] {
            assert!(prefix(denied).is_err(), "{denied}");
        }
        let r:Route=serde_json::from_value(serde_json::json!({"network":true,"allowedAddresses":["10.4.0.0/16","172.16.0.0/12","192.168.3.4/32"],"ttlSeconds":300,"vpnInterface":"test","worker":"lab","dependency":"private","environment":"dev"})).unwrap();
        r.validate_network().unwrap();
        for ok in ["10.4.255.1", "172.31.5.1", "192.168.3.4"] {
            r.check_ip(ok.parse().unwrap()).unwrap();
        }
        for denied in [
            "10.5.0.1",
            "172.32.0.1",
            "192.168.3.5",
            "169.254.169.254",
            "127.0.0.1",
        ] {
            assert!(r.check_ip(denied.parse().unwrap()).is_err());
        }
    }
}
