# dsh-benchmark 当前架构

> 本文记录**已经写进代码**的架构，不是未来规划。  
> 设计动机、取舍和 TODO 见 [`DESKTOP_APP_DESIGN.md`](./DESKTOP_APP_DESIGN.md)；开发/测试/排障见 [`DEVELOPMENT.md`](./DEVELOPMENT.md)；基准任务与 runner 参考见 [`BENCHMARK_TASKS.md`](./BENCHMARK_TASKS.md)。  
> 状态：v0.3，2026-12-13。代码与文档冲突时以代码为准，并在同一个 PR 更新本文。

---

## 1. 目标与边界

dsh-benchmark 是一个跨平台桌面应用骨架，复用的是 Yaak 的**工程结构**，不是 Yaak 的产品功能：

- Tauri 2 桌面壳。
- Rust 领域核心，不依赖 Tauri。
- React + TypeScript 前端。
- 单一 RPC envelope + Rust/TypeScript 类型生成。
- JSON 配置本地事实源 + 模型变更 outbox。
- 规范化前端模型缓存。
- Windows / macOS / Linux 打包配置。

当前 UI 有四个真实页面和两个占位菜单：

```text
概览：system_status 探针（Node/npm/pnpm/git/dsh/cargo）
测试预设：test_presets 的列表、新建、编辑、删除
测试运行：任务目录 → 发起/取消 → 事件/历史/详情 → transcript/answer 预览
设置：配置目录、打开目录、dsh-ops / dsh-live-compact 源码目录
占位：插件诊断、性能测试（菜单项存在，没有渲染页面）
```

`Workspace` / `Entry` 的模型、RPC 命令和 `ModelStore` 仍然存在，但当前菜单没有条目编辑器入口；这条最早期的纵向切片已不再是产品界面。

当前**没有**：HTTP 客户端、Git 同步、插件运行时、CEF、Web/CLI 宿主、多窗口 UI、更新器、代码签名。`docs/DESKTOP_APP_DESIGN.md` 中的这些内容是后续可选方向，不是现状。基准运行只支持 Windows；supervisor 用 Job Object 取消进程树，Linux/macOS 的 stub 会返回不可用。

---

## 2. 技术栈

| 层 | 当前版本/选择 |
|---|---|
| 桌面壳 | Tauri `2.12.5`，`tauri-build 2.7.4`，`tauri-plugin-dialog 2` |
| Rust | edition 2024，最低 `1.90` |
| 前端 | React `19.3.1`，TypeScript `7.0.2`，Vite `7.3.8` |
| 配置持久化 | 用户主目录 `~/.dsh-benchmark/` 下的 JSON 文件；`chrono 0.4` 时间戳 |
| 类型生成 | `ts-rs 12.0.1` |
| 状态 | 自定义规范化 model store（无额外状态库） |
| 基准 runner | Node `>= 22.6`（推荐 24）直接运行 TS；无构建步骤 |
| 进程监督 | `crates/bench-runner`；Windows Job Object（`windows 0.62.2`） |
| 测试 | Rust `cargo test`；Node `node:test`；前端 `tsc` + Vite build |

配置以 JSON 文件保存在用户主目录，不再依赖 SQLite；Windows NSIS 安装包上次记录约 3.34 MiB。

---

## 3. 组件图

```mermaid
flowchart TB
  subgraph FE["前端：WebView 内"]
    UI["apps/desktop<br/>React + TypeScript"]
    STORE["packages/model-store<br/>规范化缓存"]
    PLAT["packages/platform<br/>Platform 接口"]
  end

  subgraph SHELL["桌面壳：Tauri"]
    TAURI["apps/desktop/src-tauri<br/>窗口 / capability / rpc command"]
    ROUTER["crates/common/rpc<br/>RpcRouter"]
    HOSTBENCH["src-tauri/bench.rs<br/>supervisor 胶水 / 退出取消"]
  end

  subgraph APP["应用核心：不依赖 Tauri"]
    CMD["crates/app-commands<br/>用例 + Host trait"]
    CORE["crates/app-core<br/>模型 / 配置持久化 / outbox / bench 持久化"]
    DATA[("JSON 配置<br/>~/.tranquillitatis-lab/dsh-benchmark")]
  end

  SUPER["crates/bench-runner<br/>进程 / Job Object / 事件 tail"]
  NODE["tools/bench/run.ts<br/>Node runner"]
  DSH["已安装 DeepSeek Harness<br/>隔离 DSH_HOME + userData"]
  ART["app data bench/runs/run-id<br/>summary / events / transcript / session"]

  SCHEMA["crates/common/rpc-schema<br/>命令 + 事件 schema"]
  SHARED["packages/shared<br/>生成的 TS 类型"]

  UI --> STORE
  UI --> PLAT
  PLAT -->|"invoke('rpc', { cmd, payload })"| TAURI
  TAURI --> ROUTER
  ROUTER --> CMD
  CMD --> CORE
  CORE --> DATA
  CMD -->|"Host::start/cancel"| HOSTBENCH
  HOSTBENCH --> SUPER
  SUPER --> NODE
  NODE --> DSH
  NODE --> ART
  ART -->|"summary.json 导入"| CORE
  CORE -->|"commit 后 ModelPayload"| EVENTS["mpsc 事件通道"]
  EVENTS -->|"model_writes"| PLAT
  HOSTBENCH -->|"bench://event"| PLAT
  PLAT --> STORE
  SCHEMA -->|ts-rs| SHARED
  SHARED --> UI
  SHARED --> PLAT
```

