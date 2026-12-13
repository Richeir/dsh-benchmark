# 基准任务与 runner 参考

> 状态：2026-11-22  
> 覆盖：任务文件格式、夹具、判卷、`bench` CLI、桌面端 runner 的 CLI/事件/产物  
> 相关：[开发与排障](DEVELOPMENT.md) · [基准运行集成](BENCHMARK_APP_INTEGRATION.md) · [可行性结论](BENCHMARK_FEASIBILITY.md)

---

## 1. 设计约束

- 任务是**确定性实验**：同一个任务文件、同一个生成器参数必须产出相同字节；runner 会记录 fixture 的 SHA-256。
- 任务是**可机判**的：判卷只看工作区文件、命令退出码和夹具导出的期望值，不解析模型自然语言。
- 判卷要能抓住“看起来完成”的作弊：例如只写答案但改坏了 `check.js`、或在 `src/` 里新增文件，必须判失败。
- `bench/` 不依赖 `apps/`、`packages/`、`crates/`；它是一套独立的 Node ≥ 22.6（推荐 24）+ `node:test` 包。22.6–22.17 运行 runner 时需要 `NODE_OPTIONS=--experimental-strip-types`。

---

## 2. 任务文件

位置：`bench/tasks/<id>.task.json`。每个文件一个任务，文件名不决定 id。

```json
{
  "id": "csv-sum",
  "title": "Aggregate an 8000-row CSV without drowning the context",
  "prompt": "The file data.csv ...",
  "fixture": { "generator": "largeCsv", "params": { "seed": 7, "rows": 8000 } },
  "verify": [{ "type": "fileEquals", "path": "answer.txt", "expect": "sum" }],
  "repeat": 1,
  "timeoutMs": 900000
}
```

| 字段 | 必填 | 约束 |
|---|---|---|
| `id` | 是 | 非空；只能是小写 slug（`a-z0-9` 开头，后续 `a-z0-9._-`）。 |
| `title` | 是 | 非空。 |
| `prompt` | 是 | 非空；不能以 `-` 或空白开头，不能含 NUL。prompt 会原样发进 DSH composer。 |
| `fixture.generator` | 是 | 必须是 `bench/src/fixtures/index.ts` 注册的生成器。 |
| `fixture.params` | 否 | 对象；未知参数由生成器各自拒绝。 |
| `verify` | 是 | 非空数组；每个 check 至少一个断言。 |
| `repeat` | 否 | 整数 1–100，默认 1。**runner 执行 `repeat` 次独立 attempt；任务判级严格（全部通过才 PASS）；见第 10 节。** |
| `timeoutMs` | 否 | 整数 1000–86400000，默认 900000（15 分钟）。 |

任务文件不允许未知字段，加载时会直接报错并指名文件/字段，避免拼写错误让任务悄悄失效。

---

## 3. 当前六个任务

| id | 生成器 | 判卷 | 默认超时 |
|---|---|---|---|
| `csv-sum` | `largeCsv` | `fileEquals answer.txt` | 15 分钟 |
| `config-hunt` | `configTree` | `fileEquals answer.txt` | 15 分钟 |
| `big-file-paging` | `deepModule` | `fileEquals answer.txt` | 15 分钟 |
| `noisy-test-triage` | `noisySuite` | `fileEquals failure.txt`、`fileEquals runner.js`、`command node runner.js` 退出 1 | 15 分钟 |
| `api-rename` | `symbolTree` | `contentHashes src`、`fileEquals check.mjs`、`command node check.mjs` 退出 0 | 30 分钟 |
| `gate-repair-loop` | `gatePipeline` | `command node check.js` 退出 0、`fileEquals answer.txt`、`fileEquals check.js`、`fileEquals package.json` | 40 分钟 |

`repeat` 在六个文件里都是 1。`bench list --json` 会输出完整的已验证任务对象。

---

## 4. 夹具生成器

六族夹具都由固定 seed 的 `mulberry32` PRNG 生成，不使用时间、随机 UUID 或系统环境。

| 生成器 | 参数（默认） | 关键导出 |
|---|---|---|
| `largeCsv` | `seed` 7、`rows` 20000、`targetRegion` EU、`regions` `["EU","US","APAC","LATAM"]`、`maxAmount` 10000 | `sum`、`rows`、`hits`、`targetRegion` |
| `configTree` | `seed` 21、`packages` 12、`env` production | `answer`、`value`、`decoy`、`source`、`key`、`env`、`layers` |
| `deepModule` | `seed` 23、`lines` 4200（最小 400）、`env` staging、`fnName` auditLimit | `answer`、`value`、`stale`、`legacy`、`fnName`、`env`、`tableName`、`lines` |
| `symbolTree` | `seed` 31、`files` 40（最小 3）、`from` parsePayload、`to` decodePayload | `final`（`[{path, sha256}]`）、`fixedFiles`、`checkSource`、`from`、`to`、`files` |
| `noisySuite` | `seed` 29、`tests` 2400（最小 200）、`failAt` 约为 62% 位置 | `failingName`、`failingIndex`、`tests`、`runnerSource` |
| `gatePipeline` | `seed` 53、`gates` 24（最小 2）、`probes` 12（最小 2）、`linesPerGate` 70、`seedValue` 7 | `answer`、`final`、`checkSource`、`manifestSource`、`gates`、`probes`、`fixes` |

