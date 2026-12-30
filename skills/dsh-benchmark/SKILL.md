---
name: dsh-benchmark
description: Control dsh-benchmark via its built-in MCP server (Streamable HTTP or stdio proxy/headless mode) to inspect environment and DSH profiles, manage test presets and settings, launch and wait for benchmark runs, read artifacts/logs, and query performance metrics.
---

# dsh-benchmark MCP Skill

Use this skill whenever you need to automate DeepSeek Harness (DSH) benchmarking through `dsh-benchmark`.

## Connection Methods

### 1. Embedded Streamable HTTP (Desktop App Running)

When the `dsh-benchmark` desktop app is running, it automatically starts a local Streamable HTTP MCP server and writes a discovery file at:

```text
~/.tranquillitatis-lab/dsh-benchmark/mcp-server.json
```

Read `url` from that file (default: `http://127.0.0.1:9421/mcp`). You can check liveness with `GET /health` on the same origin.

Environment variables:
- `DSH_BENCHMARK_MCP_PORT`: Override the listening port (default `9421`; `0` picks a random port). If no override is given and `9421` is already in use, the server falls back to an ephemeral port (`127.0.0.1:0`) and records the chosen port in `mcp-server.json`.
- `DSH_BENCHMARK_MCP_DISABLE`: Set to `1` or `true` to disable the embedded HTTP server.

### 2. Stdio MCP Binary (Auto-Proxy or Headless Standalone)

Launch `dsh-benchmark-mcp` over stdio:

- Binary: `dsh-benchmark-mcp`
- From repo: `cargo run --quiet -p dsh-mcp-server --bin dsh-benchmark-mcp --` (or `npm run mcp`)

By default in `--stdio` mode, `dsh-benchmark-mcp` reads `mcp-server.json`, probes `GET /health`, and transparently proxies requests to the running desktop app if alive. If the desktop app is not running (or `--standalone` is passed), it runs headlessly against the same config directory and `bench-runner`.

Example `.mcp.json` snippet:

```json
{
  "mcpServers": {
    "dsh-benchmark": {
      "command": "cargo",
      "args": ["run", "--quiet", "-p", "dsh-mcp-server", "--bin", "dsh-benchmark-mcp", "--"]
    }
  }
}
```

CLI flags for `dsh-benchmark-mcp`:
- `--stdio` (default): newline-delimited JSON-RPC over stdin/stdout (logs go to stderr only).
- `--http`: start a standalone Streamable HTTP MCP server and print its URL to stderr.
- `--port <u16>`: port for `--http` mode.
- `--url <url>`: explicit upstream MCP HTTP URL to proxy to in `--stdio` mode.
- `--standalone`: skip discovery/proxy and always run headless in `--stdio` mode.
- `--help` / `--version`.

## Tool Reference

### Diagnostics & Profile
- `app_metadata`: App version, schema version, and capability flags (includes `"mcp"`).
- `system_status`: Probe local toolchain (Node, npm, pnpm, Git, DSH, Cargo, PowerShell, Bash, container runtime).
- `database_info`: Paths to the local JSON config store directory.
- `benchmark_profile_inspect`: Inspect a DSH home directory (credentials, profile, model, provider, enabled plugins, Desktop CLI path).
- `plugin_diagnostics`: Inspect configured local plugin source trees (`dsh-ops`, `dsh-live-compact`).
- `plugin_build_install`: Build and install a configured plugin (`pluginId`: `dsh-ops` or `dsh-live-compact`).
- `swebench_diagnostics`: Check container runtime, Python venv, packages, sample dataset, and cached repos for SWE-bench.
- `swebench_quick_setup`: Set up the SWE-bench Python environment / sample dataset.

### Settings & Presets
- `settings_get` / `settings_set`: Read or partially update app settings (`theme`, `dshInstallDir`, `dshOpsSourceDir`, `dshLiveCompactSourceDir`).
- `benchmark_settings_get` / `benchmark_settings_set`: Read or partially update benchmark defaults (`sourceHome`, `dshExe`, `runnerPath`, `artifactRoot`, `defaultPreset`, `defaultTimeoutMs`, `retainRuns`).
- `test_preset_list`: List all baseline and custom test presets.
- `test_preset_upsert`: Create or update a custom test preset.
- `test_preset_delete`: Delete a custom test preset by `id`.