---

## 4. 仓库映射

| 路径 | 包 | 职责 |
|---|---|---|
| `apps/desktop` | `@app/desktop` | React UI、Vite 入口、概览/预设/运行/设置页面 |
| `apps/desktop/src-tauri` | `dsh-benchmark` | Tauri 窗口、capability、唯一 `rpc` command、事件桥、基准 supervisor 胶水 |
| `packages/platform` | `@app/platform` | `Platform` 接口；Tauri adapter 与浏览器 memory adapter |
| `packages/model-store` | `@app/model-store` | 规范化模型缓存、批量事件应用 |
| `packages/shared` | `@app/shared` | `ts-rs` 生成的 TS 类型与手写 barrel |
| `crates/common/rpc` | `app-rpc` | 传输无关路由器、`RpcError`、handler 宏 |
| `crates/common/rpc-schema` | `app-rpc-schema` | 命令/事件 schema、`COMMANDS` 列表 |
| `crates/app-core` | `app-core` | 模型、JSON 配置持久化、outbox、bench run/task 持久化与 summary 导入 |
| `crates/app-commands` | `app-commands` | 用例层、`Host` trait、输入校验、benchmark 编排 |
| `crates/bench-runner` | `bench-runner` | 基准进程 supervisor：Node spawn、Job Object、事件 tail、`stop.ts` 兜底、凭据清理、产物删除校验 |
| `bench` | （独立，不参与 workspace） | 六个基准任务的夹具、任务定义与 TypeScript 判卷；Node 22.6+ 直接运行 |
| `tools/bench` | （独立） | 桌面端基准 runner：隔离 DSH_HOME、播种 workspace、CDP 驱动 UI、session 判卷、mirror |
| `tools/spikes` | （独立） | 已安装桌面端的启动/CDP/session/UIA spike 脚本，runner 复用其中 launch/stop/session-reader |
| `docs` | — | 架构、开发、基准任务、集成、可行性、设计文档 |

依赖规则：

1. `app-core` / `app-commands` **不得**依赖 `tauri`。
2. `apps/desktop/src-tauri` 可以依赖 Tauri 与核心 crate，反向禁止。
3. UI **不得**直接 import `@tauri-apps/*`；只允许 `packages/platform/src/tauri.ts`。
4. 所有 UI 可见命令必须在 `app-rpc-schema` 声明。
5. 配置写入由进程内互斥锁串行化，并经临时文件加 rename 原子落盘。
6. 生成的 TS 绑定提交到仓库；CI 重新生成后检查漂移。
7. `bench/` 不依赖 `apps/`、`packages/`、`crates/`，也不进入 Vite/打包产物；它有自己的 `tsconfig.json` 与 `node:test` 套件。
8. `crates/bench-runner` 不依赖 `tauri`；宿主只通过 `Supervisor` 的路径/回调接口连接它。

---

## 5. 启动路径

### 5.1 Rust 侧

`apps/desktop/src-tauri/src/lib.rs` 的 `run()`：

1. 初始化 `env_logger`，注册 `tauri-plugin-dialog`。
2. Tauri setup 中解析 `app_data_dir`。
3. 解析配置根目录 `~/.dsh-benchmark/` 并创建目录。
4. `QueryManager::bootstrap()` 确保 `settings.json` 与默认 `test-presets.json` 存在；没有工作区时创建默认 `My Workspace`。
5. `fail_stale_benchmark_runs()` 把上一进程遗留的 `running` 运行标成 `failed`。
6. `app.manage(QueryManager)`、`app.manage(RpcRouter)`、配置根目录、基准产物根、`Supervised`。
7. `Supervisor::from_env()` 定位 Node/runner/stop 脚本；找不到时只记录 warning，基准启动会在 preflight 报错。
8. 启动本地事件线程：批量转发 `ModelPayload` 为 `model_writes`。
9. 启动 outbox 轮询线程：每秒读取 `changes.jsonl`，跳过 window 来源，转发外部写入。
10. 注册唯一 command：`rpc`。
11. 注册窗口关闭/退出钩子：有运行中的基准时先取消，等 supervisor 清空后再关闭/退出。

