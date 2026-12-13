# 基准运行集成方案：Tauri 项目 ↔ DeepSeek Harness 桌面端

> 状态：方案稿 + 实施记录（2026-12-13）  
> 范围：如何从当前 dsh-benchmark 桌面应用发起、取消、保存、查看针对已安装 DeepSeek Harness 桌面端的基准运行  
> 现状：P0/P1/P2 已实现；Session 导出、事件分页、pass@N 聚合已落地（2026-12-13）；P3 runner 发布形态与 P4 A/B 对比未完成。任务格式与 runner 参数/事件/产物见 [`BENCHMARK_TASKS.md`](./BENCHMARK_TASKS.md)。  
> 前置阅读：[架构](architecture.md) · [桌面端可行性](BENCHMARK_FEASIBILITY.md) · [开发与排障](DEVELOPMENT.md)

---

## 1. 结论

- **不把 DeepSeek Harness 的 UI 嵌进 Tauri，也不由 Tauri 直接操作它的 DOM。**
- 继续把 `tools/bench/run.ts` 作为受控 sidecar：它负责隔离 `DSH_HOME`、播种 workspace、CDP 驱动、session `turn/end` 等待、`bench/src/verify.ts` 判卷、停 app 和清理凭证。
- Tauri 负责：发起/取消、进程管理、配置文件元数据、产物目录、实时事件、结果 UI。
- 项目自己的 Runs 页面是结果的主存储/主视图；DSH Session 列表是**可选导出**，不是默认路径。

---

## 2. 目标与非目标

### 目标

1. 在 dsh-benchmark 桌面应用里选择任务、agent preset 和 DSH profile，发起一次 benchmark run。
2. 实时看到每个任务的阶段、耗时和结果；可取消。
3. 运行结束后：
   - 元数据写入项目配置文件；
   - 原始产物（summary、每个 task 的 result、transcript、workspace、隔离 session）落在 app data 目录；
   - 应用重启后仍能查看历史运行和明细。
4. 单品任务和全量六任务都支持；后续支持 A/B 对比。
5. 默认不修改用户常用 `~/.dsh`；benchmark 使用隔离 home。
6. 默认最小化 DSH 窗口、不抢前台；取消/退出时清理 runner 和 DSH 进程。

### 非目标

- 不在 Tauri 内直接实现 CDP/选择器/会话解码的第二套驱动。
- 不把 zstd session 或大日志整块写进配置文件。
- 不在浏览器 memory host 里运行 benchmark（需要 Tauri 桌面宿主）。
- 不支持 Linux/macOS 的 DeepSeek Harness 桌面端；这些平台显示“不可用”。DSH 桌面端目前是 Windows 安装版。
- 不默认把 benchmark session 自动写进用户 `~/.dsh` 的 Session 列表。

---

## 3. 当前基础

| 已有 | 位置 | 状态 |
|---|---|---|
| 六个确定性任务、夹具、判卷 | `bench/` | 32 项测试通过 |
| 桌面端 runner：隔离 home、workspace、CDP、session 判卷 | `tools/bench/run.ts` + `desktop.ts`/`session.ts`/`home.ts` | `csv-sum`、`config-hunt`（OPS）实跑通过 |
| 窗口最小化、pid 级窗口控制 | `tools/bench/desktop.ts` | `min-test` 以最小化窗口跑通 |
| 镜像 session 到 DSH Session 列表 | `tools/bench/mirror.ts` | 临时 home 验证通过；已手动镜像一次 |
| Tauri RPC/配置文件/React | `apps/desktop`、`crates/*`、`packages/*` | runner supervisor 已抽成 `crates/bench-runner`（见 §3.1）|

当前 runner 里还需要补的协议：产物根目录、run id、结构化事件、transcript、信号处理、control 文件。详见 §5。

### 3.1 实现进度（2026-11-21）

已落地 MVP：

