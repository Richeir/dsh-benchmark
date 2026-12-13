# 在 Yaak 架构上构建自己的桌面应用

> 架构复用蓝图，不是 Yaak 功能移植清单  
> 目标平台：Windows / macOS / Linux  
> 文档版本：0.2（2026-11-14）  
> Yaak 参考提交：`6a34d0a46d39815549c46f053f2d5c4f06db57da`（2026-11-11）  
> **现状（2026-11-22）**：本文是设计蓝图，不是状态快照。第 2.2 仓库布局、2.5 最小命令集和 Phase TODO 早于基准子系统；实际 crate、命令表、数据表见 [architecture.md](architecture.md)，开发命令见 [DEVELOPMENT.md](DEVELOPMENT.md)。第 9 节安全与第 11 节 TODO 中尚未落地的项仍是后续方向。

---

## 0. 这次只做什么

### 0.1 目标

你要的是 **Yaak 的架构骨架**，不是 Yaak 的 HTTP 客户端、GraphQL、gRPC、WebSocket、导入器、Git 同步、插件市场、许可证系统。

本报告回答三个问题：

1. Yaak 架构里哪些是“承重结构”，必须保留？
2. 哪些是 Yaak 的产品功能，应该丢掉？
3. 你的应用如何插进这套骨架，而不被 Yaak 的领域绑死？

### 0.2 推荐采用方式：新建仓库提取模式

不建议 fork Yaak 后逐个删除功能。原因：

| 方式 | 优点 | 代价 | 建议 |
|---|---|---|---|
| Fork Yaak，删功能 | 起步快；壳层/CI/打包直接可用 | 大量无用 crate、命令、插件目录；升级冲突；品牌/许可证清理；容易被 Yaak 的领域假设牵着走 | 仅当时间极紧且能接受技术债 |
| 新建仓库，按模式重建 | 干净；只保留你需要的层；命令/模型/UI 完全属于你的应用 | 需要重建基础设施；前期慢一些 | **推荐** |

Yaak 不是可安装的框架，而是“一个应用如何组织 Tauri + Rust + React”的参考实现。复用架构意味着**复制模式并重建关键层**，维护责任在你。

### 0.3 一句话结论

保留 **Tauri 壳 + 不依赖 Tauri 的 Rust 核心 + 单一 RPC 总线 + Platform 抽象 + SQLite 单写/outbox + React 模型存储 + 三平台发布流水线**；其余 Yaak 功能全部按需再说。

---

## 1. 从 Yaak 提取什么

### 1.1 承重结构（保留）

| 层 | Yaak 的做法 | 你的应用保留什么 |
|---|---|---|
| 桌面壳 | Tauri 2：窗口、菜单、托盘、深链、单实例、capability | 同样的壳；但窗口/菜单按你的产品做 |
| 核心分层 | `crates/` 共享核心，`crates-tauri/` 桌面适配 | `app-core` 不依赖 Tauri；`app-tauri` 只做适配 |
| 用例层 | `crates/yaak-commands` + `Host` trait | 你的 `app-commands`；CLI/测试可复用 |
| 命令总线 | 单一 `rpc` invoke + 传输无关 router + schema 生成 TS | 同样的单 envelope；只保留你的最小命令集 |
| 宿主抽象 | `Platform` 接口 + Tauri/Web 实现 + capabilities | 同样的接口；Tauri adapter 是唯一 `@tauri-apps/*` 入口 |
| 数据层 | SQLite WAL、读池 + 单写连接、迁移、blobs | 同样的访问模式；表结构换成你的领域 |
| 变更同步 | `model_changes` outbox + 批量 `model_writes` 事件 | 同样的 outbox；前端模型 store 按批应用 |
| 前端 | React + TypeScript + Vite + Jotai/TanStack Router | 同样的栈；页面/组件属于你的产品 |
| 发布工程 | 三平台矩阵、签名、公证、更新产物、clean VM 冒烟 | 同样的流水线；包名/图标/更新通道换成你的 |

### 1.2 明确不搬的功能

| Yaak 功能 | 为什么不放进架构底座 | 你的应用真需要时 |
|---|---|---|
| HTTP/REST/GraphQL/gRPC/WebSocket/SSE | 这是 Yaak 的领域实现，不是壳层架构 | 作为 `app-core` 里的一个领域模块加入 |
| Postman/Insomnia/OpenAPI/curl 导入 | 产品功能 | 单独导入模块，按需接命令 |
| 模板函数、认证、cookie、代理、TLS 选项 | 产品功能 | 需要网络能力时再加 |
| Git 集成、目录镜像/同步 | 协作产品功能，依赖模型语义 | 作为可选模块，先设计冲突策略 |
| Node.js 插件运行时/插件市场 | 扩展生态，不是基础架构；包体/签名/CVE 成本高 | 先做内置扩展点；确有生态再设计沙箱 |
| 商业许可证/付费门控 | 商业模式 | 与架构无关，不要提前耦合 |
| Linux CEF 变体 | WebView 运行时 fallback，不是默认架构 | 先验收 WebKitGTK；失败再独立发行 |
| Web 宿主/CLI | 额外宿主形态 | 核心解耦后可作为第二个 `Platform` 实现 |
| 多窗口/多标签 | 交互形态 | 数据层保留窗口 label，UI 按需启用 |
| 100+ 条 RPC 命令 | Yaak 产品表面积 | 只保留你的 6–10 条核心命令 |

**默认不做清单：** 插件、Git、同步、CEF、Web 宿主、CLI、多窗口。每一项都要有明确的用户场景才打开。

### 1.3 把 Yaak 当参考，不当模板

只读这些文件，理解模式即可；不要整仓复制：