### 5.2 前端侧

`apps/desktop/src/main.tsx`：

1. 选择宿主：Tauri 或内存宿主。
2. 调 `app_metadata`。
3. 并行调 `workspace_list`、`settings_get`。
4. 填充 `ModelStore`。
5. 监听 `model_writes`。
6. 渲染 `<App />`。

页面按需加载：`TestPresets` 调 `test_preset_list`；`BenchmarksPage` 调 `benchmark_run_list` / `benchmark_task_catalog` / `benchmark_settings_get`，并订阅 `bench://event`。浏览器直接跑 `npm run dev` 时使用 `packages/platform/src/memory.ts`，数据只在内存中，基准页显示“仅 Tauri 桌面端可用”；桌面窗口 `npm run tauri:dev` 使用配置文件。

---

## 6. RPC 契约

### 6.1 为什么需要 RPC

这里的 RPC 不是网络 RPC，也不是 gRPC；它是 **Tauri IPC 上的一层命令总线**：前端只发 `{ cmd, payload }`，Rust router 按命令名分发到用例层。

保留它的原因：

1. **命令契约单一来源**  
   命令名、请求类型、响应类型集中声明在 `crates/common/rpc-schema`，再由 `ts-rs` 生成前端类型。否则每个命令一个 `#[tauri::command]`，前后端类型容易漂移。
2. **宿主可替换**  
   `packages/platform` 有 Tauri 和浏览器内存两种宿主。UI 只认 `rpc(cmd, payload)`，不需要知道背后是 Tauri、内存、未来的 CLI 还是远程宿主。直接写 `invoke("entry_upsert")` 会把 UI 绑死在 Tauri 上。
3. **收窄 Tauri 表面积**  
   Tauri 只注册一个 `rpc` command，而不是几十个 command。新增命令需要在 schema 里声明类型、在 router 注册 handler；但不用再往 Tauri 的 `generate_handler!` 加一个 command，也不改 capability 细节。
4. **横切逻辑集中**  
   参数校验、错误映射、耗时日志、命令元数据、未来的权限检查都可以放在 router/适配层，不用在每个 Tauri command 里重复。
5. **可测试性**  
   Router 和 `app-commands` 不依赖 Tauri，可以在普通 Rust 测试里直接调用；Tauri shell 只是适配器。
6. **流式/事件统一**  
   `rpcStream`、取消、事件路由可以挂在同一套 envelope 上，而不是每个 command 各写一套。

代价与限制：

- **多一次动态 JSON 分发**。小命令开销可忽略；大 payload 不能一直塞 JSON，后续要走 blob/流。
- **单入口削弱了 Tauri 的命令级 ACL**。任何能调用 `rpc` 的前端代码都能尝试所有命令；安全必须靠 router/用例层的参数校验和权限检查，不能只依赖 capability。
- **调试链路更长**。当前错误被适配层转成字符串，丢了 `code`；这是第 12 节的已知缺口。
- **命令极少时显得重**。如果只有 3 个命令、永远只有 Tauri 一个宿主、也不需要类型生成，直接 `generate_handler!` + `#[tauri::command]` 更简单。

所以当前项目保留 RPC，是因为“核心不依赖 Tauri、宿主可替换、契约可生成”是明确目标；如果目标缩小为单宿主小工具，可以连同 `app-rpc`/`app-rpc-schema` 一起去掉。

### 6.2 单入口

前端只调用：

```ts
platform.rpc<T>(cmd, payload)
```

Tauri adapter 展开为：

```ts
invoke<T>("rpc", { cmd, payload: payload ?? {} })
```

Rust 侧唯一 command：

```rust
#[tauri::command]
async fn rpc(
    window: WebviewWindow,
    cmd: String,
    payload: Option<Value>,
    router: State<'_, RpcRouter<AppCtx>>,
) -> Result<Value, String>
```

`AppCtx` 提供 `QueryManager`、窗口 label、app 版本；`AppCtx` 实现 `app_commands::Host`。业务代码不接触 `AppHandle`。

### 6.3 命令表

核心/设置：

| 命令 | 请求 | 响应 |
|---|---|---|
| `app_metadata` | `{}` | `AppMetadata` |
| `workspace_list` | `{}` | `Workspace[]` |
| `entry_list` | `{ workspaceId }` | `Entry[]` |
| `entry_get` | `{ id }` | `Entry` |
| `entry_upsert` | `{ entry: EntryInput }` | `Entry` |
| `entry_delete` | `{ id }` | `null` |
| `settings_get` | `{}` | `Settings` |
| `settings_set` | `{ settings }` | `Settings` |

诊断/预设：

