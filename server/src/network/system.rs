//! The profile mode "System" (board Network086, D3): the proxy the service's own environment
//! names. First the environment variables of the Kalzit process (`HTTPS_PROXY`, else `ALL_PROXY`,
//! else `HTTP_PROXY`, each also in lower case, and `NO_PROXY`); on Windows, when none is set, the
//! machine's WinHTTP proxy (`netsh winhttp set proxy`), which services read rather than a
//! person's browser settings. Read per instance, at each use: each server of a cluster has its
//! own environment.

use zeroize::Zeroizing;

/// What the environment names.
#[derive(Clone, PartialEq, Eq)]
pub struct SystemProxy {
    /// The proxy address, scheme, host and port only (as `outbound::check_url` wants it).
    pub url: String,
    pub no_proxy: Vec<String>,
    pub username: Option<String>,
    pub password: Option<Zeroizing<String>>,
    /// The proxy resolves names (`socks5h://`).
    pub resolve_by_proxy: bool,
    /// Where it was found: the variable's name or `WinHTTP`.
    pub from: String,
}

impl std::fmt::Debug for SystemProxy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SystemProxy")
            .field("url", &self.url)
            .field("no_proxy", &self.no_proxy)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<set>"))
            .field("from", &self.from)
            .finish_non_exhaustive()
    }
}

/// The proxy of this process's environment; `None`: the environment names none, so requests go
/// out directly. An address that cannot be read is an error with the variable's name.
pub fn detect() -> Result<Option<SystemProxy>, String> {
    detect_with(&|name| std::env::var(name).ok(), &winhttp)
}

pub(crate) fn detect_with(
    env: &dyn Fn(&str) -> Option<String>,
    winhttp: &dyn Fn() -> Option<(String, String)>,
) -> Result<Option<SystemProxy>, String> {
    let get = |name: &str| {
        env(name).or_else(|| env(&name.to_ascii_lowercase())).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
    };
    let no_proxy: Vec<String> = get("NO_PROXY").map(|v| split_list(&v, ',')).unwrap_or_default();
    for name in ["HTTPS_PROXY", "ALL_PROXY", "HTTP_PROXY"] {
        if let Some(value) = get(name) {
            return from_address(&value, no_proxy, name).map(Some);
        }
    }
    let Some((proxy, bypass)) = winhttp() else { return Ok(None) };
    let Some(address) = winhttp_address(&proxy) else { return Ok(None) };
    // `<local>` stays: the exceptions match every name without a dot with it, as Windows does.
    let no_proxy = split_list(&bypass, ';');
    from_address(&address, no_proxy, "WinHTTP").map(Some)
}

fn split_list(text: &str, sep: char) -> Vec<String> {
    text.split([sep, ' ']).map(str::trim).filter(|e| !e.is_empty()).map(String::from).collect()
}

/// An address as the variables write it: with or without scheme, perhaps with a sign-in and a
/// trailing slash.
fn from_address(raw: &str, no_proxy: Vec<String>, from: &str) -> Result<SystemProxy, String> {
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("http://{raw}") };
    let mut url = url::Url::parse(&with_scheme).map_err(|e| format!("{from}: not an address: {e}"))?;
    let resolve_by_proxy = url.scheme() == "socks5h";
    if matches!(url.scheme(), "socks5h" | "socks") {
        url = url::Url::parse(&with_scheme.replacen(url.scheme(), "socks5", 1))
            .map_err(|e| format!("{from}: not an address: {e}"))?;
    }
    let decode = |s: &str| percent_decode(s);
    let username = Some(decode(url.username())).filter(|u| !u.is_empty());
    let password = url.password().map(|p| Zeroizing::new(decode(p)));
    let host = url.host_str().ok_or_else(|| format!("{from}: the address has no host"))?;
    let port = url.port_or_known_default().or((url.scheme() == "socks5").then_some(1080));
    let address = match port {
        Some(port) if url.port().is_some() || url.scheme() == "socks5" => format!("{}://{host}:{port}", url.scheme()),
        _ => format!("{}://{host}", url.scheme()),
    };
    crate::outbound::check_url(&address).map_err(|e| format!("{from}: {e}"))?;
    Ok(SystemProxy { url: address, no_proxy, username, password, resolve_by_proxy, from: from.to_string() })
}