- P0 runner：`--root` / `--run-id` / `--events`、`events.ndjson`、`control.json`、`transcript.json`、SIGINT/SIGTERM 取消和清理；`config-hunt` 实跑 PASS。
- P1/P2 垂直切片：新增 `0005_benchmark_runs.sql`、`app-core` 的 run/task 持久化、`app-commands` 的 start/list/get/cancel/delete、Tauri host 的 spawn/stop、”测试运行“页面（历史、发起、实时事件轮询、详情、取消）。
- 端到端实跑：从 dsh-benchmark 的“测试运行”页选择 `config-hunt` + `OPS (PTC)`，run 完成，UI 显示 PASS、72.3K tok、1 轮 / 4 步、`fileEquals answer.txt`；配置文件与 app data 产物均落盘。

本轮补齐（2026-11-21 晚；`cargo test --workspace` 与 `npm run bench:test`（32 项）全绿）：

- `crates/bench-runner` 独立 crate（不依赖 Tauri）：解析 runner/Node 路径、spawn、tail `events.ndjson` 回调、Windows Job Object 取消（GUI 起的 Node 收不到真 SIGTERM，取消=杀整个 job 树 → 退出后跑 `stop.ts` 兜底 → 删隔离 home 凭证）、产物目录删除安全校验。测试用 fake runner 脚本：事件顺序（含半行容错）、取消杀树并清理、越界路径拒绝删除。
- Tauri host：supervisor 事件 → `app.emit("bench://event")`；关闭主窗口时对进行中的 run 先取消并 `prevent_close`，清理完成后继续关闭。
- 新 RPC：`benchmark_artifact_read`（白名单 kind：`transcript`/`result`/`answer`，task 必须属于该 run，`maxBytes` 截断，越界路径拒绝）与 `benchmark_run_open_directory`；类型由 ts-rs 生成（`npm run bindings`），UI 详情页新增 transcript/文件预览（按需加载）和“打开目录”按钮，删除记录现在会同时删除 app data 内的产物目录。
- runner `--transcript <file>`：把各任务 `transcript.json` 合并写到指定路径；协议模块 `tools/bench/protocol.ts` 抽出事件 writer/control 文件/合并 transcript，新增 node 测试 `tools/bench/test/protocol.test.ts`。

与方案稿的偏差（有意收敛的 MVP）：

- events 用整行 `appendFileSync` 追加（单次 write 写完整行，读侧对半行容错）；没有采用方案稿最初建议的逐事件“临时文件 + rename”，原因见 §5.1。
- UI 已订阅 `bench://event`（推送为主），轮询间隔降为 5 s 兜底；事件推送与取消的端到端行为只有单元测试断言，UI 端到端待 `tauri:dev` + 真实 DSH 复测。
- 已落地（2026-12-13）：DSH Session 导出 RPC（`benchmark_export_session`，复用 `tools/bench/mirror.ts`）、事件分页读取（`benchmark_run_events`；`events.ndjson` 仍是事实源）、`repeat` 执行语义（runner attempts + 聚合 + UI pass@N）。仍未做：P3 Node 发布形态与 profile/plugin 变体、P4 A/B 对比。

本轮补齐（2026-11-21 第三轮）：

