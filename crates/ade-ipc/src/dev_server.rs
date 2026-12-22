use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct DevServerInfo {
    pub url: String,
    pub port: u16,
    pub source: String,
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    while let Some(c) = chars.next() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else {
            out.push(ch);
        }
    }
    out
}

pub(super) fn detect_local_urls(raw: &str, source: &str) -> Vec<DevServerInfo> {
    let clean = strip_ansi(raw);
    let mut out: Vec<DevServerInfo> = Vec::new();
    for scheme in ["http://", "https://"] {
        let mut rest = clean.as_str();
        while let Some(idx) = rest.find(scheme) {
            let after_scheme = &rest[idx + scheme.len()..];
            let advance = if let Some((_host, _port, url)) = parse_loopback(scheme, after_scheme) {
                if !out.iter().any(|item| item.url == url) {
                    out.push(DevServerInfo {
                        url,
                        port: _port,
                        source: source.to_owned(),
                    });
                }
                1
            } else {
                1
            };
            rest = &after_scheme[advance.min(after_scheme.len())..];
        }
    }
    out.sort_by_key(|d| d.port);
    out
}

fn parse_loopback(scheme: &str, after_scheme: &str) -> Option<(String, u16, String)> {
    let (host, after_host) = if let Some(rest) = after_scheme.strip_prefix("localhost:") {
        ("localhost", rest)
    } else if let Some(rest) = after_scheme.strip_prefix("127.0.0.1:") {
        ("127.0.0.1", rest)
    } else if let Some(rest) = after_scheme.strip_prefix("[::1]:") {
        ("[::1]", rest)
    } else {
        return None;
    };
    let digits: String = after_host
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        return None;
    }
    let port: u16 = digits.parse().ok()?;
    if port == 0 {
        return None;
    }
    let after_port = &after_host[digits.len()..];
    let path_end = after_port
        .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | '>' | ',' | ';' | '`'))
        .unwrap_or(after_port.len());
    let path = &after_port[..path_end];
    let valid_path = path.is_empty() || path.starts_with('/') || path.starts_with('?');
    if !valid_path {
        return None;
    }
    let normalized_path = if path == "/" { "" } else { path };
    let url = format!("{scheme}{host}:{port}{normalized_path}");
    Some((host.to_owned(), port, url))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_vite_next_and_ipv6_urls_with_ansi_escapes() {
        let log = "\
\x1b[32mVITE v8.0.0\x1b[0m  ready in 120 ms
  ➜  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[0m
  ➜  API:     https://127.0.0.1:8443/api
  ➜  IPv6:    http://[::1]:3000/
  ➜  Remote:  https://example.com:8080/
";
        let found = detect_local_urls(log, "terminal");
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].port, 3000);
        assert_eq!(found[0].url, "http://[::1]:3000");
        assert_eq!(found[1].port, 5173);
        assert_eq!(found[1].url, "http://localhost:5173");
        assert_eq!(found[2].port, 8443);
        assert_eq!(found[2].url, "https://127.0.0.1:8443/api");
    }
}