任务文件可以覆盖默认参数；六个已发布任务使用的参数见各自的 `.task.json`（例如 `csv-sum` 用 8000 行，`api-rename` 用 12 个文件，`gate-repair-loop` 用 12 个 gate/40 个 probe）。

夹具生成器是 DAG：`fixtures/index.ts` → 具体 family → `internal.ts`。`internal.ts` 不反向引用其他模块。

---

## 5. 判卷检查类型

判卷实现是 `bench/src/verify.ts`，检查类型白名单在 `bench/src/types.ts` 的 `CHECK_TYPES`。所有路径都是 POSIX 相对路径，不能逃出工作区。

| type | 必需位置 | 期望值 | 语义 |
|---|---|---|---|
| `fileExists` | `path` | 无 | 文件存在且是普通文件。 |
| `fileMissing` | `path` | 无 | 路径不存在。 |
| `fileEquals` | `path` | `expect` / `text` / `lines` / `count` 之一 | 精确文本比较；CRLF 折叠为 LF，**允许且仅允许**一个尾随换行。 |
| `fileContains` | `path` | 同上 | 文件非空且包含期望子串。 |
| `fileLines` | `path` | 同上 | 每行 trim、丢弃空行后逐行相等。 |
| `countFiles` | `dir` | `count` 或 `expect` | 递归计数；可选 `prefix`、`suffix`、`extension` 过滤。 |
| `contentHashes` | `dir` | `expect` 且导出必须是 `[{path, sha256}]` | 递归比对精确文件集合与每个文件的 SHA-256；多一个嵌套文件也算失败。 |
| `command` | `command` | `exitCode`（默认 0） | 无 shell，参数数组；`command: "node"` 解析为当前 Node；默认 cwd 是工作区，超时 120 秒。 |

`expect` 的值来自夹具导出；`text`/`lines`/`count` 是字面量。一个 check 最多设置一个期望字段，否则加载失败。

`contentHashes` 会忽略 `.dsh-ops-update-<64 hex>.lock` 这类 update-lock sidecar，其他额外文件都不忽略。

`command` 只比较退出码，不采集 stdout/stderr；需要输出时让命令自己写文件，再用文件检查断言。

---

## 6. `bench` CLI

`bench/src/cli.ts` 是不依赖模型和宿主的任务机制 CLI：

```bash
npm run bench:list
npm run bench:list -- --json

npm run bench:prepare -- csv-sum
npm run bench:prepare -- csv-sum --out target/my-workspace --force
npm run bench:prepare -- csv-sum --json

npm run bench:verify -- csv-sum --workspace target/my-workspace
npm run bench:verify -- csv-sum --workspace target/my-workspace --json
```

等价于：

```bash
node bench/src/cli.ts list [--json]
node bench/src/cli.ts prepare <task-id> [--out <dir>] [--force] [--json]
node bench/src/cli.ts verify <task-id> --workspace <dir> [--json]
```

退出码：`0` 成功/判卷通过，`1` 判卷失败或运行错误，`2` 用法错误。`prepare` 默认在临时目录创建工作区；非空目录必须显式 `--force`，防止覆盖上一次运行。

---

## 7. 桌面端 runner

入口：`tools/bench/run.ts`，由 `npm run bench:desktop` 或 Tauri supervisor 启动。它不依赖 `bench` CLI，直接 import 同一套任务/夹具/判卷模块。

```bash
npm run bench:desktop -- --tasks csv-sum --timeout 300
npm run bench:desktop -- --preset "OPS (PTC)"
npm run bench:desktop -- --tasks config-hunt --root target/bench-desktop --run-id my-run
```