| 命令 | 请求 | 响应 |
|---|---|---|
| `system_status` | `{}` | `SystemStatus`（Node/npm/pnpm/git/dsh/cargo 探针） |
| `database_info` | `{}` | `DatabaseInfo`（配置目录路径） |
| `open_database_directory` | `{}` | `null` |
| `pick_directory` | `{ title? }` | `string \| null` |
| `test_preset_list` | `{}` | `TestPreset[]` |
| `test_preset_upsert` | `{ preset: TestPresetInput }` | `TestPreset` |
| `test_preset_delete` | `{ id }` | `null` |

基准运行：

| 命令 | 请求 | 响应 |
|---|---|---|
| `benchmark_run_start` | `{ tasks[], preset?, sourceHome?, timeoutMs?, minimize? }` | `{ runId }` |
| `benchmark_run_list` | `{ status?, limit?, offset? }` | `BenchmarkRun[]` |
| `benchmark_run_get` | `{ runId }` | `{ run, tasks, events }`（events 为 NDJSON 文本最后 200 行） |
| `benchmark_run_cancel` | `{ runId }` | `null` |
| `benchmark_run_delete` | `{ runId }` | `null` |
| `benchmark_artifact_read` | `{ runId, taskId, kind, path?, maxBytes? }` | `{ text, truncated }` |
| `benchmark_run_open_directory` | `{ runId }` | `null` |
| `benchmark_settings_get` | `{}` | `BenchmarkSettings` |
| `benchmark_settings_set` | `{ settings }` | `BenchmarkSettings` |
| `benchmark_task_catalog` | `{}` | `BenchmarkTaskCatalogItem[]` |
| `benchmark_profile_inspect` | `{ sourceHome? }` | `BenchmarkProfileInspect` |

`EntryInput` 的 `id` 为 `null` 时创建，否则更新。`updateSource` 由后端根据窗口 label 补上；当前命令层没有单独传入 `clientRequestId`，重试幂等尚未实现。

基准约束：同一时间只允许一个 `running` run；`benchmark_artifact_read` 只接受 `transcript` / `result` / `answer`，默认 64 KiB、上限 256 KiB；`answer` 需要工作区相对路径且拒绝越界；删除 run 的产物目录必须位于该行记录的 `artifact_root` 下。运行状态为 `running → completed | failed | cancelled`，应用重启会把遗留 `running` 标成 `failed`。

### 6.4 类型生成

`app-rpc-schema` 用 `ts-rs` 导出：

- `.cargo/config.toml` 把 `TS_RS_EXPORT_DIR` 指向 `packages/shared/src/generated`。
- `cargo test -p app-rpc-schema` 生成 `RpcSchema`、`RpcEventSchema` 及其依赖模型。
- `packages/shared/src/generated/index.ts` 是手写 barrel，逐个 re-export 生成的类型。
- UI 只从 `@app/shared` 取类型，不手写重复模型。

生成物需要提交；修改 Rust 模型后必须重新生成并提交，否则前端类型会落后。

### 6.5 错误

Tauri command 返回 `Result<Value, RpcError>`，错误以结构化 JSON 上线，形状为 `{ code, message, details?, retryable }`。

code 来源：

- `invalid_payload`：请求 JSON 反序列化失败（router）。
- `unknown_command`：命令未注册（router）。
- `validation`：`app_commands::Error::Validation` 或 `app_core::Error::Validation`（标题为空、字段值域等）。
- `not_found`：`app_core::Error::NotFound`（workspace / entry / run 不存在）。
- `runner`：`app_commands::Error::Runner`（基准 supervisor / 进程错误）。
- `command_failed`：其余未分类的用例层错误。

`app-commands` 通过 `impl From<Error> for RpcError` 映射 code；`rpc_handler_async!` 用 `RpcError::from` 保留结构，不再 `to_string()` 压平。

前端 `Platform.rpc`（Tauri 与内存宿主）把拒绝值归一化为 `RpcError` 实例（`packages/platform/src/error.ts`），暴露 `{ code, message, details, retryable }`；`details` / `retryable` 目前多为缺省，由用例按需填充。因 `RpcError extends Error`，现有 `error instanceof Error ? error.message : …` 的调用方不受影响。

---

## 7. 数据层

### 7.1 为什么是 JSON 配置文件

应用状态量很小（设置、预设、工作区、条目、基准运行元数据），全部可以放进内存并以文件持久化。当前选择是**用户主目录 `~/.dsh-benchmark/` 下的 JSON 文档**：

1. **本地优先**  
   桌面应用要离线可用，数据放在用户主目录的文件里，无服务、无账号。
2. **没有原生依赖**  
   不编译 SQLite 的 C 代码，构建更快，安装包更小。
3. **可读、可手改**  
   JSON 直接可读可编辑；设置页一键打开配置目录。
4. **原子写入**  
   每次写都经临时文件 + rename，崩溃不会留下半截文档。
