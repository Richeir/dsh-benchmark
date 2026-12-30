use dsh_mcp_server::discovery::{discovery_path, read_discovery};
use dsh_mcp_server::host::HeadlessHost;
use dsh_mcp_server::http;
use dsh_mcp_server::protocol::handle_json_str;
use dsh_mcp_server::stdio::{self, HttpTarget};
use serde_json::{Value, json};
use std::io::{Cursor, Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;
use uuid::Uuid;

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "dsh-mcp-test-{label}-{}",
        Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_host(label: &str) -> (PathBuf, HeadlessHost) {
    let root = temp_dir(label);
    let config_root = root.join("config");
    let bench_root = root.join("runs");
    std::fs::create_dir_all(&config_root).expect("config root");
    std::fs::create_dir_all(&bench_root).expect("bench root");
    let host = HeadlessHost::new(config_root, bench_root, None).expect("headless host");
    (root, host)
}

fn call_rpc(host: &HeadlessHost, req: Value) -> Option<Value> {
    let out = handle_json_str(host, &req.to_string())?;
    Some(serde_json::from_str(&out).expect("valid json response"))
}

fn raw_http(port: u16, req: &str) -> (u16, String, String) {
    let addr = format!("127.0.0.1:{port}");
    let mut stream = TcpStream::connect_timeout(
        &addr.parse().expect("addr"),
        Duration::from_secs(3),
    )
    .expect("connect");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("timeout");
    stream.write_all(req.as_bytes()).expect("write");
    stream.flush().expect("flush");
    let mut raw = String::new();
    stream.read_to_string(&mut raw).expect("read");
    let (head, body) = raw.split_once("\r\n\r\n").expect("http framing");
    let status: u16 = head
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    (status, head.to_string(), body.to_string())
}

#[test]
fn protocol_initialize_ping_and_notification() {
    let (root, host) = make_host("proto-init");

    let init = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "test-client", "version": "0.1.0" }
            }
        }),
    )
    .expect("init response");
    assert_eq!(init["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(init["result"]["serverInfo"]["name"], "dsh-benchmark");

    let ping = call_rpc(&host, json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }))
        .expect("ping response");
    assert_eq!(ping["result"], json!({}));

    let notif = call_rpc(
        &host,
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    );
    assert!(notif.is_none());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn protocol_tools_list_and_call() {
    let (root, host) = make_host("proto-tools");

    let list = call_rpc(
        &host,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .expect("tools/list");
    let tools = list["result"]["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 29);
    for tool in tools {
        assert!(tool["name"].is_string());
        assert!(tool["description"].is_string());
        assert!(tool["inputSchema"].is_object());
    }

    // app_metadata includes "mcp"
    let meta = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "app_metadata", "arguments": {} }
        }),
    )
    .expect("app_metadata");
    assert_eq!(meta["result"]["isError"], false);
    let caps = meta["result"]["structuredContent"]["capabilities"]
        .as_array()
        .expect("capabilities array");
    assert!(caps.iter().any(|c| c == "mcp"));

    // settings_set partial merge
    let set_theme = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": { "name": "settings_set", "arguments": { "theme": "dark" } }
        }),
    )
    .expect("settings_set");
    assert_eq!(set_theme["result"]["structuredContent"]["theme"], "dark");

    let set_dir = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "settings_set", "arguments": { "dshInstallDir": "C:\\DSH" } }
        }),
    )
    .expect("settings_set dir");
    assert_eq!(set_dir["result"]["structuredContent"]["theme"], "dark");
    assert_eq!(
        set_dir["result"]["structuredContent"]["dshInstallDir"],
        "C:\\DSH"
    );

    // test_preset_list / upsert / delete
    let created = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "test_preset_upsert",
                "arguments": {
                    "preset": {
                        "name": "MCP Custom Preset",
                        "agentMode": "standard",
                        "permission": "full",
                        "terminalVersion": "powershell5",
                        "plugins": []
                    }
                }
            }
        }),
    )
    .expect("upsert preset");
    assert_eq!(created["result"]["isError"], false);
    let preset_id = created["result"]["structuredContent"]["id"]
        .as_str()
        .expect("preset id")
        .to_string();

    let presets = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": { "name": "test_preset_list", "arguments": {} }
        }),
    )
    .expect("list presets");
    assert!(
        presets["result"]["structuredContent"]
            .as_array()
            .expect("array")
            .iter()
            .any(|p| p["id"] == preset_id)
    );

    let deleted = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": { "name": "test_preset_delete", "arguments": { "id": preset_id } }
        }),
    )
    .expect("delete preset");
    assert_eq!(deleted["result"]["isError"], false);

    // benchmark_run_list
    let runs = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": { "name": "benchmark_run_list", "arguments": {} }
        }),
    )
    .expect("run list");
    assert_eq!(runs["result"]["isError"], false);
    assert!(runs["result"]["structuredContent"].is_array());

    // unknown tool -> -32602
    let unknown = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": { "name": "does_not_exist", "arguments": {} }
        }),
    )
    .expect("unknown tool");
    assert_eq!(unknown["error"]["code"], -32602);

    // invalid params -> -32602
    let bad = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": { "name": "benchmark_run_get", "arguments": {} }
        }),
    )
    .expect("bad params");
    assert_eq!(bad["error"]["code"], -32602);

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn protocol_resources_list_and_read_skill() {
    let (root, host) = make_host("proto-res");

    let list = call_rpc(
        &host,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/list" }),
    )
    .expect("resources/list");
    let resources = list["result"]["resources"].as_array().expect("resources");
    assert_eq!(resources.len(), 6);
    assert!(resources.iter().any(|r| r["uri"] == "dsh-benchmark://skill"));

    let skill = call_rpc(
        &host,
        json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "resources/read",
            "params": { "uri": "dsh-benchmark://skill" }
        }),
    )
    .expect("read skill");
    let contents = skill["result"]["contents"].as_array().expect("contents");
    assert_eq!(contents[0]["mimeType"], "text/markdown");
    assert!(
        contents[0]["text"]
            .as_str()
            .expect("skill text")
            .contains("dsh-benchmark")
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn http_server_lifecycle_origin_and_discovery() {
    let (root, host) = make_host("http-int");
    let config_root = root.join("config");

    let mut server = http::start(host, config_root.clone(), Some(0), "test").expect("start http");
    let port = server.port();
    let url = server.url().to_string();

    // Discovery file written
    let info = read_discovery(&config_root).expect("discovery file");
    assert_eq!(info.port, port);
    assert_eq!(info.url, url);

    // GET /health
    let (status, _, body) = raw_http(
        port,
        &format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(status, 200);
    let health: Value = serde_json::from_str(&body).expect("health json");
    assert_eq!(health["ok"], true);
    assert!(stdio::probe_health(&url));

    // POST /mcp initialize
    let init_body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": { "protocolVersion": "2025-03-26" }
    })
    .to_string();
    let (status, head, body) = raw_http(
        port,
        &format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{init_body}",
            init_body.len()
        ),
    );
    assert_eq!(status, 200);
    assert!(head.contains("MCP-Protocol-Version: 2025-03-26"));
    assert!(head.contains("Mcp-Session-Id:"));
    let init_resp: Value = serde_json::from_str(&body).expect("init json");
    assert_eq!(init_resp["result"]["serverInfo"]["name"], "dsh-benchmark");

    // POST /mcp notification -> 202
    let notif_body = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string();
    let (status, _, _) = raw_http(
        port,
        &format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{notif_body}",
            notif_body.len()
        ),
    );
    assert_eq!(status, 202);

    // Disallowed Origin -> 403
    let (status, _, _) = raw_http(
        port,
        &format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{init_body}",
            init_body.len()
        ),
    );
    assert_eq!(status, 403);

    // DELETE /mcp -> 200
    let (status, _, _) = raw_http(
        port,
        &format!("DELETE /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(status, 200);

    // Stdio proxy forwarding against the live HTTP server
    let target = HttpTarget::parse(&url).expect("parse url");
    assert_eq!(target.path, "/mcp");
    let input = format!(
        "{}\n{}\n",
        json!({ "jsonrpc": "2.0", "id": 10, "method": "ping" }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    );
    let mut output = Vec::new();
    stdio::serve_proxy(&url, Cursor::new(input.as_bytes()), &mut output).expect("serve_proxy");
    let out_str = String::from_utf8(output).expect("utf8");
    let lines: Vec<&str> = out_str.lines().collect();
    assert_eq!(lines.len(), 1);
    let ping_resp: Value = serde_json::from_str(lines[0]).expect("ping json");
    assert_eq!(ping_resp["id"], 10);
    assert_eq!(ping_resp["result"], json!({}));

    // Shutdown cleans up discovery file
    server.shutdown();
    assert!(!discovery_path(&config_root).exists());

    let _ = std::fs::remove_dir_all(&root);
}