- `0006_bench_settings.sql`：`bench_settings` 单行配置（source home、DSH exe、runner 脚本、产物根目录、默认 preset/timeout、`retain_runs`）+ `bench_runs.artifact_root`（每个 run 记录自己的根，删除/保留按根校验）。
- 新 RPC：`benchmark_settings_get/set`、`benchmark_task_catalog`（直接读 `bench/tasks/*.task.json`，前端不再硬编码）、`benchmark_profile_inspect`（凭据、profile 文件哈希、从 patch 解析 provider/model/selected preset）。发起面板使用目录数据、持久化默认值、费用确认；运行设置区可编辑并保存。
- 启动前 preflight（在创建 DB 行之前）：Node ≥ 22.6（原生 TS）、runner 脚本、`tools/spikes/stop.ts`、source home 存在且含 `.credentials.yaml`、配置的 DSH exe 存在。`benchmark_run_list` 支持 `status/limit/offset`。
- 运行结束按 `retain_runs` 清理最旧的已完成 run（产物先删、行后删）；`RunEvent::ExitRequested` 与关窗路径都会先取消运行，清理完成后退出。
- 真实 CLI 单任务验证（`csv-sum` + `OPS (PTC)`）：PASS，19.0 s，71,433 tok；`events.ndjson` 8 行、合并 transcript 8 条、`stop.json` 无本 run 残留进程、隔离 home 无凭证。见附录。
- 验证命令：`cargo test -p app-core -p app-commands -p bench-runner -p app-rpc-schema --jobs 1`（30 项）与 `npm run bench:test`（32 项）全绿，`npm run typecheck`、`npm run build`、`cargo check -p dsh-benchmark` 通过；本机 `cargo test --workspace` 的 Tauri 测试二进制因页面文件不足未能链接（环境限制，非编译错误）。

浏览器 memory host 冒烟：页面提示“仅 Tauri 桌面端可用”，行为符合预期。

---

## 4. 总体架构

```mermaid
flowchart LR
  UI["React 运行页"] -->|platform.rpc| RPC["Tauri rpc router"]
  RPC --> SVC["app-commands: BenchmarkService"]
  SVC --> DB[("JSON 配置文件<br/>bench-runs/<run-id>.json")]
  SVC --> SUP["crates/bench-runner<br/>进程/Job 管理"]
  SUP --> NODE["tools/bench/run.ts"]
  NODE --> DSH["DeepSeek Harness 桌面端<br/>隔离 DSH_HOME + userData"]
  NODE --> ART["app data run 目录<br/>summary / result / transcript / session"]
  ART --> SVC
  SVC -->|bench://event| UI
```

职责边界：

1. `tools/bench/run.ts` 是唯一知道 DSH UI/CDP/选择器细节的组件。
2. `crates/bench-runner` 是唯一知道进程树、超时、Job Object 的组件；不依赖 Tauri。
3. `app-commands` 编排：校验参数、创建 run、调用 supervisor、写 DB、发事件。
4. `app-core` 只做迁移/查询，不启动进程，不知道 DSH。
5. UI 只通过 RPC 和事件工作，不直接读文件系统，不 import `@tauri-apps/*`。

---

## 5. Runner 契约（已实现）

### 5.1 CLI

`tools/bench/run.ts` 已支持：

```text
--tasks <ids>           逗号分隔；默认全量
--name <sweep>          产物目录名
--run-id <id>           --name 的别名；App 用来对齐 DB 行和目录
--root <dir>            产物根；默认 target/bench-desktop
--events <file>         NDJSON 事件；默认 <sweep>/events.ndjson
--transcript <file>     合并后的 transcript 输出
--port <n>              CDP 端口，默认 9240
--preset <label>        每个任务前选择 agent preset
--timeout <sec>         单任务超时覆盖
--source-home <dir>     凭据来源 DSH_HOME
--exe <path>            桌面端可执行文件
--focus / --no-minimize / --no-stop / --keep-credentials
--json
```

完整参数、事件字段和产物目录见 [`BENCHMARK_TASKS.md`](./BENCHMARK_TASKS.md) 第 7–8 节。

约束与实现：

- App 永远不用 shell；Rust supervisor 用 `std::process::Command` 参数数组。
- 事件写侧是 `appendFileSync` 单次写入完整行；读侧只消费带换行的完整行，并把半行留到下一次。没有采用“临时文件 + rename”，因为单写者 + 行边界已足够，读侧也有半行容错。
- `--transcript` 从 `session.v4.jsonl.zstd` 多 frame 解帧后生成，不修改原始 session。
- 失败也写 `summary.json`；`finish_benchmark_run` 找不到摘要时把 run 标 `failed` 并记录 `runner.log` 尾部。