### Catalogs
- `benchmark_task_catalog`: List built-in benchmark tasks (`id`, `title`, `prompt`, `checks`, `repeat`, `timeoutMs`).
- `benchmark_dataset_catalog`: List items from a dataset suite (e.g. `swebench`) and optional `dataPath`.

### Run Lifecycle & Wait
- `benchmark_run_start`: Start a benchmark run (`tasks`, optional `suite`, `datasetPath`, `swebenchDataset`, `swebenchPython`, `noGrade`, `preset`, `sourceHome`, `timeoutMs`, `minimize`, `concurrency`, `retries`). Returns `{ runId }`.
- `benchmark_run_list`: List runs (optional `status`, `limit`, `offset`).
- `benchmark_run_get`: Get run metadata, task statuses/results, and recent events by `runId`.
- `benchmark_run_wait`: Poll `benchmark_run_get` until `run.status !== "running"` or `timeoutSec` expires (default `600`, max `3600`; `pollIntervalMs` default `2000`, min `500`). Returns `{ completed, timedOut, detail }`.
- `benchmark_run_cancel`: Cancel a running benchmark by `runId`.
- `benchmark_task_cancel`: Cancel a single task inside a run (`runId`, `taskId`).
- `benchmark_task_rerun`: Rerun a failed or cancelled task in place (`runId`, `taskId`).
- `benchmark_run_delete`: Delete a finished run and its artifacts (`runId`).

### Artifacts & Reporting
- `benchmark_run_events`: Paginate `events.ndjson` lines (`runId`, optional `offset`, `limit`).
- `benchmark_artifact_read`: Read task artifact (`runId`, `taskId`, `kind`: `transcript` | `result` | `answer`, optional `path`, `maxBytes`).
- `benchmark_export_session`: Mirror a finished run's sessions into a normal DSH home (`runId`, optional `targetHome`).
- `benchmark_performance`: Aggregate pass rates, average elapsed time, and average tokens across finished runs.

## Resources

- `dsh-benchmark://status` — current `system_status` JSON
- `dsh-benchmark://presets` — current `test_preset_list` JSON
- `dsh-benchmark://tasks` — current `benchmark_task_catalog` JSON
- `dsh-benchmark://runs` — recent `benchmark_run_list` JSON
- `dsh-benchmark://performance` — current `benchmark_performance` JSON
- `dsh-benchmark://skill` — this `SKILL.md` document

## Recommended End-to-End Loop

1. Check readiness: `system_status` and `benchmark_profile_inspect`.
2. Optional plugin setup: `plugin_diagnostics`, then `plugin_build_install` if needed.
3. Inspect or create preset: `test_preset_list` (or `test_preset_upsert`).
4. Discover tasks: `benchmark_task_catalog` (or `benchmark_dataset_catalog` for `swebench`).
5. Launch run: `benchmark_run_start` -> capture `runId`.
6. Wait for completion: `benchmark_run_wait` with `{ runId }`.
7. Inspect results & artifacts: `benchmark_run_get`, `benchmark_artifact_read`, `benchmark_performance`.
8. Optionally mirror sessions: `benchmark_export_session`.

## Operational Constraints

- Only **one** benchmark run may be active at a time (`benchmark_run_start` rejects concurrent runs).
- `concurrency` must be in `1..=3` (default: `1`).
- `retries` must be in `0..=3` (default: `3`).
- Built-in tasks default to a `60s` (`60000ms`) per-task timeout and auto-retry on timeout or failure.
- Baseline seeded presets (`isDefault: true`, e.g., `DSH 默认`, `DSH（PTC）`) cannot be deleted or renamed.
- On `benchmark_run_cancel` / `benchmark_task_cancel`, wait briefly or poll `benchmark_run_wait` before starting a new run.
