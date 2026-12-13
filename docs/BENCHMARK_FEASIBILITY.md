# DSH 桌面端基准测试可行性结论

> 状态：结论稿（2026-11-14）  
> 范围：用 DeepSeek Harness 桌面端跑测试任务并采集日志是否可行；不含实现  
> 依据：本机安装的 DeepSeek Harness `0.2.2-rc.3`（`D:\Software\DeepSeek Harness\DeepSeek Harness.exe`）；npm 全局 `dsh` 仍为 `0.2.2-rc.1`；`~/.dsh` 运行数据、本仓库当前代码  
> 后续集成方案：[BENCHMARK_APP_INTEGRATION.md](BENCHMARK_APP_INTEGRATION.md)  
> **实施状态（2026-11-22）**：本文第 4 节“当前仓库差距”是 2026-11-14 的可行性快照，已被实施超越。当前执行器不是 headless，而是 `tools/bench/run.ts` 通过 CDP 驱动已安装桌面端；P0–P2 已落地。现状见 [architecture.md](architecture.md) 与 [BENCHMARK_TASKS.md](BENCHMARK_TASKS.md)。第 2.5 节“headless 不支持 agent preset”的结论仍然成立。

---

## 1. 结论

**可行。最佳路线不是操作桌面 UI，而是用桌面端自带的 `dsh` CLI 以 headless 模式跑任务，从 stdout NDJSON 和 `$DSH_HOME` 采集日志。**

理由：

1. 桌面端内置的 `dsh` 已经是 `0.2.2-rc.3`，PATH 上的 `dsh` 也解析到它；`headless` 明确支持机器可读的 run events。npm 全局安装仍是 `0.2.2-rc.1`，脚本不能走绝对路径的 npm shim。
2. 现有测试预设（agent 模式 / 权限 / 终端）能一一映射到 profile patch，`~/.dsh/profiles/bench-base` 已经是这套配置。
3. 日志已有落盘事实源：session JSONL、启动失败日志、桌面崩溃日志、插件操作日志。
4. 历史 session 证明“每 run 一个临时 workspace + headless 任务”已经实际跑过。

其中第 2 条只对 **permission preset** 成立。插件自定义的 **agent preset**（工具/提示词/技能组合，例如 dsh-ops 的 `ops-ptc`）headless 不支持；含 agent preset 的测试必须走 web/desktop surface，详见 2.5。

如果目标是测试桌面壳/原生交互，而不是 agent 能力，则直接用已安装的官方桌面版，按 3.1 的 Desktop 路径走；同样不需要重打包 DSH。

当前短板不在可行性，而在仓库还只有控制面骨架：`test_presets` 存进 SQLite 后没有消费方，Rust 侧没有 runner、没有 run 记录、没有日志采集。

---

## 2. 已验证事实

### 2.0 被测对象与打包边界

- 被测对象就是已安装的官方桌面版：`D:\Software\DeepSeek Harness\DeepSeek Harness.exe`（`0.2.2-rc.3`），**不需要重新构建或打包 DSH**。
- 需要构建/打包的只有测试侧：本仓库的 Tauri harness（本地用 `npm run tauri:dev`，分发/CI 才 `tauri:build`）和 CDP driver sidecar（本地不打包，分发时再固定 Node/Playwright 版本）。
- 只有要测未发布的 DSH 源码改动时，才需要构建 DSH；测官方版不需要。
- 不要修改官方 `app.asar`；配置走 `~/.dsh/profiles/desktop/cordis.patch.yml` 或 UI，日志/产物只读。

### 2.1 桌面端组成