### 5.2 事件

实际事件（每行一个 JSON，`seq` 单调递增）：

```json
{"seq":1,"at":"2026-11-21T10:00:00.000Z","kind":"run_start","runId":"...","taskIds":["csv-sum"]}
{"seq":2,"at":"...","kind":"task_start","taskId":"csv-sum","workspace":"..."}
{"seq":3,"at":"...","kind":"session_created","taskId":"csv-sum","sessionId":"...","cwd":"..."}
{"seq":4,"at":"...","kind":"prompt_sent","taskId":"csv-sum"}
{"seq":5,"at":"...","kind":"turn_end","taskId":"csv-sum","completed":true,"timedOut":false,"aborted":false,"reason":"completed"}
{"seq":6,"at":"...","kind":"verify","taskId":"csv-sum","passed":true}
{"seq":7,"at":"...","kind":"task_end","taskId":"csv-sum","ok":true,"cancelled":false,"tokens":17400}
{"seq":8,"at":"...","kind":"run_end","ok":true,"passed":1,"failed":0,"cancelled":false,"error":null}
```

另有 `cancel_requested`、`task_error`、`error`。事件只用于进度；最终以 `result.json` / `summary.json` 为准。事件读侧（Rust）不依赖人类可读 stdout。

### 5.3 取消与清理

- `run.ts` 捕获 `SIGINT` / `SIGTERM`：写 `cancel_requested` → abort 当前任务 → `clickStop` → `finally` 里 `stopDesktop`、删除隔离 home 的 `.credentials.yaml` / `.anonymous-user-id`、删除 profile 链接/scratch/userData、写 partial `summary.json`。
- `control.json` 在启动前写：

```json
{
  "runId": "...",
  "runHome": "...",
  "userData": "...",
  "cdpPort": 9240,
  "eventsPath": ".../events.ndjson",
  "spikeMeta": ".../spike/desktop/meta.json"
}
```

- Tauri 取消：GUI 启动的 Node 收不到真实 SIGTERM，所以 supervisor 把 runner 进程树挂到 Windows Job Object，取消标志置位后 `TerminateJobObject` 杀整棵树；runner 退出后由 supervisor 跑 `stop.ts` 兜底并删除隔离 home 凭据。
- App 关窗/退出：`CloseRequested`/`ExitRequested` 先取消所有 run，等 supervisor 清空后再真正关闭/退出。

---

## 6. 数据与存储

### 6.1 配置文件

基准元数据保存在用户主目录 `~/.dsh-benchmark/` 下的 JSON 文件里：

| 文件 | 作用 | 关键字段 |
|---|---|---|
| `bench-runs/<run-id>.json` | 一次 sweep | `id`、`status`、`task_ids`、`preset`、`source_home`、`model`、`provider`、`app_version`、`dsh_build`、`profile_patch_sha`、`profile_cordis_sha`、`started_at`、`finished_at`、`elapsed_ms`、`total_tasks`、`passed`、`failed`、`cancelled`、`artifact_dir`、`artifact_root`、`summary_json`、`runner_pid`、`error`、`tasks` |
| run 文档的 `tasks[]` | 每任务判卷 | `run_id`、`task_id`、`title`、`prompt`、`workspace`、`workspace_title`、`fixture_sha256`、`transcript_path`、`completed`、`timed_out`、`cancelled`、`workspace_cwd_matches`、`ok`、`elapsed_ms`、`input_tokens`、`output_tokens`、`cache_read_tokens`、`total_tokens`、`turns`、`steps`、`tool_calls`、`model`、`provider`、`preset`、`session_path`、`session_cwd`、`verify`、`error`、`started_at`、`finished_at` |
| `bench-settings.json` | 运行设置 | `source_home`、`dsh_exe`、`runner_path`、`artifact_root`、`default_preset`、`default_timeout_ms`、`retain_runs` |