| 文件 | 读它为了理解 |
|---|---|
| `packages/platform/src/types.ts` | 宿主接口边界、capability 设计 |
| `crates/common/yaak-rpc/src/lib.rs` | 单 envelope、路由、事件 |
| `crates/common/yaak-rpc-schema/src/lib.rs` | 命令 schema + TS 生成 |
| `crates/yaak-models/src/query_manager.rs` | 读池 + 单写连接 |
| `crates/yaak-models/guest-js/store.ts` | 前端批量应用模型事件 |
| `crates-tauri/yaak-app-client/src/models_ext.rs` | outbox 轮询 + 本地快速通道 |
| `crates-tauri/yaak-app-client/capabilities/default.json` | 最小权限示例 |
| `.github/workflows/release-app.yml` | 三平台发布矩阵 |

Yaak 源码是 MIT；如果直接复制代码片段，保留版权/许可声明。更推荐**按模式重写**，避免把 Yaak 的领域假设带进来。

---

## 2. 最小架构

### 2.1 组件图

```mermaid
flowchart TB
  subgraph FE["前端：你的应用 UI"]
    UI["apps/desktop<br/>React + TypeScript"]
    STORE["model-store<br/>规范化缓存"]
    PLAT["packages/platform<br/>Platform 接口"]
  end

  subgraph SHELL["桌面壳：Tauri 2"]
    TAURI["apps/desktop/src-tauri<br/>窗口 / 权限 / 生命周期"]
    RPC["crates/common/rpc<br/>单命令路由"]
    EVT["事件分发<br/>model_writes / stream"]
  end

  subgraph APP["你的应用核心：不依赖 Tauri"]
    CMD["crates/app-commands<br/>用例 + Host trait"]
    CORE["crates/app-core<br/>领域模型 / 业务规则"]
    DATA["SQLite<br/>你的表 + outbox"]
  end

  UI --> STORE
  UI --> PLAT
  PLAT -->|"invoke rpc"| TAURI
  TAURI --> RPC
  RPC --> CMD
  CMD --> CORE
  CORE --> DATA
  DATA -->|outbox| EVT
  EVT -->|事件| PLAT
  PLAT --> STORE
```

### 2.2 仓库布局

```text
apps/
  desktop/                  # 你的 React 客户端
packages/
  platform/                 # Platform 接口 + tauri/fake 实现
  model-store/              # 规范化模型缓存
  ui/                       # 你的设计系统/基础组件
  shared/                   # 前端共享工具
crates/
  common/
    rpc/                    # 传输无关路由器
    rpc-schema/             # 你的命令 schema + ts-rs
    database/               # 连接池/迁移框架
  app-core/                 # 你的领域模型/业务规则；禁止 tauri
  app-commands/             # 用例层；依赖 app-core + Host
apps/desktop/src-tauri/    # Tauri 壳、命令适配、窗口、能力声明
```

没有 `crates/yaak-*`、没有 `plugins/`、没有 `crates-proxy/`、没有 `crates-cli/`。这些是 Yaak 的产品层，不是你的架构。

### 2.3 依赖规则

1. `crates/app-core` **禁止**依赖 `tauri`。
2. `crates/app-commands` 依赖 `app-core` + `Host` trait；**禁止**依赖 `tauri`。
3. `apps/desktop/src-tauri` 可以依赖 Tauri 与 `app-core`；反向禁止。
4. `apps/desktop` 不得 import `@tauri-apps/*`；只允许 `packages/platform/src/tauri`。
5. 所有 UI 可见命令必须在 `crates/common/rpc-schema` 声明；生成 TS 绑定并提交。
6. 数据库访问只能通过 `app-core` 的查询层；禁止 UI/命令层拼 SQL。
7. 大对象/大响应走 blob/流，不进普通 JSON IPC。

把这七条写进 `AGENTS.md` 和 PR 模板；能自动检查的（import 边界、schema 漂移）放进 CI。

### 2.4 你的应用接入点

用一个最小占位领域说明；把名字换成你的产品对象：

| 占位 | 替换为 | 例子 |
|---|---|---|
| `Workspace` | 顶层容器 | 项目/文档库/连接集合 |
| `Entry` | 主要条目 | 文档/书签/记录/任务 |
| `EntryDetail` | 详情视图 | 编辑器/预览/检查器 |
| `execute` | 主操作 | 运行/导出/打开/同步 |
| `Settings` | 应用设置 | 主题/路径/快捷键 |

### 2.5 最小命令集

第一版只保留这些；每条都对应一个真实 UI 动作：

| 命令 | 请求 | 响应 | 用途 |
|---|---|---|---|
| `app_metadata` | `{}` | 版本、schema 版本、capabilities | 启动握手 |
| `workspace_list` | `{}` | `Vec<Workspace>` | 首页/切换 |
| `entry_list` | `{ workspaceId }` | `Vec<Entry>` | 列表 |
| `entry_get` | `{ id }` | `Entry` | 详情 |
| `entry_upsert` | `{ entry }` | `Entry` | 新建/编辑 |
| `entry_delete` | `{ id }` | `()` | 删除 |
| `settings_get` | `{}` | `Settings` | 设置页 |
| `settings_set` | `{ patch }` | `Settings` | 保存设置 |
| `entry_execute` | `{ id }` | `ExecuteResult` | 你的主操作（可选流式） |

不要一开始就做 50 条命令。命令表膨胀后再按领域拆分。

### 2.6 最小数据模型

