//! Zero-dependency Streamable HTTP transport for the `dsh-benchmark` MCP server.

use crate::discovery::{McpServerInfo, remove_discovery_if_pid, write_discovery};
use crate::protocol::{DEFAULT_PROTOCOL_VERSION, handle_json_str};
use app_commands::Host;
use chrono::Utc;
use serde_json::json;
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use uuid::Uuid;

pub const DEFAULT_MCP_PORT: u16 = 18421;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_HEADER_LINE_BYTES: usize = 16 * 1024;

pub struct HttpServerHandle {
    info: McpServerInfo,
    config_root: PathBuf,
    shutdown: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl HttpServerHandle {
    pub fn info(&self) -> &McpServerInfo {
        &self.info
    }

    pub fn url(&self) -> &str {
        &self.info.url
    }

    pub fn port(&self) -> u16 {
        self.info.port
    }

    pub fn shutdown(&mut self) {
        if self.shutdown.swap(true, Ordering::SeqCst) {
            return;
        }
        // Wake up the blocking accept loop.
        let addr = format!("127.0.0.1:{}", self.info.port);
        let _ = TcpStream::connect_timeout(
            &addr.parse().expect("valid loopback addr"),
            Duration::from_millis(200),
        );
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
        remove_discovery_if_pid(&self.config_root, self.info.pid);
    }
}

impl Drop for HttpServerHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn start<H>(
    host: H,
    config_root: PathBuf,
    port_override: Option<u16>,
    mode: &str,
) -> io::Result<HttpServerHandle>
where
    H: Host + Clone + Send + Sync + 'static,
{
    let env_port = std::env::var("DSH_BENCHMARK_MCP_PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok());
    let explicit_port = port_override.or(env_port);

    let listener = match explicit_port {
        Some(port) => TcpListener::bind(("127.0.0.1", port))?,
        None => match TcpListener::bind(("127.0.0.1", DEFAULT_MCP_PORT)) {
            Ok(listener) => listener,
            Err(error) => {
                log::warn!(
                    "MCP default port {DEFAULT_MCP_PORT} unavailable ({error}); falling back to ephemeral port"
                );
                TcpListener::bind(("127.0.0.1", 0))?
            }
        },
    };

    let port = listener.local_addr()?.port();
    let pid = std::process::id();
    let url = format!("http://127.0.0.1:{port}/mcp");
    let info = McpServerInfo {
        url: url.clone(),
        host: "127.0.0.1".to_string(),
        port,
        pid,
        started_at: Utc::now().to_rfc3339(),
        mode: mode.to_string(),
    };

    if let Err(error) = write_discovery(&config_root, &info) {
        log::warn!("failed to write MCP discovery file: {error}");
    }

    let shutdown = Arc::new(AtomicBool::new(false));
    let thread_shutdown = Arc::clone(&shutdown);
    let session_id = Arc::new(Uuid::new_v4().to_string());
    let server_version = host.app_version();

    let join = thread::Builder::new()
        .name("dsh-benchmark-mcp-http".to_string())
        .spawn(move || {
            for incoming in listener.incoming() {
                if thread_shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = incoming else {
                    continue;
                };
                let host = host.clone();
                let session_id = Arc::clone(&session_id);
                let url = url.clone();
                let server_version = server_version.clone();
                let _ = thread::spawn(move || {
                    if let Err(error) =
                        handle_connection(stream, &host, &session_id, &url, &server_version, pid)
                    {
                        log::debug!("MCP HTTP connection error: {error}");
                    }
                });
            }
        })?;

    Ok(HttpServerHandle {
        info,
        config_root,
        shutdown,
        join: Some(join),
    })
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    if trimmed == "tauri://localhost" {
        return true;
    }
    let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
    else {
        return false;
    };
    let host_port = rest.split('/').next().unwrap_or(rest);
    if host_port == "localhost"
        || host_port == "127.0.0.1"
        || host_port == "[::1]"
        || host_port.starts_with("localhost:")
        || host_port.starts_with("127.0.0.1:")
        || host_port.starts_with("[::1]:")
    {
        return true;
    }
    false
}

fn read_line_limited<R: BufRead>(reader: &mut R, buf: &mut String) -> io::Result<usize> {
    buf.clear();
    let n = reader.read_line(buf)?;
    if n > MAX_HEADER_LINE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "header line too long",
        ));
    }
    Ok(n)
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> io::Result<Vec<u8>> {
    let mut body = Vec::new();
    let mut line = String::new();
    loop {
        let n = read_line_limited(reader, &mut line)?;
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "unexpected EOF in chunked body",
            ));
        }
        let size_str = line.trim().split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_str, 16)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("bad chunk size: {e}")))?;
        if size == 0 {
            // Drain trailer lines up to the terminating blank line.
            loop {
                let tn = read_line_limited(reader, &mut line)?;
                if tn == 0 || line.trim().is_empty() {
                    break;
                }
            }
            break;
        }
        if body.len().saturating_add(size) > MAX_BODY_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request body too large",
            ));
        }
        let start = body.len();
        body.resize(start + size, 0);
        reader.read_exact(&mut body[start..])?;
        // Trailing CRLF after chunk payload.
        let mut crlf = [0u8; 2];
        reader.read_exact(&mut crlf)?;
    }
    Ok(body)
}