/// `%40` and the like in a sign-in written into an address.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%'
            && let (Some(hi), Some(lo)) =
                (bytes.get(i + 1).and_then(|b| hex(*b)), bytes.get(i + 2).and_then(|b| hex(*b)))
        {
            out.push((hi * 16 + lo) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The proxy for https in a WinHTTP proxy list: `host:port`, or `https=host:port;http=...`.
fn winhttp_address(list: &str) -> Option<String> {
    let entries: Vec<&str> = list.split([';', ' ']).map(str::trim).filter(|e| !e.is_empty()).collect();
    let by_scheme = |scheme: &str| {
        entries.iter().find_map(|e| e.split_once('=').filter(|(s, _)| s.eq_ignore_ascii_case(scheme)).map(|(_, a)| a))
    };
    if let Some(address) = by_scheme("https").or_else(|| by_scheme("http")) {
        return Some(address.to_string());
    }
    if let Some(address) = by_scheme("socks") {
        return Some(format!("socks5://{address}"));
    }
    entries.iter().find(|e| !e.contains('=')).map(|e| (*e).to_string())
}

/// The machine's WinHTTP proxy and bypass list, from the value `netsh winhttp set proxy` writes.
#[cfg(windows)]
fn winhttp() -> Option<(String, String)> {
    use windows::Win32::System::Registry::{HKEY_LOCAL_MACHINE, REG_VALUE_TYPE, RRF_RT_REG_BINARY, RegGetValueW};
    use windows::core::HSTRING;
    let key = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\Connections";
    let mut kind = REG_VALUE_TYPE::default();
    let mut buffer = vec![0u8; 8192];
    let mut size = buffer.len() as u32;
    // SAFETY: the buffer and its size match; the strings live for the call.
    let read = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(key),
            &HSTRING::from("WinHttpSettings"),
            RRF_RT_REG_BINARY,
            Some(&mut kind),
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    read.ok().ok()?;
    buffer.truncate(size as usize);
    parse_winhttp(&buffer)
}

#[cfg(not(windows))]
fn winhttp() -> Option<(String, String)> {
    None
}

/// The `WinHttpSettings` value: version, counter, flags (bit 2: a proxy is set), then the proxy
/// list and the bypass list, each a little-endian length and ASCII text.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_winhttp(blob: &[u8]) -> Option<(String, String)> {
    let u32_at = |at: usize| blob.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    let flags = u32_at(8)?;
    if flags & 0x2 == 0 {
        return None;
    }
    let proxy_len = u32_at(12)?;
    let proxy = blob.get(16..16 + proxy_len)?;
    let bypass_len = u32_at(16 + proxy_len).unwrap_or(0);
    let bypass = blob.get(20 + proxy_len..20 + proxy_len + bypass_len).unwrap_or_default();
    let text = |b: &[u8]| String::from_utf8_lossy(b).trim_end_matches('\0').trim().to_string();
    let proxy = text(proxy);
    (!proxy.is_empty()).then(|| (proxy, text(bypass)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| pairs.iter().find(|(k, _)| *k == name).map(|(_, v)| (*v).to_string())
    }

    #[test]
    fn the_environment_names_the_proxy_in_order() {
        let none = || None;
        let found = detect_with(
            &env(&[
                ("HTTP_PROXY", "http://plain:3128"),
                ("https_proxy", "http://kalzit:g%40heim@proxy.example.test:8080/"),
                ("NO_PROXY", "localhost, .corp.example,10.0.0.0/8"),
            ]),
            &none,
        )
        .unwrap()
        .unwrap();
        assert_eq!(found.url, "http://proxy.example.test:8080");
        assert_eq!(found.username.as_deref(), Some("kalzit"));
        assert_eq!(found.password.as_deref().map(|p| p.as_str()), Some("g@heim"));
        assert_eq!(found.no_proxy, ["localhost", ".corp.example", "10.0.0.0/8"]);
        assert_eq!(found.from, "HTTPS_PROXY");
        let socks = detect_with(&env(&[("ALL_PROXY", "socks5h://gate.example.test")]), &none).unwrap().unwrap();
        assert_eq!(socks.url, "socks5://gate.example.test:1080");
        assert!(socks.resolve_by_proxy);
        let bare = detect_with(&env(&[("HTTP_PROXY", "proxy:3128")]), &none).unwrap().unwrap();
        assert_eq!(bare.url, "http://proxy:3128");
        assert!(detect_with(&env(&[]), &none).unwrap().is_none());
        assert!(detect_with(&env(&[("HTTPS_PROXY", "http://169.254.169.254:80")]), &none).is_err());
    }

    #[test]
    fn winhttp_is_read_when_the_environment_names_none() {
        let mut blob = vec![0x28, 0, 0, 0, 5, 0, 0, 0, 3, 0, 0, 0];
        let proxy = b"http=web.example.test:3128;https=tls.example.test:3129";
        blob.extend((proxy.len() as u32).to_le_bytes());
        blob.extend(proxy);
        let bypass = b"<local>;*.corp.example";
        blob.extend((bypass.len() as u32).to_le_bytes());
        blob.extend(bypass);
        let parsed = parse_winhttp(&blob).unwrap();
        let found = detect_with(&env(&[]), &|| Some(parsed.clone())).unwrap().unwrap();
        assert_eq!(found.url, "http://tls.example.test:3129");
        assert_eq!(found.no_proxy, ["<local>", "*.corp.example"]);
        assert_eq!(found.from, "WinHTTP");
        // Direct: flags without the proxy bit.
        let direct = [0x28, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert!(parse_winhttp(&direct).is_none());
        assert_eq!(winhttp_address("proxy:8080").as_deref(), Some("proxy:8080"));
        assert_eq!(winhttp_address("socks=gw:1080").as_deref(), Some("socks5://gw:1080"));
    }
}
