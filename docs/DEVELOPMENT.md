# 开发、测试与排障

> 状态：2026-12-13  
> 适用：开发机与测试机；CI 已配置（`.github/workflows/ci.yml`）：绑定漂移 + typecheck/build + Vitest + bench 测试 + cargo 测试，三平台。  
> 相关：[架构](architecture.md) · [基准任务与 runner](BENCHMARK_TASKS.md) · [基准运行集成](BENCHMARK_APP_INTEGRATION.md)

---

## 1. 环境准备

| 依赖 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 10/11 x64 | 真实基准运行目前只支持 Windows：进程树取消依赖 Job Object，被测 DeepSeek Harness 桌面端目前只有 Windows 安装版。Tauri 应用本身保留 macOS/Linux 构建配置，但这两端没有实机验证。 |
| Node.js | **>= 22.6**（preflight 下限），推荐 24 | `bench/`、`tools/bench/`、`tools/spikes/` 直接运行 TypeScript，没有构建步骤。原生类型剥离在 Node 23.6/22.18 起默认开启；22.6–22.17 需要 `NODE_OPTIONS=--experimental-strip-types`，否则 runner 会因无法识别 `.ts` 失败。 |
| Rust | **>= 1.90**，edition 2024 | `rust-version` 在 `Cargo.toml` 中声明。 |
| Tauri 2 前置 | WebView2、MSVC Build Tools | 以 Tauri 2 官方 Windows 前置为准；打包还需要 NSIS 工具链（`tauri build` 会处理）。 |
| DeepSeek Harness | 已安装桌面版 | 真实运行需要它的可执行文件与一个已登录的 `DSH_HOME`（至少含 `.credentials.yaml`）。默认 exe 路径见 `tools/spikes/launch.ts`，可用 `--exe` 或运行设置覆盖。 |
| npm | 随 Node 安装 | 仓库用 `package-lock.json`；虽然存在 `pnpm-workspace.yaml`，当前脚本都以 npm 为准。 |

不需要重新构建或打包 DeepSeek Harness；基准测的是已安装的官方桌面版。

---

## 2. 首次启动

```bash
npm install
npm run bindings          # 由 Rust 生成 packages/shared/src/generated
npm run typecheck
npm run build
```

两种宿主：

```bash
npm run dev               # Vite + 浏览器内存宿主，不能跑基准
npm run tauri:dev         # Tauri 窗口，配置文件 + 基准 runner
```

浏览器宿主用于快速看 UI；数据只在内存里，`benchmark_run_*` 命令会明确报错。基准页只在 Tauri 宿主下可用。

完整静态检查：

```bash
npm run check             # 前端 typecheck + store typecheck + 两个 bench typecheck + build + cargo check + vitest
```

它跑 typecheck、build、cargo check 和 `ModelStore` Vitest；不跑 bench 与 cargo 测试，那些见下一节。

其他验证入口：`npm run e2e`（无头 UI E2E，需要 Edge/Chromium，可用 `E2E_EXE` 覆盖）、`npm run perf:baseline`（性能基线快照，写 `target/perf-baseline.json`）、`npm run bench:test`、`cargo test --workspace`。

---

## 3. 测试

| 命令 | 覆盖 | 备注 |
|---|---|---|
| `npm run bench:test` | 夹具、任务 schema、判卷、runner 协议与聚合判级 | 2026-12-13 实测 **33 passed**。 |
| `cargo test --workspace` | outbox、命令层、supervisor、preflight、日志 | 2026-12-13 实测 **38 passed**。supervisor 集成测试只在 Windows 编译运行并 spawn `node`；unix 进程组取消测试只在 macOS/Linux 运行。 |
| `cargo test -p app-core -p app-commands -p bench-runner -p app-rpc-schema --jobs 1` | 同上，避开 Tauri 壳的测试二进制链接 | 2026-12-13 实测 **36 passed**。若整仓测试遇到页面文件不足，用这条。 |
| `npm run bench:typecheck` | `bench/` 与共享夹具 | `tsc -p bench/tsconfig.json`。 |
| `npm run bench:desktop:typecheck` | `tools/bench/`、`tools/spikes/`、`tools/perf/`、`tools/e2e/` | `tsc -p tools/bench/tsconfig.json`。 |
| `npm run typecheck` | React/TS 前端 | 类型检查与构建。 |
| `npm run typecheck:store` | `packages/model-store` 源码与测试 | `tsc -p packages/model-store/tsconfig.json`。 |
| `npm run test` | `ModelStore` reducer（Vitest） | 2026-12-13 实测 **5 passed**。 |
| `npm run e2e` | 无头 UI E2E（Vite dev server + 内存宿主） | 2026-12-13 实测 **8/8 步通过**；Tauri 窗口 E2E 仍缺。 |

