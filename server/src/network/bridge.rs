//! The loopback bridge that lets the HTTP client open tunnels to checked addresses.
//!
//! reqwest sends an HTTP proxy `CONNECT host:port` by name, so the proxy would resolve the name
//! again (DNS rebinding). Through SOCKS5 with local resolution, though, it resolves through
//! Kalzit's checked resolver and asks for the checked address. So for a profile with a proxy the
//! client talks SOCKS5 to this bridge on `127.0.0.1`, and the bridge opens the tunnel to the real
//! proxy (`tunnel::Upstream`): `CONNECT <address>` or SOCKS5 with the address. The TLS to an
//! `https://` proxy is the bridge's, with the profile's certificates or pin, so a data source's
//! "Don't verify certificate" never reaches the proxy.
//!
//! The bridge listens only on the loopback address, on a port the system picks, and answers only
//! a SOCKS5 sign-in with a random user and password that exist in this process alone: another
//! program on the computer cannot use it to reach the proxy with Kalzit's sign-in. It takes an
//! address, never a name, unless the profile lets the proxy resolve names. It stops when the last
//! client that uses it is gone.

use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex, Weak};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

use super::tunnel::{Target, Upstream};

/// A running bridge to one proxy.
pub struct Bridge {
    addr: SocketAddr,
    user: String,
    password: Zeroizing<String>,
    task: tokio::task::JoinHandle<()>,
    /// The last failed tunnel and when, so a client's error can name the proxy's answer.
    last_error: Arc<Mutex<Option<(std::time::Instant, super::tunnel::TunnelError)>>>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl std::fmt::Debug for Bridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Bridge").field("addr", &self.addr).finish_non_exhaustive()
    }
}

/// Running bridges by the identity of their upstream, so every client of one profile shares one.
type Registry = std::collections::HashMap<String, Weak<Bridge>>;
static BRIDGES: Mutex<Option<Registry>> = Mutex::new(None);

impl Bridge {
    /// The bridge to `upstream`, running already or started now. `key` identifies the upstream
    /// with everything that changes how it is reached (address, sign-in, certificates).
    pub fn for_upstream(key: &str, upstream: Upstream, names: bool) -> std::io::Result<Arc<Bridge>> {
        let mut guard = BRIDGES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let map = guard.get_or_insert_with(Registry::new);
        map.retain(|_, w| w.strong_count() > 0);
        if let Some(bridge) = map.get(key).and_then(Weak::upgrade) {
            return Ok(bridge);
        }
        let bridge = Arc::new(Self::start(upstream, names)?);
        map.insert(key.to_string(), Arc::downgrade(&bridge));
        Ok(bridge)
    }

    /// Starts a bridge; `names`: the upstream may be given names (the proxy resolves them).
    pub fn start(upstream: Upstream, names: bool) -> std::io::Result<Self> {
        let std_listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        std_listener.set_nonblocking(true)?;
        let addr = std_listener.local_addr()?;
        let listener = tokio::net::TcpListener::from_std(std_listener)?;
        let random = |len: usize| -> std::io::Result<String> {
            let mut bytes = vec![0u8; len];
            ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut bytes)
                .map_err(|_| std::io::Error::other("no random numbers for the bridge's sign-in"))?;
            Ok(super::tunnel::hex_lower(&bytes))
        };
        let user = random(12)?;
        let password = Zeroizing::new(random(32)?);
        let secret = Arc::new((user.clone(), password.clone()));
        let upstream = Arc::new(upstream);
        let last_error = Arc::new(Mutex::new(None));
        let errors = last_error.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((socket, peer)) = listener.accept().await else { continue };
                if !peer.ip().is_loopback() {
                    continue;
                }
                let upstream = upstream.clone();
                let secret = secret.clone();
                let errors = errors.clone();
                tokio::spawn(async move {
                    if let Err(e) = serve(socket, &upstream, &secret.0, &secret.1, names, &errors).await {
                        tracing::debug!(target: "kalzit::net", "bridge connection ended: {e}");
                    }
                });
            }
        });
        Ok(Self { addr, user, password, task, last_error })
    }

    /// The address reqwest's SOCKS5 proxy URL points at, with the bridge's sign-in; `socks5h`
    /// when names go to the proxy.
    pub fn proxy_url(&self, names: bool) -> url::Url {
        let scheme = if names { "socks5h" } else { "socks5" };
        let mut url = url::Url::parse(&format!("{scheme}://{}", self.addr)).expect("a loopback address is a URL");
        let _ = url.set_username(&self.user);
        let _ = url.set_password(Some(self.password.as_str()));
        url
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// The cause of the last failed tunnel, when it is at most a few seconds old.
    pub fn recent_error(&self) -> Option<super::tunnel::TunnelError> {
        let guard = self.last_error.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.as_ref().filter(|(at, _)| at.elapsed() < std::time::Duration::from_secs(5)).map(|(_, e)| e.clone())
    }
}