约定：

- task 条目的 `verify` 直接保存 runner 的 `{passed, checks}`。
- task 条目没有单独的 `status` 字段；状态由 `ok`、`completed`、`timed_out`、`cancelled` 组合表达。
- 大字段（session、原始日志、transcript 全文）只存路径。
- **事件归档未实现**；事件只落 `events.ndjson`，`benchmark_run_get` 回读最后 200 行。
- `bench-settings.json` 是单个文档；不要把凭据写进去，`source_home` 只存路径。

### 6.2 产物目录

```text
<app_data>/bench/runs/<run-id>/
  summary.json
  events.ndjson
  control.json
  cdp.ndjson
  runner.log                 # App supervisor 启动时才有
  tasks/<task-id>/result.json
  tasks/<task-id>/transcript.json
  workspaces/<task-id>/
  home/
    sessions/...
    storages/workspace.json
    profiles/desktop/...
  userdata/
  spike/desktop/{meta,stdout,stderr,stop,cdp-targets,cdp-version,procs}.json|log
  spike/desktop/screenshots/
```

`home` 里的 session 是隔离 DSH 的原始证据；`.credentials.yaml`、`.anonymous-user-id`、profile `node_modules` 链接、plugin scratch 和 `userdata` 在默认 run 结束后删除（`--no-stop` 会保留后三项）。Tauri 的“打开目录”按钮只打开该 run 的 `artifact_dir`；删除/保留会校验它位于 `artifact_root` 下。

### 6.3 RPC 命令

| 命令 | 入参 | 返回 |
|---|---|---|
| `benchmark_run_start` | taskIds、preset、sourceHome、timeoutMs、minimize | runId |
| `benchmark_run_list` | status/limit/offset | BenchmarkRun[] |
| `benchmark_run_get` | runId | run + tasks + 最近 200 行事件 |
| `benchmark_run_cancel` | runId | null |
| `benchmark_run_delete` | runId | null |
| `benchmark_artifact_read` | runId、taskId、kind、path?、maxBytes? | text + truncated（kind 只允许 answer/result/transcript） |
| `benchmark_run_open_directory` | runId | null |
| `benchmark_task_catalog` | — | 任务 id/title/prompt/check 概要/repeat/timeoutMs |
| `benchmark_settings_get` / `benchmark_settings_set` | — | 设置 |
| `benchmark_profile_inspect` | sourceHome? | model/provider/profile 摘要 |
| `benchmark_export_session` | runId、targetHome? | `BenchmarkExportSessionRes`（镜像结果） |
| `benchmark_run_events` | runId、offset?、limit? | `BenchmarkRunEventsRes`（total + 分页事件行） |
| `benchmark_performance` | — | 任务级通过率 / 平均耗时 / token 聚合 |

所有命令必须进入 `crates/common/rpc-schema`，类型由 `ts-rs` 生成；不允许 UI 直接访问配置文件或文件系统。

---

## 7. Rust 组件

### `crates/bench-runner`（已实现，不依赖 Tauri）

- 定位仓库根、Node、runner 与 `tools/spikes/stop.ts`；可用 `DSH_BENCH_REPO_ROOT` / `DSH_BENCH_NODE` / `DSH_BENCH_RUNNER` 覆盖。
- 启动 `node tools/bench/run.ts ...`，stdout/stderr 追加到 `<run>/runner.log`。
- tail `events.ndjson`：按字节偏移只回调完整 JSON 行；文件截断时重置偏移。
- Windows Job Object：run 进程 + 其后代一起取消；非 Windows 直接返回不可用。
- 超时：每 task 的 timeout 由 runner 负责；supervisor 没有额外总超时。
- 取消：设置取消标志 → `TerminateJobObject` 杀树 → 等子进程退出 → 若 `spike/desktop/meta.json` 存在则跑 `stop.ts` 兜底 → 删除隔离 home 凭据。
- 产物删除：`delete_artifacts(root, run_dir)` 规范化后拒绝 root 之外或 root 本身；目录已不存在视为成功。
- 测试：fake runner 脚本（发事件含半行、正常退出、挂起被取消），断言回调顺序、退出码、清理和越界删除拒绝。DB 状态由 Tauri 的 `on_exit` 回调处理，不在 crate 内断言。