| 参数 | 作用 |
|---|---|
| `--tasks <ids>` | 逗号分隔的任务 id；默认整个语料。 |
| `--name <sweep>` / `--run-id <id>` | 产物目录名；`--run-id` 是 App 用的别名。两者都会被 slug 化，目录已存在则失败。 |
| `--root <dir>` | 产物根，默认 `target/bench-desktop`。App 传 `<app_data>/bench/runs`。 |
| `--events <file>` | NDJSON 事件路径，默认 `<sweep>/events.ndjson`。 |
| `--transcript <file>` | 合并各任务 transcript 的输出路径。 |
| `--port <n>` | CDP 端口，默认 9240。 |
| `--preset <label>` | 每个任务前在 UI 选择 agent preset，例如 `OPS (PTC)`。 |
| `--timeout <sec>` | 覆盖每个任务的 `timeoutMs`。 |
| `--source-home <dir>` | 凭据来源 `DSH_HOME`；默认 `$DSH_HOME` 或 `~/.dsh`。 |
| `--exe <path>` | 被测桌面端可执行文件。 |
| `--focus` | 把窗口带到前台；默认不抢焦点。 |
| `--no-minimize` | 不最小化窗口；默认最小化。 |
| `--no-stop` | 结束后不关 DSH，保留 profile `node_modules` 链接供检查。 |
| `--keep-credentials` | 保留复制进隔离 home 的 `.credentials.yaml`；仅 CLI 使用。 |
| `--json` | 把 sweep summary 打到 stdout。 |

App 传的参数是：`--root`、`--run-id`、`--tasks`、可选 `--preset`/`--source-home`/`--timeout`/`--exe`，以及非最小化时的 `--no-minimize`。

---

## 8. 事件、结果与产物

### 8.1 `events.ndjson`

一行一个 JSON 对象，`seq` 单调递增；事件只用于进度，最终以 `summary.json` / `result.json` 为准。

| kind | 关键字段 | 时点 |
|---|---|---|
| `run_start` | `taskIds` | 启动桌面端前。 |
| `task_start` | `taskId`、`workspace`、`repeat` | 每个任务开始。 |
| `attempt_start` | `taskId`、`attempt` | 每次 attempt 开始；attempt > 1 会先重建夹具。 |
| `session_created` | `taskId`、`attempt`、`sessionId`、`cwd` | 找到新 session 文件后。 |
| `prompt_sent` | `taskId`、`attempt` | 任务 prompt 已写入 composer 并发送。 |
| `turn_end` | `taskId`、`attempt`、`completed`、`timedOut`、`aborted`、`reason` | session 出现 `turn/end`，或超时/取消。 |
| `verify` | `taskId`、`attempt`、`passed` | 判卷完成。 |
| `attempt_end` | `taskId`、`attempt`、`ok`、`cancelled`、`tokens` | 每次 attempt 结束。 |
| `attempt_error` | `taskId`、`attempt`、`error` | attempt 抛出异常。 |
| `task_end` | `taskId`、`ok`、`cancelled`、`passed`、`attempts`、`tokens` | 每个任务结束（聚合判级）。 |
| `cancel_requested` | `signal` | 收到 SIGINT/SIGTERM。 |
| `error` | `message` | sweep 级异常。 |
| `run_end` | `ok`、`passed`、`failed`、`cancelled`、`error` | 收尾。 |

App 通过 `bench://event` 把同一 payload 推给 UI；`benchmark_run_events` 可分页读取 `events.ndjson` 全量（默认 200、上限 5000），`benchmark_run_get` 只回读最后 200 行作为兜底。

### 8.2 产物目录

```text
<root>/<run-id>/
  summary.json              # sweep 结果；失败也会尽量写
  events.ndjson
  control.json              # runId/runHome/userData/cdpPort/spikeMeta/dshPid
  cdp.ndjson                # CDP 事件
  tasks/<task-id>/result.json        # 任务级聚合：repeat/attempts/passedCount/passRate + 末次 attempt 指标
  tasks/<task-id>/transcript.json    # 各 attempt transcript 的合并
  tasks/<task-id>/attempts/<n>/      # 每次 attempt 的 result.json + transcript.json
  workspaces/<task-id>/     # 夹具 + 被测工作区
  home/                     # 隔离 DSH_HOME：sessions/storages/profiles
  userdata/                 # 隔离 Electron userData
  spike/desktop/            # meta/stdout/stderr/stop/cdp-targets/cdp-version/procs/screenshots
  runner.log                # 仅 App supervisor 启动时写入 stdout/stderr
```

- `summary.json` 的 `app` 记录桌面版版本、DSH build commit、update channel、Electron/Chromium、profile patch/cordis 的 SHA-256 前 16 位。
- `result.json` 记录任务耗时、tokens、turns/steps/tool calls、session 路径/cwd、夹具 SHA、UI 证据和判卷 checks。
- App 的 `benchmark_artifact_read` 只允许 `transcript`、`result`、`answer` 三类，最多 256 KB，并拒绝越界路径。
- 手动 `benchmark_run_delete` 与 `retain_runs` 自动清理都先删产物目录再删行；文件删除失败时行保留、可重试，不产生孤儿目录。