```sql
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  sort_priority REAL NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_entries_workspace_sort
  ON entries(workspace_id, sort_priority);

CREATE TABLE settings (
  id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

`payload_json` 让第一版保持领域无关；等字段稳定后再提列/加索引。不要为了“通用”把所有东西都塞进 JSON 后忘记查询性能。

### 2.7 新增一个功能的固定流程

1. 在 `app-core` 定义模型/业务规则。
2. 加迁移（有序、事务、可测试）。
3. 在 `app-core` 写查询/写入方法（走单写事务）。
4. 在 `rpc-schema` 声明命令 + 在 `app-commands` 写用例。
5. 在 `model-store` 加选择器，在 UI 加页面/组件。
6. 加测试：core 单测、命令集成、store reducer、E2E 一条路径。

这条流程就是“在架构上做应用”的全部。不要把业务逻辑塞进 Tauri command 或 React 组件。

---

## 3. 前端设计

### 3.1 Platform 接口

```ts
export interface Platform {
  readonly capabilities: PlatformCapabilities;

  rpc<T>(cmd: string, payload?: RpcPayload): Promise<T>;
  rpcStream<T, M>(
    cmd: string,
    payload: RpcPayload,
    onMessage: (message: M) => void,
  ): Promise<RpcStreamHandle<T>>;
  listen<T>(event: string, callback: (payload: T) => void): Unsubscribe;