fn read_request(reader: &mut BufReader<TcpStream>) -> io::Result<Option<(String, String, HashMap<String, String>, Vec<u8>)>> {
    let mut request_line = String::new();
    let n = read_line_limited(reader, &mut request_line)?;
    if n == 0 {
        return Ok(None);
    }
    let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
    if parts.len() < 2 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "malformed request line",
        ));
    }
    let method = parts[0].to_ascii_uppercase();
    let raw_path = parts[1];
    let path = raw_path.split('?').next().unwrap_or(raw_path).to_string();

    let mut headers = HashMap::new();
    let mut line = String::new();
    loop {
        let hn = read_line_limited(reader, &mut line)?;
        if hn == 0 || line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let is_chunked = headers
        .get("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);

    let body = if is_chunked {
        read_chunked_body(reader)?
    } else if let Some(len_str) = headers.get("content-length") {
        let len: usize = len_str
            .parse()
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid content-length"))?;
        if len > MAX_BODY_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request body too large",
            ));
        }
        let mut buf = vec![0u8; len];
        reader.read_exact(&mut buf)?;
        buf
    } else {
        Vec::new()
    };

    Ok(Some((method, path, headers, body)))
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: &[u8],
) -> io::Result<()> {
    write!(stream, "HTTP/1.1 {status}\r\n")?;
    write!(stream, "Connection: close\r\n")?;
    write!(stream, "Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n")?;
    write!(
        stream,
        "Access-Control-Allow-Headers: Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version\r\n"
    )?;
    if let Some(ct) = content_type {
        write!(stream, "Content-Type: {ct}\r\n")?;
    }
    for (k, v) in extra_headers {
        write!(stream, "{k}: {v}\r\n")?;
    }
    write!(stream, "Content-Length: {}\r\n\r\n", body.len())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()
}

fn handle_connection<H: Host>(
    stream: TcpStream,
    host: &H,
    session_id: &str,
    mcp_url: &str,
    server_version: &str,
    pid: u32,
) -> io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut out = stream.try_clone()?;
    let mut reader = BufReader::new(stream);

    let Some((method, path, headers, body)) = (match read_request(&mut reader) {
        Ok(req) => req,
        Err(error) => {
            let msg = format!("{{\"error\":\"{error}\"}}");
            let _ = write_response(
                &mut out,
                "400 Bad Request",
                Some("application/json"),
                &[],
                msg.as_bytes(),
            );
            let _ = out.shutdown(Shutdown::Write);
            return Ok(());
        }
    }) else {
        return Ok(());
    };

    if let Some(origin) = headers.get("origin") {
        if !is_allowed_origin(origin) {
            let _ = write_response(
                &mut out,
                "403 Forbidden",
                Some("application/json"),
                &[],
                br#"{"error":"origin not allowed"}"#,
            );
            let _ = out.shutdown(Shutdown::Write);
            return Ok(());
        }
    }

    match (method.as_str(), path.as_str()) {
        ("GET", "/health") => {
            let payload = json!({
                "ok": true,
                "server": "dsh-benchmark",
                "version": server_version,
                "pid": pid,
                "mcpUrl": mcp_url
            })
            .to_string();
            write_response(
                &mut out,
                "200 OK",
                Some("application/json"),
                &[],
                payload.as_bytes(),
            )?;
        }
        ("OPTIONS", "/mcp") => {
            write_response(&mut out, "204 No Content", None, &[], &[])?;
        }
        ("POST", "/mcp") => {
            let input = String::from_utf8_lossy(&body);
            let resp_headers = [
                ("MCP-Protocol-Version", DEFAULT_PROTOCOL_VERSION),
                ("Mcp-Session-Id", session_id),
            ];
            match handle_json_str(host, &input) {
                Some(resp) => {
                    write_response(
                        &mut out,
                        "200 OK",
                        Some("application/json"),
                        &resp_headers,
                        resp.as_bytes(),
                    )?;
                }
                None => {
                    write_response(&mut out, "202 Accepted", None, &resp_headers, &[])?;
                }
            }
        }
        ("DELETE", "/mcp") => {
            write_response(&mut out, "200 OK", Some("application/json"), &[], b"{}")?;
        }
        ("GET", "/mcp") => {
            write_response(
                &mut out,
                "405 Method Not Allowed",
                Some("application/json"),
                &[("Allow", "POST, DELETE, OPTIONS")],
                br#"{"error":"SSE stream not supported; use POST /mcp"}"#,
            )?;
        }
        _ => {
            write_response(
                &mut out,
                "404 Not Found",
                Some("application/json"),
                &[],
                br#"{"error":"not found"}"#,
            )?;
        }
    }

    let _ = out.shutdown(Shutdown::Write);
    Ok(())
}
