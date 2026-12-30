use dsh_mcp_server::{discovery, host::HeadlessHost, http, stdio};
use std::io;
use std::time::Duration;

fn print_help() {
    eprintln!(
        "dsh-benchmark-mcp - MCP server for dsh-benchmark

USAGE:
  dsh-benchmark-mcp [OPTIONS]

OPTIONS:
  --stdio             Run newline-delimited JSON-RPC over stdio (default)
  --http              Run a standalone Streamable HTTP MCP server
  --port <u16>        Port to bind in --http mode (default: 9421 or ephemeral fallback; 0 = random)
  --url <url>         Explicit upstream MCP HTTP URL to proxy to in --stdio mode
  --standalone        In --stdio mode, skip discovery/proxy and run headless directly
  --version           Print version and exit
  -h, --help          Print this help and exit"
    );
}

fn main() {
    let mut mode_http = false;
    let mut port: Option<u16> = None;
    let mut url: Option<String> = None;
    let mut standalone = false;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--stdio" => mode_http = false,
            "--http" => mode_http = true,
            "--standalone" => standalone = true,
            "--port" => {
                let Some(val) = args.next() else {
                    eprintln!("missing value for --port");
                    std::process::exit(2);
                };
                port = Some(val.parse::<u16>().unwrap_or_else(|_| {
                    eprintln!("invalid port: {val}");
                    std::process::exit(2);
                }));
            }
            "--url" => {
                let Some(val) = args.next() else {
                    eprintln!("missing value for --url");
                    std::process::exit(2);
                };
                url = Some(val);
            }
            "--version" | "-V" => {
                eprintln!("dsh-benchmark-mcp {}", env!("CARGO_PKG_VERSION"));
                return;
            }
            "--help" | "-h" => {
                print_help();
                return;
            }
            other => {
                eprintln!("unknown argument: {other}");
                print_help();
                std::process::exit(2);
            }
        }
    }

    if mode_http {
        let host = HeadlessHost::from_env().unwrap_or_else(|e| {
            eprintln!("[dsh-benchmark-mcp] failed to initialize host: {e}");
            std::process::exit(1);
        });
        let config_root = app_core::default_config_root().unwrap_or_else(|e| {
            eprintln!("[dsh-benchmark-mcp] config root error: {e}");
            std::process::exit(1);
        });
        let handle = http::start(host, config_root, port, "standalone-http").unwrap_or_else(|e| {
            eprintln!("[dsh-benchmark-mcp] failed to start HTTP server: {e}");
            std::process::exit(1);
        });
        eprintln!("[dsh-benchmark-mcp] listening at {}", handle.url());
        loop {
            std::thread::sleep(Duration::from_secs(3600));
        }
    }

    // Stdio mode: optionally proxy to a running desktop/HTTP MCP server.
    if !standalone {
        let candidate_url = url.or_else(|| {
            app_core::default_config_root()
                .ok()
                .and_then(|root| discovery::read_discovery(&root))
                .map(|info| info.url)
        });
        if let Some(target_url) = candidate_url {
            if stdio::probe_health(&target_url) {
                eprintln!("[dsh-benchmark-mcp] proxying stdio -> {target_url}");
                let stdin = io::stdin();
                let stdout = io::stdout();
                if let Err(error) = stdio::serve_proxy(&target_url, stdin.lock(), stdout.lock()) {
                    eprintln!("[dsh-benchmark-mcp] stdio proxy exited with error: {error}");
                    std::process::exit(1);
                }
                return;
            }
        }
    }

    eprintln!("[dsh-benchmark-mcp] starting headless stdio server");
    let host = HeadlessHost::from_env().unwrap_or_else(|e| {
        eprintln!("[dsh-benchmark-mcp] failed to initialize headless host: {e}");
        std::process::exit(1);
    });
    let stdin = io::stdin();
    let stdout = io::stdout();
    if let Err(error) = stdio::serve_local(&host, stdin.lock(), stdout.lock()) {
        eprintln!("[dsh-benchmark-mcp] stdio server exited with error: {error}");
        std::process::exit(1);
    }
}