- 桌面端是 Electron 壳：`@deepseek-ai/dsh-desktop` `0.2.2-rc.3`，安装位置 `D:\Software\DeepSeek Harness`。
- 内置 runtime：`resources/runtime/cli/bin/dsh.cmd`，版本 `0.2.2-rc.3`；PATH 上的 `dsh` 目前解析到它。
- npm 全局 `@deepseek-ai/dsh` 仍是 `0.2.2-rc.1`，与桌面 runtime 不一致；脚本必须钉死桌面 runtime 的绝对路径。
- 桌面 profile：`~/.dsh/profiles/desktop`，bundles 为 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `dsh-ops`。
- Electron 主进程 spawn `@deepseek-ai/dsh-desktop-host`，`stdio: [ignore, pipe, pipe, ipc]`：
  - stdout 透传；stderr 只在内存保留最后 64 KB。
  - 只有致命错误写 `%APPDATA%\@deepseek-ai\dsh-desktop\logs\crash-*.log`，最多保留 10 个。
  - 插件操作记录写 `%APPDATA%\@deepseek-ai\dsh-desktop\plugin-operations\operations.jsonl`。

### 2.2 可用的执行面

`dsh --profile headless --help` 已验证支持：

```text
dsh --profile headless [options] [task...]

  --json                     newline-delimited run events to stdout
  --session-id <id>          adopt a persisted Session with this id
  --permission-mode <preset> select a configured permission preset
  --approval-policy <policy> "ask" | "never"
  --add-dir <path>           allow an additional physical absolute directory
```

当前 `dsh --version` 为 `0.2.2-rc.3`；headless 参数集与 rc.1 相同。

launcher 另外支持：

```text
dsh --profile <name> --patch <path>   额外 patch 叠加层（可重复）
dsh --profile <name> --dump-config    输出组合后的 profile 树后退出
```

`--dump-config` 不启动模型，适合作为 run 前的配置证据。

### 2.3 预设与配置的映射

| 预设字段 | 目标配置 | 现有样例 |
|---|---|---|
| `agentMode` = `standard` / `ptc` | `tool-executor-native` / `tool-executor-ptc` 开关 | `bench-base` |
| `permission` = `workspace` / `full` | `sandbox-policy.mode` + `approval.policy` | `bench-base` 为 `danger-full-access` + `never` |
| `terminalVersion` = `powershell5` / `powershell7` | `pwsh-sandbox.pwshPath` | `bench-base` 指向 PowerShell 5.1 |

> `agentMode` 的映射只适用于 `bench-base` 这类直接切工具执行器的组合。插件自定义 agent preset（如 `ops-ptc`）是 `@deepseek-ai/dsh-agent-preset` 声明，必须由 `agent-preset-registry` 挂载；headless 没有该服务。`bench-ops` 虽然带 `dsh-ops`，但没有 registry，dsh-ops 会回退到 `standard`，不能当作 `ops-ptc` 测试。

现有 profile：

| profile | bundles | 用途 |
|---|---|---|
| `bench-base` | base + headless | 无 `dsh-ops` 的 headless bench |
| `bench-ops` | base + headless + `dsh-ops` | 带 ops，但无 registry；不能跑 `ops-ptc` 预设 |
| `ops-ptc` | base + web-app + `dsh-ops` | Web UI 形态；registry + `preset-ops-ptc` 完整 |
| `desktop` | base + web-app + `dsh-ops` + UI patches | 桌面端 |

### 2.4 日志来源

| 日志 | 位置 | 产生条件 | 用途 |
|---|---|---|---|
| run events | `dsh headless --json` 的 stdout | 每次 headless run | 机器判分、实时进度 |
| session transcript | `~/.dsh/sessions/<workspace-key>/<session-id>/session.v4.jsonl.zstd` | 会话持久化 | 完整对话与工具调用复盘 |
| 启动失败 | `~/.dsh/logs/startup-*.log` | 启动失败 | 插件/端口/配置诊断 |
| 桌面崩溃 | `%APPDATA%\@deepseek-ai\dsh-desktop\logs\crash-*.log` | 致命错误 | 桌面 E2E 失败归因 |
| 插件操作 | `%APPDATA%\@deepseek-ai\dsh-desktop\plugin-operations\operations.jsonl` | 插件安装/移除 | 插件状态与版本核对 |

历史证据：`~/.dsh/sessions/--C-Users-...-dsh-ops-bench-api-rename-r1-*--` 每个 run 一个临时 workspace，workspace 路径可从 session header 的 `cwd` 读取。

### 2.5 Headless 不支持 agent preset（含插件自定义预设）

`headless` 只支持 **permission preset**（`--permission-mode`），不支持 **agent preset**。已验证：

