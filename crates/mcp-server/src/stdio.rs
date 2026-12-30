//! Newline-delimited JSON-RPC 2.0 over stdio, with optional HTTP proxy to a
//! running `dsh-benchmark` desktop MCP server.
//!
//! IMPORTANT: Never write logs or diagnostics to stdout — only JSON-RPC lines.

use crate::protocol::handle_json_str;
use app_commands::Host;
use std::io::{self, BufRead, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

/// Parsed `http://host:port/path` target.
#[derive(Debug, Clone)]
pub struct HttpTarget {
    pub host_header: String,
    pub connect_addr: String,
    pub path: String,
}

impl HttpTarget {
    pub fn parse(url: &str) -> io::Result<Self> {
        let rest = url
            .trim()
            .strip_prefix("http://")
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "only http:// URLs are supported"))?;
        let (authority, path) = match rest.find('/') {
            Some(idx) => (&rest[..idx], &rest[idx..]),
            None => (rest, "/mcp"),
        };
        if authority.is_empty() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "missing host in URL"));
        }
        let connect_addr = if authority.contains(':') {
            authority.to_string()
        } else {
            format!("{authority}:80")
        };
        Ok(Self {
            host_header: authority.to_string(),
            connect_addr,
            path: path.to_string(),
        })
    }

    fn resolve(&self) -> io::Result<SocketAddr> {
        self.connect_addr
            .to_socket_addrs()?
            .next()
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "could not resolve host"))
    }
}

/// Probe `GET /health` with a short timeout (300ms).
pub fn probe_health(mcp_url: &str) -> bool {
    let Ok(target) = HttpTarget::parse(mcp_url) else {
        return false;
    };
    let Ok(addr) = target.resolve() else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let req = format!(
        "GET /health HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        target.host_header
    );
    if stream.write_all(req.as_bytes()).is_err() || stream.flush().is_err() {
        return false;
    }
    let mut buf = Vec::with_capacity(64);
    let mut chunk = [0u8; 64];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() >= 12 || buf.contains(&b'\n') {
                    break;
                }
            }
            Err(_) => {
                if !buf.is_empty() {
                    break;
                }
                return false;
            }
        }
    }
    let head = String::from_utf8_lossy(&buf);
    head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
}

/// Forward a single JSON-RPC payload to `POST /mcp`.
/// Returns `Ok(None)` when the server responds `202 Accepted` (notification).
pub fn post_mcp(mcp_url: &str, body: &str) -> io::Result<Option<String>> {
    let target = HttpTarget::parse(mcp_url)?;
    let addr = target.resolve()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3700)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let req = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        target.path,
        target.host_header,
        body.len(),
        body
    );
    stream.write_all(req.as_bytes())?;
    stream.flush()?;

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw)?;
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "invalid HTTP response"))?;
    let header_str = String::from_utf8_lossy(&raw[..split]);
    let status_line = header_str.lines().next().unwrap_or("");
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let resp_body = &raw[split + 4..];

    if status_code == 202 {
        return Ok(None);
    }
    if !(200..300).contains(&status_code) {
        return Err(io::Error::new(
            io::ErrorKind::Other,
            format!("upstream HTTP {status_code}: {}", String::from_utf8_lossy(resp_body)),
        ));
    }
    let text = String::from_utf8_lossy(resp_body).trim().to_string();
    if text.is_empty() {
        Ok(None)
    } else {
        Ok(Some(text))
    }
}

/// Serve stdio directly from an in-process `Host`.
pub fn serve_local<H: Host, R: BufRead, W: Write>(
    host: &H,
    reader: R,
    mut writer: W,
) -> io::Result<()> {
    for line in reader.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        if let Some(resp) = handle_json_str(host, &line) {
            writer.write_all(resp.as_bytes())?;
            writer.write_all(b"\n")?;
            writer.flush()?;
        }
    }
    Ok(())
}

/// Proxy stdio lines to a running HTTP MCP server.
pub fn serve_proxy<R: BufRead, W: Write>(
    mcp_url: &str,
    reader: R,
    mut writer: W,
) -> io::Result<()> {
    for line in reader.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        match post_mcp(mcp_url, &line) {
            Ok(Some(resp)) => {
                writer.write_all(resp.as_bytes())?;
                writer.write_all(b"\n")?;
                writer.flush()?;
            }
            Ok(None) => {}
            Err(error) => {
                eprintln!("[dsh-benchmark-mcp] proxy error: {error}");
                let err_json = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": serde_json::Value::Null,
                    "error": {
                        "code": -32603,
                        "message": format!("proxy error: {error}")
                    }
                })
                .to_string();
                writer.write_all(err_json.as_bytes())?;
                writer.write_all(b"\n")?;
                writer.flush()?;
            }
        }
    }
    Ok(())
}