### `app-commands`

- Benchmark 用例：start/list/get/cancel/delete/settings/catalog/profile inspect/artifact read。
- 启动前 preflight：runner、`stop.ts`、source home + `.credentials.yaml`、可选 DSH exe、Node ≥ 22.6。
- 同一时间只允许一个 `running`；创建 DB 行在 preflight 之后，启动失败会把行标 `failed`。
- 状态机：创建即 `running → completed | failed | cancelled`；重启时遗留 `running` 标 `failed`，没有 `queued` 状态。
- 通过 `Host` trait 调 supervisor 和 DB；`app-core`/`app-commands` 不 import `tauri`。

### `apps/desktop/src-tauri`

- 接入现有唯一 `rpc` router。
- supervisor 事件 → `app.emit("bench://event", payload)`。
- 子进程退出 → 导入 `summary.json`、按 `retain_runs` 清理、发事件。
- `CloseRequested` / `ExitRequested` 取消进行中的 run，等 supervisor 清空后关闭/退出。
- Tauri command `pick_directory` 使用 Rust 侧 `tauri-plugin-dialog`。

---

## 8. 前端

“测试运行”页（`apps/desktop/src/BenchmarksPage.tsx`）是现有实现，不是计划：

1. **运行历史 / 左侧列表**
   - 每条 run 显示状态、任务、preset、时间、通过/失败；选中后加载详情。
   - 操作：取消、删除、打开目录。

2. **发起运行**
   - 任务多选来自 `benchmark_task_catalog`，显示 id/title；默认全选。
   - preset：`OPS (PTC)`、`PTC 模式`、默认当前 seat；也接受已保存的自定义值。
   - source DSH home；可点“检测 profile”显示 `exists`、凭据、provider/model/preset。
   - 单任务超时、窗口最小化、真实模型费用确认。
   - 默认值来自 `benchmark_settings_get`；浏览器宿主显示“仅 Tauri 桌面端可用”。

3. **运行设置**
   - 默认 DSH_HOME、默认 preset、默认超时、保留运行记录数（0 = 不清理）。
   - 高级路径：DSH exe、runner 脚本、产物根；保存前校验绝对路径。
   - 保存到 `bench_settings`；新发起的 run 才使用。

4. **运行详情**
   - 实时事件流/任务状态；5 秒轮询兜底。
   - 每任务：PASS/FAIL、checks 明细、tokens（input/output/cache）、turns/steps/tool calls、model/preset、session cwd、workspace、fixture SHA。
   - answer 与 transcript 按需预览（`benchmark_artifact_read`，可截断）。
   - 失败时显示具体 check detail，不只显示 FAIL；“打开产物目录”。
   - “导出到 DSH Session 列表”已落地：`benchmark_export_session`（2026-12-13）；需先关闭桌面端。

`packages/platform`：

- `listen<T>(event, handler)` 是通用订阅；Tauri adapter 用 `@tauri-apps/api/event`，memory host 只维护本地监听者。
- `capabilities.benchmark` 在 Tauri 为 true、memory 为 false；页面据此禁用并显示说明。
- 历史用 `benchmark_run_list`；`bench://event` 推送触发详情刷新，5 秒轮询兜底。

---

## 9. 与 DSH Session 列表