5. **进程内串行 + 磁盘事实源**  
   `QueryManager` 用互斥锁串行化读写，且每次操作先从磁盘重载，外部进程的改动与 SQLite 时代一样可见。
6. **outbox 轮询**  
   业务写入追加到 `changes.jsonl`；轮询器跳过 window 来源，转发外部写入。

代价与限制：

- **没有多记录事务**：单个文档原子，但“文档 + outbox”不是全有或全无；崩溃后可能出现文档已写、outbox 缺行的窗口。
- **没有关系查询**：过滤、排序在内存中完成，当前数据量下足够。
- **没有 schema 迁移**：加字段靠 `serde` 默认值，删字段靠手动清理。
- **多进程并发写**只靠 rename 原子性，没有 WAL 级隔离。

什么时候不该用 JSON 文件：

| 数据形态 | 更合适 |
|---|---|
| 大量结构化数据、关系查询 | SQLite / 嵌入式数据库 |
| 主要是文档/图片/附件 | 文件系统 + 少量元数据（基准产物即此形态） |
| 数据只在单个 WebView 内，且可丢 | localStorage/IndexedDB |
| 多人实时协作、云端是事实源 | 远程数据库 + 本地缓存 |

当前配置文件承担四件事：存应用模型（workspaces/entries/settings/test_presets）、存基准 run/task/settings 元数据、提供 `changes.jsonl` outbox 给外部进程、以 rename 原子落盘。基准的原始产物仍只落文件。

### 7.2 写入模式

`crates/app-core/src/db.rs`：

- `QueryManager` 持有配置根目录、事件通道和互斥锁；`Clone` 共享同一份状态。
- 读操作每次从磁盘重载对应 JSON 文档；写操作先更新文档，再追加 `changes.jsonl`，最后通过 mpsc 发送 `ModelPayload`。
- 原子落盘：写临时文件后 `rename` 到目标路径。
- `bootstrap()` 在缺失时创建 `settings.json`（默认值）、默认预设和默认工作区。

### 7.3 文件

全部位于配置根目录（`~/.dsh-benchmark/`）：

| 文件 | 内容 |
|---|---|
| `settings.json` | 应用设置（`Settings`） |
| `bench-settings.json` | 基准默认值（`BenchmarkSettings`） |
| `workspace-data.json` | `{ workspaces, entries }` |
| `test-presets.json` | `{ presets }` |
| `bench-runs/<run-id>.json` | 单个 run：平铺的 `BenchmarkRun` + `tasks` + `runner_pid` + `summary_json` |
| `changes.jsonl` | 每行一个 `ModelPayload`，按写入顺序编号 |

没有迁移；文件缺失按默认值处理，`serde(default)` 容忍旧文档缺少新字段。

### 7.4 写入与事件

写入语义：

```text
持有互斥锁
  更新业务文档（临时文件 + rename）
  追加 ModelPayload 到 changes.jsonl
  通过 mpsc 发送 ModelPayload
```

事件只在文档与 outbox 落盘后发送。window 来源的变更走 mpsc 快速通道；轮询器按行游标读取 `changes.jsonl`，跳过 window 来源，避免重复。outbox 保留全部历史，不裁剪。

### 7.5 ModelPayload

```text
ModelPayload {
  model: AnyModel
  change: { type: "upsert", created } | { type: "delete" }
  updateSource: { type: "window", label } | { type: "background" }
}
AnyModel =
  { modelType: "workspace", data: Workspace } |
  { modelType: "entry", data: Entry } |
  { modelType: "settings", data: Settings } |
  { modelType: "test_preset", data: TestPreset }
```

前端 `ModelStore.applyPayloads()` 按 `modelType` 更新 workspace/entry/settings 桶；删除 workspace 时同时修剪其 entries；settings 是单值。`test_preset` payload 会进入 outbox 和 `model_writes`，但 `ModelStore` 目前没有对应桶，测试预设页只在保存响应里更新本地列表。

### 7.6 配置位置

路径是用户主目录下的 `~/.dsh-benchmark/`：