  readonly window: PlatformWindow;
  readonly dialog: PlatformDialog;
  readonly files: PlatformFiles;
}
```

规则：

- 用 capability 表达能力，不用 OS 判断。
- 文件路径是不透明句柄；UI 只把后端给的路径传回 `files.url/readDir`。
- 错误在 platform 层归一化为 `{ code, message, details?, retryable? }`。
- 提供 fake 实现给 Vitest；Tauri 之外的实现不得引入 `@tauri-apps/*`。
- 不需要的能力（blobs、clipboard、tray）先不加接口，避免接口膨胀。

### 3.2 模型存储

```ts
type ModelStore = Record<ModelType, Record<ModelId, Model>>;
```

应用 `model_writes` 批次时：

- 一次批次只做一次顶层更新；每个受影响的桶只克隆一次。
- 过滤 `__proto__`/`constructor`/`prototype` 等危险 key。
- 按 `workspaceId` 过滤非当前工作区。
- 本地乐观更新用 300–500 ms 防抖；窗口关闭前 flush。
- 事件里的窗口 label 用于回声抑制，不要用时间戳猜。
- 删除工作区时前端修剪子树；后端只发工作区删除事件。

### 3.3 UI 与路由

- React 19 + TypeScript + Vite；TanStack Router；Jotai 或 Zustand（只选一套）。
- 最小路由：首页/工作区、条目详情、设置。
- 大列表虚拟滚动；稳定 key；不要把整棵树放在一个 atom。
- 命令面板、快捷键、焦点管理从第一天就做，后期补很痛。
- 编辑器只在需要时引入 CodeMirror 6；不要自研。

---

## 4. 后端设计

### 4.1 Tauri 壳只做四件事

1. 窗口/菜单/托盘/深链/单实例/窗口状态。
2. 注册 capability、启动管理器。
3. 把唯一 `rpc` command 接到 `RpcRouter`。
4. 管理宿主状态（DB、更新器、日志）并初始化。

业务逻辑不要写进 `lib.rs` 的 command 闭包。

### 4.2 RPC 总线

```rust
define_rpc! {
    AppCtx;
    commands {
        app_metadata(MetadataReq) -> AppMetadata,
        workspace_list(ListWorkspacesReq) -> Vec<Workspace>,
        entry_list(ListEntriesReq) -> Vec<Entry>,
        entry_get(GetEntryReq) -> Entry,
        entry_upsert(UpsertEntryReq) -> Entry,
        entry_delete(DeleteEntryReq) -> (),
        settings_get(GetSettingsReq) -> Settings,
        settings_set(SetSettingsReq) -> Settings,
    }
    async_commands {
        entry_execute(ExecuteEntryReq) -> ExecuteResult,
    }
    events {
        model_writes(Vec<ModelPayload>),
    }
}
```

Tauri 侧只注册一个 command：

```rust
#[tauri::command]
async fn rpc(
    window: tauri::WebviewWindow,
    router: tauri::State<'_, RpcRouter<AppCtx>>,
    cmd: String,
    payload: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let ctx = AppCtx { window };
    router.dispatch(&cmd, payload.unwrap_or_default(), &ctx)
        .await
        .map_err(|e| e.to_json_string())
}
```

要点：

- 命令 schema 是唯一来源；`ts-rs` 生成 TS；CI 检查漂移。
- 错误结构化，不要只返回字符串。
- 写命令带 `clientRequestId` 以支持重试幂等。
- 大响应走 blob/流；不要返回 JSON 字符串再让前端 parse。
- 单 envelope 的代价是命令级 ACL 变弱；在 router 内做参数校验/危险级别，不要只靠 Tauri command 白名单。

### 4.3 用例层与 Host trait

```rust
pub trait Host {
    fn client_id(&self) -> &str;
    fn db(&self) -> &QueryManager;
    fn blobs(&self) -> Option<&BlobManager>;
    fn app_version(&self) -> String;
}
```

`AppCtx` 在 Tauri 侧实现；测试/未来 CLI 实现自己的。用例层不拿 `AppHandle`、不拿窗口对象。

### 4.4 领域模块

第一版只做你的应用需要的：

- `app-core/models`：模型 + 查询 + 迁移。
- `app-core/services`：你的业务规则。
- `app-commands`：用例编排。

HTTP、Git、同步、插件都不进核心。将来需要时，把它们作为独立 crate/模块加在 `app-core` 旁边，而不是塞进壳层。

---

## 5. 数据设计

### 5.1 SQLite 访问模式

| 设置 | 建议 | 原因 |
|---|---|---|
| `journal_mode` | WAL | 读不阻塞写、写不阻塞读 |
| `synchronous` | NORMAL | 性能/耐久折中 |
| `busy_timeout` | 5 s | 避免瞬时锁失败 |
| 读连接 | 小池（如 20） | 并发查询 |
| 写连接 | 恰好 1 | 避免多个写连接排队占满池 |
| 外键 | 开启 | 级联删除一致性 |

不要跨阻塞 `get()` 持有 `Mutex`；不要把长事务放在 async runtime worker 上。长任务用 `spawn_blocking`。

### 5.2 迁移

- 版本化 SQL，嵌入二进制；事务执行；失败回滚并中止启动。
- 记录版本/描述/校验和；新项目要校验已应用迁移的校验和。
- 破坏性迁移前自动备份；开发/生产 DB 路径分离。
- 用旧 fixture DB 做升级测试。

### 5.3 变更发件箱

```sql
CREATE TABLE model_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  model TEXT NOT NULL,
  model_id TEXT NOT NULL,
  change TEXT NOT NULL,
  update_source TEXT NOT NULL,
  payload TEXT NOT NULL
);
```

写入路径：

```text
BEGIN IMMEDIATE
  业务表 upsert/delete
  INSERT model_changes
COMMIT
  → 本地窗口写入：内存通道快速发
  → 外部写入：轮询（如 1 s/批 200）
  → 前端批量应用
```

要点：

- outbox 与业务写入同事务；提交后才发事件，回滚丢弃。
- 游标用 `(created_at, id)`；定期清理历史。
- 事件是通知，不是事实源；启动时仍从 DB 水合。

### 5.4 Blob / 密钥（按需）

- 只有确实有大响应/附件才引入 blob 存储；否则不要增加第二套 DB。
- 需要密钥时：OS 密钥链 + 日志脱敏；数据库加密是可选增强，不是默认。
- 多窗口不是必需；但数据层保留 `window label`，将来打开多窗口不用重构。
- 文件镜像/Git 同步不属于底座；需要时单独设计校验和/三方合并/冲突 UI。

---

## 6. 跨平台设计

### 6.1 最小平台矩阵

| 项目 | Windows | macOS | Linux |
|---|---|---|---|
| WebView | WebView2 | WKWebView | WebKitGTK 4.1 |
| 建议最低版本 | Windows 10/11 | macOS 13+ | Ubuntu 22.04+ / Fedora 40+ |
| 架构 | x64 + arm64 | arm64 + x64 | x64 + arm64 |
| 包格式 | NSIS（可选 MSI） | app + DMG | AppImage / deb / rpm |
| 签名 | OV/EV 或 Azure Trusted Signing | Developer ID + 公证 | 可选包签名 + 校验和 |
| 主要坑 | SmartScreen/DPI/WebView2 | 公证/entitlements/traffic lights | WebKitGTK/NVIDIA/Wayland/glibc |

### 6.2 Windows

- 启动检测 WebView2；缺失/被策略禁用时给安装指引。
- 自绘标题栏处理 DPI、最大化边距、双击最大化。
- NSIS 默认；企业批量部署再构建 per-machine 安装包。
- 未签名会触发 SmartScreen；Windows 11 Smart App Control 可能直接阻止。签名尽早做。

### 6.3 macOS

- Developer ID 签名 + 公证；hardened runtime + 最小 entitlements。
- 若带 sidecar，每个可执行文件都要单独签名，否则可能被 SIGKILL。
- 自定义标题栏给 traffic lights 留位置；全屏/最大化要测。
- 最低版本（如 13.0）写进配置并用对应 SDK 构建；arm64/x64 分别构建。

### 6.4 Linux

- WebKitGTK 4.1 是硬依赖；不同发行版版本差异会影响渲染/输入。
- NVIDIA + WebKitGTK 的 DMABUF 有已知白屏/闪烁/resize 崩溃；先复现，再给用户 workaround 开关（如 `WEBKIT_DISABLE_DMABUF_RENDERER=1`），不要无条件全局设置。
- X11/Wayland 都测；输入法、拖拽、窗口装饰差异明显。
- 在旧发行版构建以获得较老 glibc 下限；在新发行版测试。
- 包格式先做 AppImage + deb；rpm/Flatpak 按发行需要加。

**CEF 不属于底座。** 只有当 WebKitGTK 无法满足你的应用验收时，才作为独立发行版引入；不要把 CEF 变成默认。

### 6.5 跨平台通用坑

- **Unicode IPC**：Yaak 代码注释记录 Linux 上非 ASCII 经 IPC 后字符串损坏，采用 `\uXXXX` 转义绕过。你的应用必须在三平台测试 CJK、emoji、组合字符、RTL；优先修传输，不要长期依赖转义。
- **输入法**：中文/日文 composition 期间不要触发快捷键。
- **字体**：CJK fallback；打包字体注意许可证。
- **高 DPI**：逻辑像素；100%/150%/200% 截图对比。
- **快捷键**：macOS Cmd/Option，Windows/Linux Ctrl/Alt。
- **路径**：Linux 大小写敏感、Windows 不敏感；不要用文件名当 ID。
- **单实例/深链**：第二次启动聚焦已有窗口；协议参数校验；Linux 注册 desktop file。

---

## 7. 安全基线

### 7.1 Tauri capability

- `withGlobalTauri: false`。
- 只开需要的权限：event、window、dialog、clipboard、opener、必要的 `fs` 读。
- `fs` scope 限制到应用数据目录；不要给任意路径读写。
- 不申请 `shell:execute`；外部打开走 `opener` 白名单。
- asset protocol scope 只允许响应/资源目录。

### 7.2 CSP 与 IPC

- 配置 CSP：`default-src 'self'`；`connect-src` 只允许 IPC/必要域名；禁止 `unsafe-eval`。
- 单 `rpc` 入口在 router 内做参数校验/危险级别；不要假设前端可信。
- 文件路径必须 canonicalize + 允许根目录。
- 可选启用 Tauri isolation pattern；注意 ESM/外部文件限制与性能开销。

### 7.3 更新与签名

- Tauri 更新器强制签名；公钥进配置，私钥离线备份。
- 私钥丢失 = 已安装用户收不到更新；必须双人保管。
- 更新 endpoint 仅 HTTPS；分阶段发布；保留上一版回滚包。
- macOS 公证、Windows 签名、sidecar 单独签名。

### 7.4 密钥与日志

- 密钥放 OS 密钥链；日志/诊断包脱敏。
- 数据库加密可选；启用前必须有恢复/导出流程。
- 崩溃报告默认关闭；用户显式开启才上传。

### 7.5 供应链

- lockfile；`cargo deny`/`cargo audit`、npm audit；SBOM。
- 最小依赖；构建环境固定版本；发布产物校验和。
- 不把第三方插件运行时放进第一版。

---

## 8. 构建、测试、发布

### 8.1 CI 流水线

| 阶段 | 内容 | Gate |
|---|---|---|
| Bootstrap | `npm ci`、`cargo fetch` | 依赖锁定 |
| Lint | ESLint/oxlint、`tsc --noEmit`、rustfmt、clippy | 零警告 |
| 单测 | Vitest、`cargo test` | 全绿 |
| 契约 | 重新生成 TS，`git diff --exit-code` | 无漂移 |
| 构建 | 三平台矩阵 | 产物可启动 |
| 签名 | macOS 公证、Windows 签名、Linux 校验和 | 仅 tag |
| 冒烟 | clean VM 安装/启动/升级/卸载 | 通过 |
| 发布 | 草稿 release + 更新 manifest | 人工确认 |

### 8.2 发布矩阵

```text
macOS:   aarch64-apple-darwin, x86_64-apple-darwin
Linux:   x86_64-unknown-linux-gnu, aarch64-unknown-linux-gnu
Windows: x86_64-pc-windows-msvc, aarch64-pc-windows-msvc
```

产物：

- macOS：`.app`、`.dmg`、更新用 `.app.tar.gz` + `.sig`。
- Windows：NSIS `-setup.exe` + `.sig`；需要时 MSI。
- Linux：AppImage + `.sig`；deb/rpm。
- 每个产物记录 SHA256、提交哈希、构建号。

### 8.3 测试策略

| 层 | 工具 | 覆盖 |
|---|---|---|
| Rust 单测 | `cargo test` | 领域逻辑、解析、合并 |
| Rust 集成 | 临时 SQLite | 迁移、outbox、并发写、级联删除 |
| 前端单测 | Vitest | store reducer、错误映射 |
| 契约 | schema 生成 + 快照 | 命令兼容 |
| E2E | WebdriverIO Tauri service | 启动、核心流程、升级 |
| 手动矩阵 | 真机/VM | NVIDIA、Wayland、IME、高 DPI |

E2E 至少有一条真桌面二进制路径，不要只测浏览器模式。

### 8.4 诊断

- 本地结构化日志 + 轮转；用户可导出诊断包。
- 默认脱敏 token/cookie/Authorization/密钥/请求体。
- 崩溃提示带诊断 ID；不上传遥测。

---

## 9. 风险登记册

| # | 风险 | 影响 | 概率 | 缓解 |
|---|---|---|---|---|
| R1 | 三平台 WebView 行为差异 | 高 | 高 | Platform 抽象；三平台 E2E；避免前沿 API |
| R2 | Linux WebKitGTK/NVIDIA 渲染 | 高 | 中 | 复现后提供 workaround；X11/Wayland 矩阵；CEF 仅作 fallback |
| R3 | 签名/公证拖慢发布 | 高 | 中 | Phase 0 采购证书；CI 预演；sidecar 单独签 |
| R4 | 更新密钥丢失/更新变砖 | 致命 | 低 | 私钥离线双备份；回滚包；分阶段发布 |
| R5 | 范围蔓延（把 Yaak 功能搬进来） | 高 | 高 | “默认不做清单”；每个功能先有用户场景 |
| R6 | SQLite 写锁/长事务 | 高 | 中 | 单写连接；短事务；阻塞线程；备份 |
| R7 | 大 payload IPC/内存 | 中 | 中 | blob/流/分块；上限；背压 |
| R8 | Unicode/路径/输入法 | 中 | 中 | 三平台矩阵；CJK/emoji/IME；canonicalize |
| R9 | 产品其实是浏览器 | 致命 | 视需求 | 先读附录 B；确认后改用 Electron/CEF |
| R10 | Fork Yaak 带来的升级/品牌债 | 中 | 高 | 新建仓库；只提取模式 |

---

## 10. 架构决策记录（ADR）

| ADR | 决策 | 理由 | 复查条件 |
|---|---|---|---|
| ADR-001 | 使用 Tauri 2.x | 包体/内存/Rust 后端 | 需要浏览器级渲染一致性 |
| ADR-002 | 新建仓库，不 fork Yaak | 干净、无产品 baggage、命令/模型属于你 | 时间极紧且接受技术债 |
| ADR-003 | 核心 crate 不依赖 Tauri | 可测试、可复用、防壳层耦合 | 出现无法解耦的平台 API |
| ADR-004 | 单 RPC envelope + schema 生成 | 契约单一来源、宿主可移植 | 需要命令级 ACL 或性能瓶颈 |
| ADR-005 | SQLite WAL + 单写 + outbox | 避免写锁排队；外部写入可发现 | 写吞吐成为瓶颈 |
| ADR-006 | Platform 接口 + capability | UI 与宿主解耦、可测试 | 接口膨胀到无法维护 |
| ADR-007 | 第一版不做插件/Git/同步/CEF/Web/CLI | 降低范围与维护成本 | 有明确用户场景 |
| ADR-008 | 更新必须签名 + 分阶段发布 | 供应链安全、可回滚 | 企业部署需要不同策略 |
| ADR-009 | 默认无遥测 | 隐私、本地优先 | 有明确可观测性需求且用户同意 |
| ADR-010 | 多窗口按需 | 数据层保留 label，UI 可后开 | 产品确实需要并排工作 |

---

## 11. TODO List

优先级：**P0** = 首个可运行版本前；**P1** = 首个公开发布前；**P2** = 发布后/可选。

### Phase 0 — 应用定义与架构验证（P0）

- [ ] **0.1 应用领域一页纸**：核心用户、3 个端到端场景、明确非目标。把第 2.4 节的 `Workspace/Entry/execute` 换成你的对象。DoD：评审通过并进 `README`。
- [ ] **0.2 功能开关决策**：多窗口、blobs、密钥、Git/同步、插件、Web/CLI 宿主、CEF 逐项决定 yes/no；默认 no。DoD：写入 ADR-007。
- [ ] **0.3 三平台 Tauri spike**：窗口 + 1 个 RPC + SQLite 迁移 + 文件对话框 + 更新产物；记录冷启动/RSS/包体。DoD：三平台可运行，数据进预算表。
- [ ] **0.4 采用方式 ADR**：新建仓库 vs fork。DoD：ADR-002 签字。
- [ ] **0.5 签名/更新预算**：Apple Developer、Windows 证书或 Trusted Signing、Linux 包签名；密钥托管人。DoD：采购/权限清单。
- [ ] **0.6 架构 gate**：依赖规则、命令 schema、迁移、发布清单进 PR 模板与 CI。DoD：新 PR 自动检查关键规则。

### Phase 1 — 最小骨架（P0）

- [ ] **1.1 初始化 monorepo**：npm/pnpm workspaces + Cargo workspace；TS strict；lint/format/clippy。DoD：`lint` 全绿。
- [ ] **1.2 建立目录与依赖规则**：`apps/desktop`、`packages/platform|model-store|ui`、`crates/common/{rpc,rpc-schema,database}`、`crates/{app-core,app-commands}`、`apps/desktop/src-tauri`。DoD：`app-core` 的 Cargo.toml 不含 `tauri`。
- [ ] **1.3 Tauri 壳**：单窗口、菜单、窗口状态、主题、单实例、深链（按需）。DoD：三平台启动/关闭/恢复。
- [ ] **1.4 Platform 接口**：`rpc`/`rpcStream`/`listen`/window/dialog/files/capabilities；Tauri adapter 唯一 import `@tauri-apps/*`。DoD：lint 能拦截违规 import。
- [ ] **1.5 RPC 总线**：schema + router + 单 `rpc` invoke + `ts-rs`；错误结构化。DoD：前端调用 `app_metadata` 成功，生成物提交。
- [ ] **1.6 日志与错误**：文件日志、轮转、脱敏、panic hook、诊断 ID。DoD：能导出诊断包。
- [ ] **1.7 CI 骨架**：三平台 lint/typecheck/unit/cargo test；契约漂移检查。DoD：PR 全绿。
- [ ] **1.8 三平台 hello build**：未签名安装包先跑通。DoD：三平台安装启动。

### Phase 2 — 数据底座（P0）

- [ ] **2.1 SQLite 访问层**：WAL、busy_timeout、外键、读池 + 单写；阻塞操作 `spawn_blocking`。DoD：并发读写下不卡 UI。
- [ ] **2.2 迁移系统**：嵌入 SQL、事务、版本/校验和、失败回滚、dev/prod 路径分离、迁移前备份。DoD：旧 fixture DB 升级测试。
- [ ] **2.3 应用模型**：`workspaces`/`entries`/`settings`（或你的领域对象）+ 索引；`payload_json` 先保持灵活。DoD：查询计划验证。
- [ ] **2.4 outbox**：`model_changes` 同事务写入、提交后发送、游标、批量、清理。DoD：外部写入 1 s 内出现在 UI。
- [ ] **2.5 前端模型 store**：规范化、批量应用、workspace 过滤、危险 key 过滤、乐观更新防抖、关闭前 flush。DoD：批量导入/编辑不卡顿。
- [ ] **2.6 blobs（按需）**：只有大对象场景才加；按 id 存取、分块、配额/GC。DoD：大文件不阻塞 UI。
- [ ] **2.7 密钥（按需）**：OS 密钥链、日志脱敏、同步排除 secret。DoD：密文落盘、明文不落日志。
- [ ] **2.8 备份/恢复**：DB 备份、损坏检测、恢复流程、用户提示。DoD：模拟损坏可恢复。

### Phase 3 — 你的第一条纵向切片（P0）

- [ ] **3.1 验收用例**：例如“打开工作区 → 新建条目 → 编辑 → 执行主操作 → 重启仍在”。DoD：评审通过。
- [ ] **3.2 UI 壳**：列表/详情/编辑器、命令面板、空态/加载/错误、键盘导航。DoD：核心流程不用鼠标也能走通。
- [ ] **3.3 命令用例**：`entry_list/get/upsert/delete` + `entry_execute`（按需流式）；无 Tauri 依赖的集成测试。DoD：命令全绿。
- [ ] **3.4 持久化**：模型写 + 历史/结果；杀进程后重启数据完整。DoD：崩溃恢复测试。
- [ ] **3.5 测试**：Rust 集成 + 前端 store 单测 + 三平台 E2E 一条主路径。DoD：CI 全绿。
- [ ] **3.6 失败路径**：离线、超时、取消、磁盘满、权限拒绝、无效输入。DoD：都有可理解提示。
- [ ] **3.7 首次运行**：引导、示例数据、空态、设置入口。DoD：新用户 3 分钟内完成第一个任务。

### Phase 4 — 平台硬化（P1）

- [ ] **4.1 Windows**：WebView2 检测、DPI、自绘标题栏、NSIS、SmartScreen 预演、arm64。DoD：干净 Win11 安装可用。
- [ ] **4.2 macOS**：最低版本、hardened runtime、entitlements、Developer ID、公证、traffic lights、arm64/x64。DoD：Gatekeeper 通过。
- [ ] **4.3 Linux**：WebKitGTK 4.1、X11/Wayland、NVIDIA workaround 开关、AppImage/deb、glibc 下限。DoD：Ubuntu 22.04/24.04 + Fedora 跑通。
- [ ] **4.4 文件与路径**：dialog/save/drag-drop/reveal、原子写、canonicalize、scope 校验。DoD：路径穿越测试被拒绝。
- [ ] **4.5 Unicode/IME/字体**：CJK、emoji、组合字符、RTL、中文输入法、字体 fallback。DoD：三平台输入/截图通过。
- [ ] **4.6 键盘与无障碍**：平台快捷键、焦点、对比度、屏幕阅读器、减少动效。DoD：关键流程键盘可完成。
- [ ] **4.7 性能预算**：冷启动、RSS、IPC、DB、大列表；基准脚本。DoD：达到预算或明确豁免。
- [ ] **4.8 多窗口/深链（按需）**：窗口 label、回声抑制、定向事件；二次启动聚焦。DoD：启用时两窗口不丢数据。

### Phase 5 — 打包、更新、发布（P1）

- [ ] **5.1 Bundle 配置**：dev/release 配置分离；图标、identifier、资源、最低版本。DoD：三平台产物命名一致。
- [ ] **5.2 CI 发布矩阵**：mac arm64/x64、Linux x64/arm64、Win x64/arm64；签名/公证；sidecar 单独签。DoD：tag 触发草稿 release。
- [ ] **5.3 更新器**：生成密钥、公钥进配置、私钥离线备份、HTTPS endpoint、更新产物签名。DoD：旧版本能升级。
- [ ] **5.4 发布清单**：版本/变更日志/校验和/SBOM/安装说明；clean VM 安装/升级/卸载。DoD：清单全勾。
- [ ] **5.5 回滚/灰度**：保留上一版、分阶段发布、服务端切回、失败提示。DoD：模拟更新失败可回退。
- [ ] **5.6 诊断/支持**：导出日志、脱敏、崩溃提示、支持 ID。DoD：支持人员能按 ID 定位。

### Phase 6 — 可选扩展（P2；默认不做）

- [ ] **6.1 领域模块**：HTTP/协议/导入/导出等，按用户场景逐个加；独立 crate，不进壳层。DoD：每个模块有单测/契约。
- [ ] **6.2 Git/同步**：只读镜像 → 三方合并 → 冲突 UI；先设计校验和与原子写。DoD：冲突不静默覆盖。
- [ ] **6.3 插件**：先做内置扩展点；确有生态再做 WASM/QuickJS；manifest 权限、超时、隔离。DoD：恶意插件测试被拒绝。
- [ ] **6.4 第二宿主**：Web/CLI 复用 `app-core` + 新 `Platform` 实现。DoD：核心无 Tauri 依赖。
- [ ] **6.5 CEF**：仅当 WebKitGTK 验收失败；独立 productName/identifier/更新通道。DoD：ADR-007 复查。
- [ ] **6.6 浏览器引擎**：若产品是浏览器，换 Electron/CEF 渲染层，不要套 Tauri。DoD：附录 B 的 POC 通过。

### Phase 7 — 发布前质量（P1/P2）

- [ ] **7.1 安全评审**：capability、CSP、asset scope、IPC 校验、路径穿越、更新、密钥。DoD：问题清零或豁免记录。
- [ ] **7.2 供应链**：lockfile、`cargo deny`/`cargo audit`、npm audit、SBOM、许可证。DoD：CI 持续执行。
- [ ] **7.3 浸泡测试**：8 小时大工作区、反复写、内存泄漏。DoD：RSS 稳定。
- [ ] **7.4 三平台 E2E 矩阵**：真机/VM；NVIDIA、Wayland、IME、高 DPI。DoD：主路径/升级路径全绿。
- [ ] **7.5 文档**：架构、ADR、开发/发布 runbook、隐私说明。DoD：新人能按文档跑起来。
- [ ] **7.6 发布 gate**：无 P0 bug；性能/崩溃达标；更新回滚演练；支持就绪。DoD：签字发布。

### 建议的第一个迭代

只做：`0.3` + `1.1`–`1.5` + `2.1`–`2.4` + `3.1`。  
目标：三平台可启动、RPC 可调用、数据可持久化、事件可跨窗口、第一条切片可跑通。不要在这一步碰插件、Git、CEF。

---

## 12. 发布前验收

- [ ] 三平台干净安装、启动、升级、卸载；数据保留符合预期。
- [ ] 离线启动/操作；断网错误可理解；恢复网络可重试。
- [ ] 大工作区（≥ 3000 条目）列表/搜索/切换不卡死。
- [ ] 两窗口（若启用）同时编辑不丢数据；关闭重开一致。
- [ ] CJK/emoji/IME/RTL 输入正常；三平台截图无错位。
- [ ] 高 DPI 100%/150%/200% 布局正常。
- [ ] 深链/单实例（若启用）正常；非法参数被拒绝。
- [ ] 更新成功、失败可回退、旧版本数据可读。
- [ ] capability 最小化；CSP 生效；路径穿越测试被拒绝。
- [ ] 日志/诊断包脱敏；无遥测默认。
- [ ] 签名/公证通过；校验和/SBOM 可查。
- [ ] 崩溃/迁移失败有恢复路径；备份/恢复演练过。

---

## 附录 A：Yaak 参考文件地图

| 目的 | 文件 |
|---|---|
| 宿主接口/capability 设计 | [`packages/platform/src/types.ts`](https://github.com/mountain-loop/yaak/blob/main/packages/platform/src/types.ts) |
| 单 RPC envelope | [`crates/common/yaak-rpc/src/lib.rs`](https://github.com/mountain-loop/yaak/blob/main/crates/common/yaak-rpc/src/lib.rs) |
| 命令 schema/TS 生成 | [`crates/common/yaak-rpc-schema/src/lib.rs`](https://github.com/mountain-loop/yaak/blob/main/crates/common/yaak-rpc-schema/src/lib.rs) |
| 读池/单写连接 | [`crates/yaak-models/src/query_manager.rs`](https://github.com/mountain-loop/yaak/blob/main/crates/yaak-models/src/query_manager.rs) |
| 前端事件 reducer | [`crates/yaak-models/guest-js/store.ts`](https://github.com/mountain-loop/yaak/blob/main/crates/yaak-models/guest-js/store.ts) |
| outbox 轮询/本地快速通道 | [`crates-tauri/yaak-app-client/src/models_ext.rs`](https://github.com/mountain-loop/yaak/blob/main/crates-tauri/yaak-app-client/src/models_ext.rs) |
| 最小权限示例 | [`capabilities/default.json`](https://github.com/mountain-loop/yaak/blob/main/crates-tauri/yaak-app-client/capabilities/default.json) |
| 三平台发布矩阵 | [`.github/workflows/release-app.yml`](https://github.com/mountain-loop/yaak/blob/main/.github/workflows/release-app.yml) |
| 发布 bundle 配置 | [`tauri.release.conf.json`](https://github.com/mountain-loop/yaak/blob/main/crates-tauri/yaak-app-client/tauri.release.conf.json) |
| 开发命令 | [`DEVELOPMENT.md`](https://github.com/mountain-loop/yaak/blob/main/DEVELOPMENT.md) |

**只看模式，不要整仓复制。** Yaak 源码是 MIT；复用代码片段时保留许可声明。

## 附录 B：如果应用其实是浏览器

Tauri 的系统 WebView 适合“本地可信 UI + 少量远程内容”，不适合作为多标签浏览器引擎：

- 浏览器需要每个标签/站点的进程隔离、沙箱、崩溃恢复、权限弹窗、下载、导航策略、证书错误处理。
- 在 Tauri 主 WebView 里加载任意第三方网页，会把高权限 IPC 暴露给不可信内容；capability 能降低风险，但不能把系统 WebView 变成 Chromium 浏览器。
- Electron 继承 Chromium 多进程模型，`BrowserWindow`/`WebContentsView` 更接近浏览器需求；CEF 也可行，但要自己做进程/权限/更新。
- 可复用的部分：Platform 抽象、RPC、SQLite/outbox、model store、三平台 CI/签名/更新。需要替换的是**渲染与进程模型**。
- 浏览器 POC 至少验证：3 个标签、一个标签崩溃不影响其他、权限请求、下载、导航、证书错误、自动更新、内存基线。

如果确认是浏览器，这不再是“Yaak 架构复用”问题，而是**浏览器引擎选型**问题；先做附录 B 的 POC，再决定 Electron/CEF。

## 附录 C：参考来源

**Yaak**
- 仓库：<https://github.com/mountain-loop/yaak>
- 开发指南：<https://github.com/mountain-loop/yaak/blob/main/DEVELOPMENT.md>
- 平台接口：<https://github.com/mountain-loop/yaak/blob/main/packages/platform/src/types.ts>
- RPC：<https://github.com/mountain-loop/yaak/blob/main/crates/common/yaak-rpc/src/lib.rs>
- RPC schema：<https://github.com/mountain-loop/yaak/blob/main/crates/common/yaak-rpc-schema/src/lib.rs>
- 查询管理器：<https://github.com/mountain-loop/yaak/blob/main/crates/yaak-models/src/query_manager.rs>
- 模型事件：<https://github.com/mountain-loop/yaak/blob/main/crates-tauri/yaak-app-client/src/models_ext.rs>
- 前端模型 store：<https://github.com/mountain-loop/yaak/blob/main/crates/yaak-models/guest-js/store.ts>
- capability：<https://github.com/mountain-loop/yaak/blob/main/crates-tauri/yaak-app-client/capabilities/default.json>
- 发布工作流：<https://github.com/mountain-loop/yaak/blob/main/.github/workflows/release-app.yml>

**Tauri / Electron / SQLite**
- Tauri 架构：<https://v2.tauri.app/concept/architecture/>
- Tauri capability：<https://v2.tauri.app/security/capabilities/>
- Tauri CSP：<https://v2.tauri.app/security/csp/>
- Tauri 更新器：<https://v2.tauri.app/plugin/updater/>
- Tauri Linux 图形问题：<https://v2.tauri.app/develop/debug/linux-graphics/>
- Tauri macOS 签名：<https://v2.tauri.app/distribute/sign/macos/>
- Tauri Windows 签名：<https://v2.tauri.app/distribute/sign/windows/>
- Tauri WebDriver：<https://v2.tauri.app/develop/tests/webdriver/>
- Electron 进程模型：<https://www.electronjs.org/docs/latest/tutorial/process-model>
- Electron 安全：<https://www.electronjs.org/docs/latest/tutorial/security>
- SQLite WAL：<https://www.sqlite.org/wal.html>

---

*v0.2：只保留架构，不移植 Yaak 产品功能。下一步是把 Phase 0 的 spike 数据填回预算/风险表，并确认你的应用领域对象。*