- 默认：结果只在项目 Runs 页面展示；不写用户 `~/.dsh`。
- 可选导出：复用 `tools/bench/mirror.ts`。
  - 先检测 DSH 是否在运行；运行中拒绝或明确警告。
  - 备份 `~/.dsh/storages/workspace.json`。
  - 复制 session + `session_projcache`，合并 workspace 行。
  - 提示用户重启 DSH；workspace 路径仍指向 run 产物目录，清理产物前要提示。
- 自动导出不做默认，避免和用户正在使用的 DSH 抢 workspace store。

---

## 10. 实施阶段

| 阶段 | 范围 | 验收 | 状态 |
|---|---|---|---|
| P0 | runner：`--root`/`--run-id`/`--events`/`--transcript`、信号、`control.json` | `csv-sum --events` 跑通；取消后无凭证/进程残留 | **已完成**（2026-11-21） |
| P1 | `bench-runner` + `app-core` 迁移 + schema/RPC + `BenchmarkService` | RPC 启动/查询/取消；重启后历史可查；无 Tauri 依赖越界 | **已完成** |
| P2 | React 运行历史/发起/实时/详情/设置 | UI 发起 `csv-sum`，看到 PASS/token/checks；刷新/重启仍在 | **已完成**；推送订阅仍缺真实 UI 回归 |
| P3 | Node 发布形态、DSH Session 导出、profile/plugin 变体 | 非开发机可运行；导出可选；插件开关由 profile 变体控制 | **部分完成**：Session 导出已落地（2026-12-13）；发布形态与 profile/plugin 变体未做 |
| P4 | A/B 对比、批处理、导出 CSV | 两次 run 的通过率/耗时/token 对比 | **未开始** |

P0–P2 的垂直切片已经跑通；P3 部分落地（Session 导出），P4 仍是后续工作。PR 切分是当时的实施顺序，不代表当前状态。

### PR 切分

1. **PR1**：runner 协议 + 测试（不碰 Tauri）。
2. **PR2**：`bench-runner` crate + 迁移 + `app-core` 查询 + 测试。
3. **PR3**：schema/RPC + `BenchmarkService` + 测试。
4. **PR4**：运行历史 + 发起 UI + 事件订阅。
5. **PR5**：详情/取消/设置/打开目录。
6. **PR6**：导出 DSH Session + profile 变体 + 打包。

每 PR 保持现有仓库约束：单文件 < 1000 行、每个新行为有断言、不把进程管理塞进 `app-core`。

---

## 11. 验收清单

- [x] App 里选择 `csv-sum` + `OPS (PTC)`，点击开始；DSH 窗口不抢前台（默认最小化）。—— 附录 `config-hunt`/`min-test` 实跑记录。
- [~] 运行历史出现 running，实时事件能更新任务状态。—— 轮询实测通过；`bench://event` 推送已接但只有单元测试断言，待 `tauri:dev` 实跑复测。
- [~] 完成后详情显示 PASS、`answer.txt` 内容、checks、tokens、turn/steps、session 路径。—— checks/tokens/turn/steps/session 路径实测；`answer.txt` 内容预览为本轮新增，待实跑确认。
- [~] App 重启后历史仍在；产物目录可打开。—— 重启标 failed 路径有测试；“打开目录”按钮 + RPC 已接，待实跑。
- [~] 取消运行后 runner、DSH、Job Object 无残留；隔离 home 无凭证。—— Job Object 取消与清理由 fake-runner 测试断言；端到端取消待实跑。
- [x] 运行前后用户 `~/.dsh` 不被修改；导出 Session 只在显式操作时发生。—— 隔离 home 实跑；导出 RPC 尚未实现，天然只在显式操作时发生。
- [x] 失败任务显示具体 check，而不是只显示 FAIL。
- [x] 浏览器 memory host 下页面明确不可用。—— 本轮冒烟通过。
- [x] 运行设置、任务目录、profile 检测为 RPC 驱动。—— `benchmark_settings_get/set`、`benchmark_task_catalog`、`benchmark_profile_inspect` 已有单元测试；前端 `npm run typecheck` 通过。
- [x] 启动前 preflight 在无 Node/runner/凭据/exe 时拒绝创建 run。—— `bench-runner` preflight 测试 + `app-commands` 启动路径代码。
- [x] `retain_runs` 清理只保留最近的已完成 run，并跳过 running。—— `benchmark_runs_to_prune` 测试。
- [ ] 运行期间无 `~/.dsh` 双实例 `Input.insertText` 问题。—— 未专门验证；本轮真实 run 的 `stop.json` 显示本 run 无残留进程、CDP 端口已关闭，但机器上同时存在其他 DSH 实例。