- Windows：`%USERPROFILE%\.dsh-benchmark\`
- macOS/Linux：`~/.dsh-benchmark/`

基准产物仍在 Tauri 的 app data 目录（identifier 为 `tranquillitatis-lab.dsh-benchmark`）：`<app_data_dir>/bench/runs/<run-id>/`。`benchmark_settings.artifact_root` 可把它改到别的绝对路径；每个 run 仍记录自己的 `artifact_root`，删除/保留只在该根内生效。

旧的 SQLite 文件 `dsh-benchmark.sqlite`（app data 目录）不再被读取；其中已有数据不会自动迁移。

---

## 8. 前端状态

`packages/model-store/src/index.ts`：

```ts
interface ModelState {
  workspaces: Record<string, Workspace>;
  entries: Record<string, Entry>;
  settings: Settings | null;
}
```

- `replaceWorkspaces()`：初始水合。
- `replaceEntriesForWorkspace()`：切换工作区时替换该工作区条目（当前 UI 没有调用）。
- `replaceSettings()`：初始设置。
- `applyPayloads()`：批量应用 `model_writes`；一次批次只提交一次 state，过滤危险 key。
- `subscribe()` / `getSnapshot()` 供 React `useSyncExternalStore` 使用。

`apps/desktop/src/App.tsx` 负责壳层与导航：

- 左侧菜单：概览、测试预设、测试运行、插件诊断、性能测试、设置。
- “概览”调 `system_status` 并渲染探针结果；可重新检测。
- 主题写入 `settings_set`，再通过 `model_writes` 更新 `data-theme`。
- “插件诊断”“性能测试”没有对应页面组件，点开后内容区为空。

页面状态是局部的：

- `TestPresets` 调 `test_preset_list`，保存/删除后更新本地数组；不订阅 `model_writes`。
- `BenchmarksPage` 调 `benchmark_run_list` / `benchmark_task_catalog` / `benchmark_settings_get`；订阅 `bench://event` 并在 5 秒轮询兜底。详情的 transcript/answer 预览按 `<details>` 展开时按需调用 `benchmark_artifact_read`。
- `SettingsPage` 调 `database_info` / `settings_get`，并可用原生目录选择器保存 dsh-ops 与 dsh-live-compact 源码目录。`dshOpsSourceDir` / `dshLiveCompactSourceDir` 目前只持久化和展示，没有消费方；`lastWorkspaceId` 也没有工作区切换 UI 使用（`theme` 由 App 读取并应用）。

当前 UI 只有一个窗口；数据层已携带 window label，为未来多窗口留了位置，但多窗口 UI 没有启用。

**测试预设规则**（`app-commands::validate_test_preset` + `TestPresets.tsx`）：

- `agentMode` 只允许 `standard` / `ptc` / `ops-ptc`；`permission` 只允许 `workspace` / `full`。
- `terminalVersion` 只允许 `powershell5` / `powershell7` / `niubash`；`runMode` 只允许 `headless` / `web` / `desktop`。
- `plugins` 只允许 `dsh-ops` / `dsh-live-compact`，后端去重。
- bootstrap 种一个 `isDefault: true` 的“默认预设”（standard/full/powershell5/desktop）；它不能改名、不能删除，且不受 dsh-ops 的 niubash 锁定。
- UI 在启用 `dsh-ops` 时强制 `niubash`；后端只校验值域，不强制这组组合。修改约束时两边都要改。
- 预设页只存配置，不把 profile 写进 DSH；基准运行页的 preset label 是独立选择，最终生效的 preset 以 session 的 `agent-preset/selected` 为准。

---

## 9. 线程与并发

| 执行体 | 工作 |
|---|---|
| Tauri 主线程 | 窗口、生命周期、命令分发 |
| Tokio/async | `rpc` command 的异步分发 |
| 配置互斥锁 | 串行化全部读写；每次操作先从磁盘重载或落盘 |
| 本地事件线程 | 阻塞 `recv`，批量发 `model_writes` |
| outbox 轮询线程 | 每秒轮询外部写入 |
| bench watch 线程 | 每个 run 一个；200 ms 轮询子进程和 `events.ndjson`，取消时终止 Job Object，退出后跑清理 |
| Tauri 退出/关窗钩子 | 取消运行中的 run，等 supervisor 清空后再退出 |

注意：

- 不要在 async 任务里执行长事务；大事务应放 `spawn_blocking` 或拆批。
- 不要跨 `await` 持有锁。
- 所有 `QueryManager` 方法在整个操作期间持有互斥锁；不要在锁内递归调用公开方法。
- 当前 `bootstrap()` 在 setup 中同步执行；数据量大时应改为后台初始化并让 UI 等待 ready。

---

## 10. 安全边界

当前已实现：

- `withGlobalTauri: false`。
- `tauri.conf.json` 配置了 `security.csp` 与 `security.devCsp`：生产 CSP 限制为 `'self'` + Tauri IPC（`ipc://ipc.localhost`），dev CSP 额外放行 Vite 开发服务器与 HMR；Tauri 仍会为自己的初始化脚本注入 nonce。
- capability 只开放 `core:event:allow-listen`、`core:event:allow-unlisten`；没有暴露前端 `fs`/`shell`/`dialog` 插件命令。
- 唯一自定义 command 是 `rpc`，所有命令在 Rust router 内注册。
- `pick_directory` 由 Rust 侧调用 `tauri-plugin-dialog`，前端只拿到结果路径。
- 前端依赖本地打包，不加载远程页面。
- 基准产物读取有白名单 kind、task/run 归属校验、`maxBytes` 截断和相对路径逃逸检查；删除产物拒绝 `artifact_root` 之外的路径。
- 基准使用隔离 `DSH_HOME` + `userData`；复制进去的 `.credentials.yaml`/`.anonymous-user-id` 在正常结束、取消和 supervisor 清理后删除。CLI 的 `--keep-credentials` 是显式例外。
- 事件文件读取容忍半行；`bench://event` 只转发完整 JSON 行。