/// One client connection: SOCKS5 with the bridge's sign-in, then the tunnel through `upstream`.
async fn serve(
    mut socket: tokio::net::TcpStream,
    upstream: &Upstream,
    user: &str,
    password: &str,
    names: bool,
    errors: &Mutex<Option<(std::time::Instant, super::tunnel::TunnelError)>>,
) -> std::io::Result<()> {
    let mut head = [0u8; 2];
    socket.read_exact(&mut head).await?;
    let mut methods = vec![0u8; usize::from(head[1])];
    socket.read_exact(&mut methods).await?;
    if head[0] != 5 || !methods.contains(&2) {
        socket.write_all(&[5, 0xff]).await?;
        return Err(std::io::Error::other("a SOCKS5 client without the bridge's sign-in"));
    }
    socket.write_all(&[5, 2]).await?;
    let mut ver = [0u8; 2];
    socket.read_exact(&mut ver).await?;
    let mut got_user = vec![0u8; usize::from(ver[1])];
    socket.read_exact(&mut got_user).await?;
    let mut plen = [0u8; 1];
    socket.read_exact(&mut plen).await?;
    let mut got_password = Zeroizing::new(vec![0u8; usize::from(plen[0])]);
    socket.read_exact(&mut got_password).await?;
    use subtle::ConstantTimeEq;
    let ok = bool::from(got_user.as_slice().ct_eq(user.as_bytes()))
        & bool::from(got_password.as_slice().ct_eq(password.as_bytes()));
    if !ok {
        socket.write_all(&[1, 1]).await?;
        return Err(std::io::Error::other("a wrong bridge sign-in"));
    }
    socket.write_all(&[1, 0]).await?;
    let mut req = [0u8; 4];
    socket.read_exact(&mut req).await?;
    if req[0] != 5 || req[1] != 1 {
        reply(&mut socket, 7).await?;
        return Err(std::io::Error::other("only CONNECT"));
    }
    let target = match req[3] {
        1 => {
            let mut a = [0u8; 6];
            socket.read_exact(&mut a).await?;
            let ip = Ipv4Addr::new(a[0], a[1], a[2], a[3]);
            Target::Addr(SocketAddr::new(ip.into(), u16::from_be_bytes([a[4], a[5]])))
        }
        4 => {
            let mut a = [0u8; 18];
            socket.read_exact(&mut a).await?;
            let mut octets = [0u8; 16];
            octets.copy_from_slice(&a[..16]);
            Target::Addr(SocketAddr::new(Ipv6Addr::from(octets).into(), u16::from_be_bytes([a[16], a[17]])))
        }
        3 => {
            let mut len = [0u8; 1];
            socket.read_exact(&mut len).await?;
            let mut name = vec![0u8; usize::from(len[0]) + 2];
            socket.read_exact(&mut name).await?;
            let port = u16::from_be_bytes([name[name.len() - 2], name[name.len() - 1]]);
            name.truncate(name.len() - 2);
            if !names {
                // Kalzit resolves and checks names itself; a name here would skip that.
                reply(&mut socket, 2).await?;
                return Err(std::io::Error::other("a name where only checked addresses are allowed"));
            }
            Target::Name(String::from_utf8_lossy(&name).into_owned(), port)
        }
        _ => {
            reply(&mut socket, 8).await?;
            return Err(std::io::Error::other("an unknown address type"));
        }
    };
    let started = std::time::Instant::now();
    match upstream.open(&target).await {
        Ok(mut tunnel) => {
            reply(&mut socket, 0).await?;
            tracing::debug!(
                target: "kalzit::net",
                "tunnel {} via {}://{} in {} ms",
                target,
                upstream.url.scheme(),
                upstream.url.host_str().unwrap_or_default(),
                started.elapsed().as_millis()
            );
            tokio::io::copy_bidirectional(&mut socket, &mut tunnel).await?;
            Ok(())
        }
        Err(e) => {
            // The client learns only that it failed; the cause goes to the log.
            tracing::info!(target: "kalzit::net", "tunnel {target} via {} failed: {} ({})", upstream.url.host_str().unwrap_or_default(), e.message, e.code);
            *errors.lock().unwrap_or_else(std::sync::PoisonError::into_inner) =
                Some((std::time::Instant::now(), e.clone()));
            reply(&mut socket, 1).await?;
            Err(e.into_io())
        }
    }
}

async fn reply(socket: &mut tokio::net::TcpStream, code: u8) -> std::io::Result<()> {
    socket.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await
}