几条约束：

- 夹具测试会校验六个任务文件的 fixture 指纹；改夹具参数或生成器会改变指纹，相关迁移哈希测试必须一起更新。
- `bench-runner` 的 supervisor 测试使用 `crates/bench-runner/tests/fake_runner/*`，不启动真实 DSH，也不消耗 token。
- 真实任务冒烟会产生模型费用，不属于默认测试套件；见 [BENCHMARK_TASKS.md](BENCHMARK_TASKS.md)。

---

## 4. 环境变量

| 变量 | 读取方 | 作用 | 默认 |
|---|---|---|---|
| `DSH_BENCH_REPO_ROOT` | `crates/bench-runner` | 显式指定包含 `tools/bench/run.ts` 的仓库根；不设时从 cwd 和 exe 目录向上查找。 | 自动查找 |
| `DSH_BENCH_NODE` | `crates/bench-runner` | Node 可执行文件路径。 | `node`（PATH） |
| `DSH_BENCH_RUNNER` | `crates/bench-runner` | 默认 runner 脚本覆盖。运行设置里的 `runnerPath` 优先。 | `<repo>/tools/bench/run.ts` |
| `DSH_HOME` | runner / profile inspect | 未显式传 `--source-home` 时的凭据来源 home。 | `~/.dsh` |
| `DSH_EXE` | `tools/spikes/launch.ts` | 被测桌面端可执行文件。App 通过 `--exe` 传入运行设置里的路径优先。 | 代码中的安装路径 |
| `DSH_RUNS_DIR` | `tools/spikes/launch.ts` / `stop.ts` | spike 产物根；runner 会把它设为 `<run>/spike`。 | `target/spike-runs` |
| `RUST_LOG` | `env_logger` | Rust 日志过滤级别。 | `info` |

`TS_RS_EXPORT_DIR` 已由 `.cargo/config.toml` 固定到 `packages/shared/src/generated`，不要手动覆盖。

---

## 5. Spike / 诊断脚本

`tools/spikes/` 是 runner 的底层驱动，也是手工排查桌面端的入口。全部是 TypeScript，直接 `node tools/spikes/<name>.ts` 运行。

| 脚本 | 用途 |
|---|---|
| `launch.ts` | 启动已安装桌面端；隔离 `DSH_HOME`/userData、可选 CDP 端口、stdout/stderr 重定向到文件、进程树快照。输出 `meta.json`。 |
| `cdp.ts` | 裸 CDP：targets/eval/audit/click/fill/key/wait/shot/watch。模式参数要放在 flag 前面（`cdp.ts audit --port 9227`）。 |
| `run-task.ts` | 新会话 → 选 preset → 发 prompt → 等 `turn/end` → 校验 session；退出码即 verdict。 |
| `session-reader.ts` / `session-dump.ts` | 解码多帧 zstd session，索引记录类型、cwd、preset、token。 |
| `stop.ts` | 优先 CDP `Browser.close`，失败再 `taskkill /T /F`；检查本实例进程/端口/userData 锁残留，并清洗日志里的 token。 |
| `asar.ts` | 只读解包官方 `app.asar`（`cat` / `list`），不修改安装包。 |
| `uia-probe.ps1` | Windows UIA：windows/tree/find/invoke/value，原生对话框/菜单的兜底。 |
| `focus.ps1` | 前台激活窗口；截图前需要窗口可见时使用。 |
| `tools/bench/mirror.ts` | 把一个 sweep 镜像到用户 `~/.dsh` 的 Session 列表；手动操作，先关闭 DSH。 |
| `tools/perf/baseline.ts` | 性能基线：runner 启动计时、应用冷启动与 RSS 采样；写 `target/perf-baseline.json`。 |
| `tools/e2e/ui.ts` | 无头 UI E2E：Vite dev server + 内存宿主 + Edge/Chromium；`E2E_EXE` 可覆盖浏览器。 |

这些脚本的产物默认在 `target/spike-runs/<name>/`，可用 `DSH_RUNS_DIR` 覆盖。真实基准 runner 会复用 `launch.ts`、`stop.ts` 和 `session-reader.ts`。

---

## 6. 数据与产物位置

| 内容 | 位置 |
|---|---|
| 应用配置 | 用户主目录下的 `~/.tranquillitatis-lab/dsh-benchmark/`（`settings.json`、`test-presets.json`、`bench-settings.json`、`bench-runs/`、`changes.jsonl`；旧 `~/.dsh-benchmark/` 启动时迁移） |
| 应用基准产物 | `<app_data_dir>/bench/runs/<run-id>/` |
| CLI 基准产物 | `target/bench-desktop/<sweep>/`（`--root` 可改） |
| Spike 产物 | `target/spike-runs/<name>/`（`DSH_RUNS_DIR` 可改） |
| 前端生成类型 | `packages/shared/src/generated/` |