当前**未实现**：

- 安装包未签名。
- 更新器未配置，更新签名/回滚未实现。
- 插件运行时不存在，因此也没有插件权限模型。
- 日志未做文件轮转/脱敏；应用日志只输出到 stderr，基准 runner 的 stdout/stderr 落到 `<run>/runner.log`。
- 密钥存储、配置文件加密未实现；凭据只在隔离 home 里短暂存在，不是加密存储。
- 非 Windows 宿主没有基准 supervisor；`Supervisor::available()` 明确返回否。

如果产品需要处理不可信内容（浏览器、第三方网页、插件），先读设计报告第 9 节和附录 B，不要直接把远程页面放进主 WebView。

---

## 11. 构建与测试

### 11.1 命令

```bash
npm install
npm run bindings
npm run check             # typecheck + store typecheck + bench typecheck + bench:desktop typecheck + build + cargo check + vitest
npm run test              # ModelStore Vitest reducer 测试
npm run typecheck:store   # packages/model-store tsc
npm run tauri:dev
npm run tauri:build --workspace @app/desktop -- --bundles nsis
npm run bench:test
npm run bench:typecheck
npm run bench:desktop:typecheck
cargo test --workspace
```

### 11.2 当前验证

2026-12-13 本轮（结构化错误 / 删除顺序 / CSP / ModelStore 测试）实际跑过：

| 检查 | 结果 |
|---|---|
| `cargo test --workspace` | 30 passed，0 failed |
| `npm run test`（ModelStore Vitest） | 12 passed，0 failed |
| `npm run typecheck:store` | 通过 |
| `npm run check` | 通过（typecheck + store typecheck + 两个 bench typecheck + build + cargo check + vitest） |
| `npm run build` | 通过；约 291.5 kB JS / 87.4 kB gzip |
| Tauri dev 启动 | 窗口启动；日志输出 `config root at …`，无启动错误 |
| `npm run bench:test` | 32 passed，0 failed（2026-11-22 记录，本轮未重跑） |
| Windows NSIS | `dsh-benchmark_0.1.0_x64-setup.exe`，约 3.34 MiB（上次记录） |

测试覆盖：

- `app-core`：bootstrap 幂等、写入后事件、outbox 跳过 window 来源、删除幂等、设置往返、bench summary 导入、run 状态与保留。
- `app-commands`：entry/settings 校验、benchmark 启动编排、artifact 读取白名单/截断、删除路径路由、目录打开命令、task catalog、profile inspect、run 列表过滤与 prune。
- `bench-runner`：preflight 的 Node 版本/路径检查；Windows fake-runner 的事件顺序、半行容错、取消杀树、凭据清理、stop 兜底、越界删除拒绝。
- `bench/` + `tools/bench/`：六个任务的 schema/可解性/防篡改、夹具确定性/迁移哈希、所有 check 类型的正反例与 mutation 自检、事件/control/transcript 协议。
- `app-rpc-schema`：ts-rs 导出测试（生成绑定）。
- 前端有 `ModelStore` 的 Vitest reducer 测试（`packages/model-store/test`，覆盖 replace/applyPayloads/unsafe key/批量提交）；Tauri E2E 仍缺。
- macOS/Linux 尚未实机构建；只有配置与图标。Windows 真实基准有过 csv-sum / config-hunt / min-test 实跑记录，见集成方案附录。

---

## 12. 已知缺口 / 下一步

按影响排序：