1. `dsh --profile headless --dump-config` 的结果中没有任何 `agent-preset` / `agent-preset-registry` 行，只有 `permission-presets` 的配置表。
2. `dsh-base` 不依赖 `dsh-agent-preset` / `dsh-agent-preset-registry`；`agent-preset-registry` 由 `dsh-web-app` 插入，headless bundle 不包含它。
3. `dsh --profile headless --help` 只有 `--json`、`--session-id`、`--permission-mode`、`--approval-policy`、`--add-dir`，没有 agent preset 选择项。
4. headless runner 创建 Agent 时只安装模型选择，不调用 `presets.mount`；web 的 `composeAgent` 才会调用 `presets.mount(agentCtx, resolvedId)`。
5. `--session-id` 恢复会拒绝任何记录了 `agentPreset` 的 session：`runs under agent preset "...", which the one-shot runner does not compose`。
6. `dsh-ops` 的 `presets/ops-ptc.patch.yml` 是 `@deepseek-ai/dsh-agent-preset` 行；其 `cordis.patch.yml` 对 `agent-preset-registry` 的覆盖在没有该行的 profile（官方文档点名 headless）会打印 `patch: entry "agent-preset-registry" not found` 并跳过。dsh-ops 在无 registry 的宿主里还会把模式回退为 `standard`，不是 `ops-ptc`。

结论：要测插件的 agent preset，必须用 **web / desktop** 组合（`dsh-base + dsh-web-app + 插件 bundle`）；`ops-ptc` profile 就是这种组合。自动化可走 web 的 session API（创建请求带 `agentPreset`），或桌面 UI/CDP。headless 只能在 preset 之外测默认组合，不能把 web 下创建的 preset session 用 `--session-id` 续跑。

> `0.2.2-rc.3` 复核：headless 仍无 `agent-preset` 行、无对应 CLI 参数，创建 Agent 仍不 `mount` 预设；web/desktop 仍支持。`dsh --profile ops-ptc --dump-config` 含 `agent-preset-registry`（default/selectedDefault 为 `ops-ptc`）和 `preset-ops-ptc`，`dsh --profile ops-ptc --no-open --port 0` 启动正常。

---

## 3. 三条路径，分开做

| 路径 | 驱动方式 | 日志质量 | 成本 | 适用 |
|---|---|---|---|---|
| 人工跑桌面 + 事后归档 | 人点 UI | session / startup / crash / ops 可读，但无 per-run 关联 | 低 | 今天就能做；先验证判分流程 |
| headless 自动跑 | `dsh headless --json` | NDJSON + session，最适合机器判分 | 中 | **首选但有限制**：默认组合、permission preset；不含 agent preset |
| web/desktop + agent preset | `dsh --profile ops-ptc --no-open` + session API，或桌面 UI | session + HTTP/UI 事件；插件 preset 完整生效 | 中高 | 测插件自定义 agent preset（如 `ops-ptc`） |
| 桌面 UI 自动化 | Electron CDP（`--remote-debugging-port`） | CDP console + session + crash/ops；默认无 per-run host 日志 | 高 | 只测桌面壳、权限弹窗、插件 UI |

**必须分开报告指标。** headless 通过不等于桌面端通过：`desktop` profile 额外加载 `dsh-web-app` 与 `dsh-ops`，默认模型为 `deepseek-v4-1-flash-261017`，且 UI 层有独立配置。拿 headless 结果代替桌面结果，实验条件不成立。

### 3.1 Web 端 vs Desktop 端：难度不同