配置文件、产物目录结构和事件格式见 [BENCHMARK_TASKS.md](BENCHMARK_TASKS.md) 与 [architecture.md](architecture.md) 第 7 节。

---

## 7. 常见故障

| 现象 | 原因 | 处理 |
|---|---|---|
| `no supervisor is available (node and tools/bench/run.ts must be reachable)` | 不在 Windows，或找不到仓库根/Node | 在 Windows 上运行；设置 `DSH_BENCH_REPO_ROOT` 与 `DSH_BENCH_NODE`。 |
| `benchmark runner script is missing` | 运行设置的 `runnerPath` 指向不存在的文件 | 清空设置，或指向真实的 `tools/bench/run.ts`。 |
| `source DSH home has no .credentials.yaml` | 凭据来源 home 未登录 | 用桌面端登录一次，或把 `sourceHome` 指到已登录的 `DSH_HOME`。 |
| `Node.js 22.6+ ... is required` | Node 太旧 | 升级 Node；必要时用 `DSH_BENCH_NODE` 指向新版本。 |
| `configured DSH executable does not exist` | `dshExe` 设置失效 | 修正运行设置，或留空让 launcher 解析。 |
| 任务目录为空 | 仓库根没有 `bench/tasks` | 从仓库根启动 Tauri，或修正 `DSH_BENCH_REPO_ROOT`。 |
| 运行显示失败且没有摘要 | runner 在写 `summary.json` 前退出 | 看 `<run>/runner.log` 尾部；详情页会显示最后 2 KB。 |
| 应用启动后历史里出现 failed 的 running 记录 | 上一进程退出时仍有 running 行 | 启动时 `fail_stale_benchmark_runs` 会标 failed；这是预期行为，不是新失败。 |
| 启动第二实例/第二次运行被拒 | 同一 App 内只允许一个 running run；DSH 单实例锁按 userData | 等当前运行结束。两个 Tauri 进程不会被应用主动阻止，但会共享同一 DSH userData/端口，必须避免；CLI 并行要同时隔离 `DSH_HOME`、userData 和 CDP 端口。 |
| 取消后仍有 DSH 进程 | runner 被强杀，未走到自身清理 | supervisor 会跑 `stop.ts` 兜底并删除隔离 home 的凭据；仍残留时用 `target/.../control.json` 里的 pid/端口人工排查。 |
| 浏览器预览里基准页不可用 | memory host 没有进程/文件能力 | 用 `npm run tauri:dev`。 |
| 类型不匹配或生成文件漂移 | Rust schema 改了但没重新生成 | `npm run bindings`，提交生成目录。 |

路径类设置会拒绝相对路径；`retainRuns` 上限 1000，`0` 表示不清理。

---

## 8. 改动落点

| 要改什么 | 必须一起改的地方 |
|---|---|
| 新增 RPC 命令 | `crates/common/rpc-schema/src/lib.rs` → `crates/app-commands/src/lib.rs` → `apps/desktop/src-tauri/src/rpc.rs` 注册 → `npm run bindings` → UI |
| 新增模型/字段 | `crates/app-core/src/models.rs`、`crates/app-core/src/db.rs` 读写；JSON 没有迁移文件，新字段用 `#[serde(default)]`，删字段在 bootstrap 清理遗留数据 |
| 新增页面 | `apps/desktop/src/App.tsx` 菜单与页面；数据走 `platform.rpc`，不要直接 import `@tauri-apps/*` |
| 让浏览器宿主不崩 | `packages/platform/src/memory.ts` 同步实现或明确报“仅桌面宿主可用” |
| 新增基准任务 | `bench/tasks/<id>.task.json`；新生成器还要 `bench/src/fixtures/`、注册表和测试 |
| 改 runner 协议 | `tools/bench/protocol.ts`、`tools/bench/test/protocol.test.ts`、`crates/bench-runner` 读取侧与集成文档 |

错误已结构化：`rpc` 返回 `Result<Value, RpcError>`（`{ code, message, details?, retryable }`），`app-commands` 用 `From<Error>` 映射，前端 `Platform.rpc` 归一化为 `RpcError`。新增错误类别时同步更新映射与 `docs/architecture.md` §6.5。

---

## 9. 文档维护

- 代码与文档冲突时以代码为准，并在同一个改动里更新文档。
- `architecture.md` 记录已写进代码的现状；设计蓝图、可行性结论和 TODO 不是状态快照。
- 改测试数量、命令、环境变量、产物路径时，同步更新本页与 `README.md`。