1. **错误结构**：✅ 已完成（2026-12-13）。`rpc` 返回 `Result<Value, RpcError>`，`app-commands` 用 `From<Error>` 映射 `validation`/`not_found`/`runner`/`command_failed`；前端 `Platform.rpc` 归一化为 `RpcError`。剩余：按用例细化 `details` 与 `retryable` 的填充。
2. **签名 / 更新器**：CSP ✅ 已完成（`security.csp` + `devCsp`）。仍缺：Windows 签名、macOS 公证、Tauri 更新签名与回滚。
3. **`repeat` 没有执行语义**：任务 schema 校验 1–100，但 runner 每个任务只跑一次；pass@N 需要 runner 循环、结果聚合和 UI 展示。
4. **事件归档**：`bench_run_events` 尚未建表；历史事件以 `events.ndjson` 为准，详情只回读最后 200 行。
5. **手动删除顺序**：✅ 已完成（2026-12-13）。`benchmark_run_delete` 改为先删产物目录再删行，与 `retain_runs` 一致；文件删除失败时行保留、可重试，不再产生孤儿目录。
6. **DSH Session 导出 RPC**：`tools/bench/mirror.ts` 可手动镜像，但 App 没有导出命令/按钮。
7. **前端测试**：`ModelStore` Vitest reducer 测试 ✅ 已完成（`packages/model-store/test`，`npm run test`）。仍缺：关键路径的 Tauri WebDriver E2E。
8. **Entry 产品决策**：模型/命令/model store 仍在，但 UI 没有入口；决定接回还是删除，避免死代码继续漂移。
9. **占位菜单与未消费设置**：插件诊断、性能测试只有菜单项，没有页面；`dshOpsSourceDir` / `dshLiveCompactSourceDir` 只存储，没有消费方。
10. **外部写入测试**：outbox 轮询有实现但没有第二进程集成测试；至少用独立连接写 `entries`，验证 UI 事件。
11. **日志**：文件轮转、崩溃诊断包、脱敏；应用只输出 stderr，基准有 `runner.log`。
12. **多窗口**：数据层有 window label，但 UI 没有多窗口/回声抑制的端到端验证。
13. **大 payload**：没有 blob/流通道；条目正文上限 1 MiB，基准 artifact 读取上限 256 KiB。
14. **性能基线**：没有测量冷启动/RSS/IPC/大工作区；设计报告中的预算是目标，不是实测。
15. **非 Windows 基准**：Job Object 实现是 Windows-only；分发 runner 还依赖系统 Node 22.6+（P3 未决定 SEA/Bun/Rust 重写）。

---

## 13. 新增功能的固定流程

以“给 Entry 加一个标签字段”为例：

1. **模型**：改 `crates/app-core/src/models.rs` 的 `Entry`/`EntryInput`。
2. **迁移**：在 `crates/app-core/migrations` 加有序 SQL；不要修改已应用迁移。
3. **查询**：改 `crates/app-core/src/db.rs` 的读写方法和 row mapper。
4. **契约**：改 `crates/common/rpc-schema/src/lib.rs` 的请求/响应类型和 `RpcSchema` 字段。
5. **用例**：改 `crates/app-commands/src/lib.rs`，补校验；不依赖 Tauri。
6. **适配**：在 `apps/desktop/src-tauri/src/rpc.rs` 注册 handler；需要进程/文件/DB 能力时通过 `Host` trait。
7. **生成**：`npm run bindings`，提交 `packages/shared/src/generated`。
8. **前端**：改 `ModelStore`/`App.tsx`；浏览器 memory adapter 同步实现，保证 `npm run dev` 不坏。
9. **测试**：core 单测 + 命令集成 + 前端类型/构建 + 一条桌面路径。

基准相关改动多三道检查：

- 改 runner 协议时，`tools/bench/protocol.ts` 的测试与 `crates/bench-runner` 的读取逻辑必须同步；否则 App 只看到旧事件。
- 改任务 schema/判卷时，`bench/test/tasks.test.ts`、`verify.test.ts`、`fixtures.test.ts` 必须覆盖新行为；新增任务还要跑 `bench prepare` + `bench verify`。
- 改运行生命周期时，确认取消/关窗/重启三条路径都没有残留进程、端口、隔离 home 凭据。

不要：

- 在 Tauri command 里写业务逻辑。
- 在 React 组件里拼 SQL。
- 在 `packages/shared` 手写模型类型。
- 在核心 crate 引入 `tauri`。
- 在 `bench-runner` 引入 `tauri` 或直接写应用数据库。
- 为了让 UI 通过而修改生成文件。

---

## 14. 与文档的关系

| 文档 | 用途 |
|---|---|
| `docs/architecture.md`（本文） | 当前代码怎么跑、边界在哪、有什么缺口 |
| `docs/DEVELOPMENT.md` | 环境、命令、测试、环境变量、排障 |
| `docs/BENCHMARK_TASKS.md` | 任务格式、夹具、判卷、runner 参数/事件/产物 |
| `docs/BENCHMARK_APP_INTEGRATION.md` | App 侧基准编排、数据、UI、阶段与验收 |
| `docs/BENCHMARK_FEASIBILITY.md` | headless/web/desktop 可行性证据；结论稿，不是现状 |
| `docs/DESKTOP_TEST_TODO.md` | 完整桌面 E2E 的计划与里程碑；不是现状 |
| `docs/DESKTOP_APP_DESIGN.md` | 为什么这样选、Yaak 哪些可复用、TODO/风险/发布策略 |

设计文档中尚未落地的部分（插件、Git、CEF、更新器、签名、CSP）在本文第 12 节标为缺口；不要把可行性结论或 TODO 清单当成已完成能力。