| 维度 | Web | Desktop |
|---|---|---|
| 被测对象 | `dsh --profile <name>`，无需构建 | 已安装官方版 `rc.3`，直接启动；不需要重打包 DSH |
| 启动 | `dsh --profile <name> --no-open --port 0` | Electron app；安装包/更新器 |
| 驱动 | HTTP API + 浏览器自动化（Playwright） | Electron CDP（需 spike）或 Windows UIA |
| 认证 | 启动 URL 的 token → signed cookie | token 走主进程 IPC；外部只能靠 CDP |
| 日志 | 服务 stdout/stderr + session + 浏览器 console/network | crash / plugin-operations / session；host stdout 不可靠 |
| 配置验证 | `--dump-config` 可用 | 被拒绝：`profile "desktop" is managed exclusively by the Electron application` |
| 并行 | 多进程 + 独立端口/profile | 单实例锁；一个用户会话一个 app |
| 原生 UI | 无法覆盖 | 独占：文件对话框、托盘、菜单、更新、窗口生命周期 |
| CI | 容易（普通 Node + 浏览器） | 需要 Windows GUI runner |
| 难度 | 中 | 中高（E2E）/ 高（全量原生 + 并行） |

结论：两端都可行，但 **Web 明显更容易**，适合 agent 行为、预设、API、批量任务；Desktop 适合壳层验收和原生交互，不建议做高并发/大矩阵。两者共享同一套 `dsh-base` 与 session 日志，但 profile、模型、UI 层不同，指标不能混。

---

## 4. 当前仓库差距

> 以下是 **2026-11-14 可行性阶段** 的差距快照，不是现状。runner、run 表、日志采集、Tauri 运行页已在 2026-11-21 落地；当前缺口见 [architecture.md](architecture.md) 第 12 节。保留此表是为了解释为什么当时先做 runner，而不是把预设表直接当执行器。

| 差距 | 证据 |
|---|---|
| 没有 run 概念 | 迁移只有 `0001_init.sql`、`0002_test_presets.sql`；无 `runs` / `run_events` / `artifacts` |
| 预设没有消费方 | `test_preset_list` / `test_preset_upsert` 只做存取，没有生成配置或启动任务 |
| 没有执行器 | `app-commands` 中唯一的外部进程是环境探针和 `open_database_directory` |
| 没有日志采集 | `env_logger` 只输出到 stderr；`docs/architecture.md` 第 12 节列为缺口 |
| 预设无法证明生效 | 没有 profile/patch 快照，也没有 `--dump-config` 校验 |

---

## 5. 推荐的最小纵向切片

> 这是 **2026-11-14 的 headless 候选方案**。由于 headless 不支持 agent preset，实际实现改为桌面端 UI/CDP runner，见 [BENCHMARK_APP_INTEGRATION.md](BENCHMARK_APP_INTEGRATION.md)。下面的数据模型和流程只保留作决策记录。

```mermaid
flowchart LR
  P[TestPreset] --> G[生成 run patch.yml]
  T[Task] --> R[Runner]
  G --> R
  R -->|"dsh --profile headless --patch --json"| O[stdout NDJSON]
  R --> W[临时 workspace]
  O --> E["runs/[runId]/events.ndjson"]
  R --> Z[session.v4.jsonl.zstd]
  E --> I[SQLite 索引]
  Z --> I
  I --> U[流式日志 / 判分结果]
```

### 5.1 数据模型

```text
runs(
  id, task_id, preset_snapshot_json, patch_hash, profile_name,
  dsh_path, dsh_version, desktop_version, workspace_path,
  started_at, finished_at, exit_code, status
)
run_events(id, run_id, seq, ts, type, payload_json)  -- 可选索引，大 payload 只留摘要
```

原始日志放文件，不进 SQLite，也不进 `model_changes` outbox。

### 5.2 执行流程

1. 生成每次 run 的临时 patch 文件，`--patch` 叠加到 `headless` profile。不要复制整个 profile，避免 `node_modules` 和锁文件。
2. 启动前执行 `--dump-config`，归档到 `runs/<runId>/dump-config.txt` 并记录 hash。
3. 使用**绝对路径** `D:\Software\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd` 调用桌面端内置的 `dsh`，记录路径、版本、hash，避免 PATH 上另一个 `dsh` 抢占。
4. `cwd` 指向独立的临时 workspace；stdout 按字节追加写入 `events.ndjson`，解析后批量写索引。
5. Windows 用 Job Object 绑定进程树，设置硬超时；退出后复制 session 文件，执行任务自带校验。
6. UI 通过现有事件总线流式展示，但**不要按行走 JSON IPC**：按块合并、按偏移量读取文件。

### 5.3 隔离