### 8.3 隔离与清理

- `createIsolatedHome` 复制 `.credentials.yaml`、`.anonymous-user-id`、`profiles/desktop` 的配置文件和 `node_modules` 链接；workspace store 只包含本次任务的 workspace。
- 默认结束后跑 `stop.ts`：优先 CDP `Browser.close`，失败再 `taskkill /T /F`，并检查本实例的进程/端口/userData 锁残留。
- 凭据文件在正常结束和取消后都会删除；`--keep-credentials` 是唯一例外。
- App supervisor 在 Windows 用 Job Object、在 macOS/Linux 用独立进程组（SIGTERM，宽限期后升级 SIGKILL）取消整棵进程树；runner 自己的 SIGINT/SIGTERM 清理仍覆盖 CLI 直接运行。

### 8.4 手动镜像到 DSH Session 列表

`tools/bench/mirror.ts` 把一个已完成 sweep 的 session 和 `session_projcache` 复制进用户的 `DSH_HOME`，并合并 workspace 行。它不启动/关闭 DSH，也不会自动执行。

```bash
node tools/bench/mirror.ts --sweep target/bench-desktop/<sweep> --dry-run
node tools/bench/mirror.ts --sweep target/bench-desktop/<sweep>
```

| 参数 | 作用 |
|---|---|
| `--sweep <dir>` | sweep 目录；默认 `target/bench-desktop` 下最新的含 `summary.json` 目录。 |
| `--home <dir>` | 目标 `DSH_HOME`；默认 `$DSH_HOME` 或 `~/.dsh`。 |
| `--title-prefix <text>` | workspace 标题前缀；默认沿用 run 里的 title。 |
| `--force` | 覆盖已存在的 session/cache。 |
| `--dry-run` | 只打印计划，不写文件。 |
| `--json` | 以 JSON 输出计划/结果。 |

执行前必须关闭 DSH，否则它退出时可能用自己的 workspace store 覆盖合并结果；命令会在写入前备份 `workspace.json` 为 `.bak-bench-<timestamp>`。镜像后的 session 仍指向 sweep 的 `workspaces/<task-id>`，删除 sweep 会让这些 Session 失效。

---

## 9. 新增任务

1. 新建 `bench/tasks/<id>.task.json`；`id` 用 slug，确保 `prompt` 不以 `-`/空白开头。
2. 优先复用现有生成器；用 `npm run bench:list`、`bench:prepare`、`bench:verify` 手工验证任务可物化、可判卷。
3. 更新 `bench/test/tasks.test.ts`：它断言当前六个 id 的精确列表，并在 `solve` 里处理特殊任务的正确答案；新任务必须加入对应分支。
4. 更新 `bench/test/fixtures.test.ts`：`MIGRATION_HASHES` 按 task id 锁定 fixture 指纹；新任务要么补自己的哈希，要么明确调整这条迁移测试的语义。
5. 若新增生成器：在 `bench/src/fixtures/` 加 family、在 `fixtures/index.ts` 注册并导出；同时补 `SMALL`/`ALL_GENERATORS`、确定性测试和逃逸路径测试。
6. 跑 `npm run bench:test` 与 `npm run bench:typecheck`。App 的任务目录直接读 `bench/tasks`，不需要重新生成绑定；但打包后的分布形态仍未解决（P3）。

## 10. 已知限制

1. **`repeat` 执行语义**：✅ 已落地（2026-12-13）。runner 执行 `repeat` 次独立 attempt（每次重建夹具），聚合 `attempts`/`passedCount`/`passRate` 入 `summary.json`/`result.json`；任务判级严格（全部通过才 PASS），UI 显示 pass@N。
2. **App 只允许一个 running run**：`benchmark_run_start` 遇到已有 running 行会拒绝；CLI 并行需要独立 `DSH_HOME`、userData 和 CDP 端口。
3. **supervisor 跨平台**：Windows（Job Object）与 macOS/Linux（进程组）都已实现；CI 覆盖三平台。实机基准验证仍只有 Windows 记录（DSH 桌面端只有 Windows 安装版；其他平台需 `dshExe`）。
4. **事件不进配置文件**：`events.ndjson` 仍是事件事实源；`benchmark_run_events` 提供分页读取（默认 200、上限 5000）。
5. **DSH Session 导出 RPC**：✅ 已落地（2026-12-13）。`benchmark_export_session` 经 `tools/bench/mirror.ts` 镜像 run 的 session 到 DSH home；需先关闭桌面端。
6. **transcript/answer 预览是文本读取**：不做二进制/大文件分块；超大文件会被截断。
7. **真实运行有成本**：全量六任务会真实调用模型；UI 强制勾选费用确认。