---

## 12. 风险与决策

| 风险/决策 | 说明 | 建议 |
|---|---|---|
| Node 发布形态 | runner 依赖 Node ≥ 22.6 原生 TS；22.6–22.17 需开启 `--experimental-strip-types`；打包 Tauri 不能假设系统有 Node | 先按开发机 Node 24；正式分发再选 Node SEA/Bun 单文件或 Rust 重写 |
| `repeat` 未执行 | 任务 schema 有 1–100，runner 只跑一次 | 要做 pass@N 时先补 runner 循环和结果聚合；当前文档明确标为限制 |
| 事件归档缺失 | `bench_run_events` 未建表；详情只回读最后 200 行 | 需要历史完整事件时加表，或继续直接读 `events.ndjson` |
| DSH 选择器/会话 schema | role/aria 选择器和 session v4/v7 缓存不是稳定 API | 记录 app 版本/commit/profile hash；选择器失败要有诊断 artifact |
| 双实例/凭证 | 共用 `~/.dsh` 会导致 `Input.insertText` 不落 DOM | 继续隔离 DSH_HOME + userData；只复制必要凭证并清理 |
| 取消残留 | runner 被强杀时 DSH 可能残留 | 控制文件 + Job Object + `stop.ts` 兜底 |
| 镜像冲突 | 写用户 `~/.dsh` 时 DSH 打开会回写 | 手动导出 + 关闭检测 + 备份 + 重启提示 |
| 成本 | 全量是真实模型调用 | 单任务冒烟优先；每次运行显示 timeout/费用提示 |
| 产物增长 | session/日志可能很大 | DB 只存路径；保留 N 次；删除 run 同时删目录 |
| TestPresets 与 DSH profile | 页面只存储预设，不驱动 DSH；基准运行使用 source home + UI preset label | 不要把 TestPresets 当成 profile 生成器；P3 再做 profile/plugin 变体 |

## 13. 待确认

1. 发布形态是否要求“非开发机免 Node”？  
   建议：否，先内部/开发机用系统 Node 24；要分发再打包。
2. 结果主视图是否只放项目内，DSH Session 列表按需导出？  
   建议：是，避免自动写用户 home 和重启冲突。
3. 是否第一阶段就接插件开关/profile 变体？  
   建议：先不做，P3 用独立 `bench_profiles`（source home + patch/switch）实现。

---

## 附录：当前实跑证据

- `config-hunt`（OPS）：PASS，19.2 s，72,520 total tokens（input 2,204 / output 428 / cache 69,888），preset `ops-ptc`，model `deepseek-v4-1-flash-261017`，session cwd 与 workspace 一致。
- `min-test`（默认最小化窗口）：PASS，16.9 s，72,052 tokens，stop clean。
- `verify-csv`（CLI `--events` / `--transcript` 协议验证）：PASS，19.0 s，71,433 tokens；`events.ndjson` 8 行、transcript 8 条、`stop.json` 无残留、隔离 home 无凭证。产物：`target/bench-e2e/verify-csv/`。
- 产物：`target/bench-desktop/ops-config-r2/`、`target/bench-desktop/min-test/`。
- 已手动镜像一次 `ops-config-r2` 到 `~/.dsh`；正常流程应改为项目内查看 + 显式导出。