- `workspace-write`：可以在宿主运行，每个 run 独立 workspace。
- `danger-full-access`：必须放在一次性 VM / Windows Sandbox / 专用低权限账号；不能在开发机上直接跑。
- 桌面 E2E 受单实例和 `~/.dsh/profiles/desktop/lock` 限制，不能并行；headless 可并行，但要独立 workspace。

---

## 6. 风险与对策

| 风险 | 证据 | 对策 |
|---|---|---|
| 端口冲突 | `startup-*.log` 已有 `EACCES 127.0.0.1:7920` | 尽量用 `--port 0`；Web/桌面 run 串行；独立 profile |
| 依赖指向临时 tarball | `bench-ops` 指向 `AppData/Local/Temp/dsh-ops-0.5.2.tgz` | vendor 包、记录 sha256、run 前校验 |
| 两个 `dsh` 版本 | 桌面 runtime `rc.3`；npm 全局仍 `rc.1` | 钉死桌面 runtime 绝对路径 + 版本 + hash |
| session 为多帧 zstd | Node 的解码只返回第一帧（231 B 的 session header） | Rust 侧确认 decoder 支持 concatenated frames；写测试 |
| 日志可能含凭据 | 启动日志自身警告 "may contain configuration or credential values" | 导出前脱敏；不落 `.credentials.yaml` |
| PS5/PS7 编码差异 | PowerShell 输出可能为 UTF-8 或 GBK | 按字节保存，落盘后再探测编码 |
| 预设与实际配置漂移 | 预设只存 SQLite，没人写 profile | 每 run 生成 patch + `--dump-config` + hash |
| headless 与桌面配置不一致 | profile bundles 与默认模型不同 | 固定 profile、model、工具集，并写入 run 元数据 |

---

## 7. 尚未验证（需要 spike）

1. `dsh headless --json` 的事件字段是否覆盖 tool call、审批结果、耗时、token 用量。未实际跑任务，避免消耗 token 与改文件。
2. 安装版 Electron 是否接受 `--remote-debugging-port=9222`。Electron 标准支持，但应用可能过滤启动参数；需一次实机 spike。
3. Rust zstd 解码器对多帧 session 文件的完整读取行为。
4. `--user-data-dir` 与 `DSH_HOME` 能否隔离 Electron/DSH 状态，并支持并行实例。
5. 桌面 renderer 是否有稳定 testid / ARIA role。

---

## 8. 验收标准

第一条纵向切片完成后，至少验证：

- 同一 task + 同一 preset 连续运行 N 次，`runs` 记录完整，`events.ndjson` 非空且可解析。
- `dump-config` 的 patch hash 与 run 记录一致，能证明预设确实生效。
- 超时或强杀后，没有遗留 `dsh` / shell / 子进程。
- 两个 headless run 并行时，workspace、session、日志目录互不覆盖。
- UI 能流式看到 run 进度，结束后能看到判分结果与原始日志路径。

---

## 9. 结论摘要

- **可行**：headless + NDJSON + session 日志的组合已经足够支撑自动判分，但只覆盖默认组合与 permission preset。
- **被测对象现成**：官方安装版 `D:\Software\DeepSeek Harness\DeepSeek Harness.exe` 是 `rc.3`，可直接测；不需要重新打包 DSH。打包只针对 harness 和 CDP sidecar。
- **版本一致性**：npm 全局仍是 `rc.1`，桌面 runtime 是 `rc.3`；所有脚本钉死桌面绝对路径。
- **插件 agent preset 不能走 headless**：`ops-ptc` 这类预设需要 `dsh-web-app` 的 `agent-preset-registry`；headless 不 compose，`--session-id` 也会拒绝 preset session。改用 web/desktop surface。
- **不要先做 GUI 自动化**：桌面 E2E 是另一条产品线，独立指标、独立 adapter。
- **先补 runner**：当前仓库的控制面（Tauri / RPC / SQLite / 事件总线）可以直接复用，缺的是执行、日志、判分三块。
- **先对齐实验条件**：profile、模型、工具集、`dsh` 二进制、任务版本全部固化并记录，否则结果不可复现。
