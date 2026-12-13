# DSH Desktop 真实 E2E 测试 TODO

> 状态：待办清单（2026-11-14）  
> 目标：对安装版 DeepSeek Harness 桌面端做真实、可重复、可判定的测试  
> 关联：[`BENCHMARK_FEASIBILITY.md`](./BENCHMARK_FEASIBILITY.md)  
> **实施状态（2026-11-22）**：M1 spike 和基准 runner 的 P0–P2 已落地（见 [BENCHMARK_APP_INTEGRATION.md](BENCHMARK_APP_INTEGRATION.md)）；本清单描述的是 **M2+ 的完整桌面 E2E**，包括原生交互、CI、跨平台和全量用例矩阵。未勾选条目仍是计划，不是已实现能力。当前 runner 的参数/事件/产物见 [BENCHMARK_TASKS.md](BENCHMARK_TASKS.md)。2026-11-22 已逐条对照代码复核：完成项已勾选（**已完成**），未全达成的以 **部分** 标注缺口。

---

## 0. “真实测试”的定义

- 启动**安装版 Electron**，不是 `dsh web`、不是 `dsh headless`。
- 驱动**真实 UI**和必要的原生交互（对话框、菜单、托盘、更新）。
- 采集**真实日志/产物**：CDP console、session、crash、plugin-operations、截图。
- 每次 run 可隔离、可重复、可判定；失败能归因。
- 只把 desktop-only 行为算作桌面端指标；共享后端的测试不要重复做。

当前范围先固定 Windows x64 + `0.2.2-rc.3`；macOS/Linux 后续再开。

### 0.1 被测对象与打包边界

- **被测对象**：已安装的官方桌面版 `D:\Software\DeepSeek Harness\DeepSeek Harness.exe`（`0.2.2-rc.3`）。直接启动，**不需要重新构建或打包 DSH**。
- **测试 harness**：本仓库的 Tauri 应用；本地 `npm run tauri:dev` 即可，只有分发/CI 才 `npm run tauri:build`。
- **CDP driver**：本地用仓库内 Node + `playwright-core`；只有分发/CI 才需要固定并打包 Node/Playwright 版本。
- **只有测未发布的 DSH 源码改动**才需要构建 DSH；测官方版不需要。
- 不修改官方 `app.asar`；配置走 `~/.dsh/profiles/desktop/cordis.patch.yml` 或 UI。

### 0.2 当前可直接使用

- 启动命令（CDP 已实测可用，见 1.1；stdout/stderr 要重定向成文件 fd，别用管道，读端先退出会把应用一起堵住）：
  ```powershell
  & "D:\Software\DeepSeek Harness\DeepSeek Harness.exe" --remote-debugging-port=9222
  ```
- 版本：桌面 runtime `0.2.2-rc.3`；npm 全局 `dsh` 仍是 `0.2.2-rc.1`，不要用 npm shim 代替桌面 runtime。
- 默认 profile 仍是 `ptc`；测 `ops-ptc` 要改 profile 或在 UI 里选。

---

## 1. 先做 5 个 Spike（3–5 天）

任何一个失败都要改路线，先不要排后面的开发。

| # | Spike | 要回答的问题 | 失败后的退路 | 结果（2026-11-14 实测，详见 1.1） |
|---|---|---|---|---|
| 1 | 安装版 CDP | `DeepSeek Harness.exe --remote-debugging-port=9222` 能否连上 renderer；`devTools: !app.isPackaged` 是否阻断 | Windows UIA / 合成输入，难度和成本大幅上升 | **GO**：裸 WebSocket 直连 page target 可 evaluate / 输入 / 截图，不需要 `--remote-allow-origins`，`devTools` 不阻断 |
| 2 | 日志捕获 | 管道启动能否拿到 Electron/host stdout；`--enable-logging=file` 是否可用；crash/ops/session 是否够用 | 只靠 CDP + session，诊断能力下降 | **GO（有边界）**：fd 重定向可用；packaged 无 Chromium 文件日志；host 日志确认只有 64 KiB 尾部；本机无 crash 日志、ops 日志路径与假设不同 |
| 3 | 数据隔离 | `--user-data-dir` 是否隔离 Electron 状态；`DSH_HOME` 是否能传给 desktop-host；能否并行两个实例 | 单实例串行；或每个 run 一个 Windows 用户/VM | **GO**：`DSH_HOME` 透传到 host argv，独立 userData 可并行两实例，单实例锁按 userData；CDP 关停无残留 |
| 4 | 选择器 | renderer 是否有 `data-testid` / ARIA role；没有的话是否推上游加测试钩子 | 文本/结构选择器，脆弱且维护成本高 | **CONDITIONAL**：testid 为 0，靠 role + `aria-label` 前缀匹配可跑核心流程；类名是 build hash，建议推上游 |
| 5 | 原生交互 | 文件对话框、菜单、托盘、更新确认，UIA 能否稳定驱动 | 原生部分改人工验收，不做全自动 | **部分 GO**：窗口 caption 按钮可 UIA `Invoke`，UIA 可读 web 树（需二次查询）；`#32770` 对话框 / 菜单 / 托盘 / 更新确认未验证 |

### 1.1 Spike 结果（2026-11-14 实跑，Windows x64，官方安装版 0.2.2-rc.3）

可重复脚本在 `tools/spikes/`，TypeScript：`launch.ts`（启动 + 日志 fd 重定向 + 进程树快照 + CDP 等待）、`cdp.ts`（裸 CDP：targets/eval/audit/click/fill/key/wait/shot/watch）、`run-task.ts`（新会话 → 选预设 → 发任务 → 等完成 → session 记录校验，exit code 即 verdict）、`session-reader.ts` + `session-dump.ts`（session 记录解码与索引）、`stop.ts`（关停 + 本实例残留校验 + 日志脱敏）、`asar.ts`（只读解包官方 `app.asar`，未修改安装包）、`uia-probe.ps1`（UIA windows/tree/find/invoke/value）、`focus.ps1`（前台激活）；共享形状集中在 `types.ts`（run 元数据、CDP target/event、session 扫描结果、`result.json` 形状）。脚本直接 `node tools/spikes/<name>.ts` 跑，靠 Node 内置类型剥离（实测 Node 24.11，需要 >= 22.18），没有构建步骤；`tools/spikes/tsconfig.json`（strict、`module: NodeNext`、`erasableSyntaxOnly`、`allowImportingTsExtensions`、`types: ["node"]`）下 `npx tsc -p tools/spikes` 当前 0 error，类型检查依赖本地 `@types/node`（本次 `npm i --no-save` 装了 26.6.6，没写进 `package.json`，fresh clone 要自己装）。run 产物在 `target/spike-runs/<name>/`：`meta.json`、`stdout.log`、`stderr.log`、`electron.log`、`cdp-version.json`、`cdp-targets.json`、`cdp-events.ndjson`、`cdp.ndjson`、`procs.txt`、`screenshots/`、`result.json`、`stop.json`；下面点到的 run 名就是这些目录。

- **Spike 1 CDP：GO。** packaged 版接受 `--remote-debugging-port=9222`；`/json/version` 返回 `Chrome/152.0.7977.130` + `Electron/44.7.0`，`/json/list` 给出唯一 page target `dsh-app://app/`（title `DeepSeek Harness`）。Node 内置 `WebSocket` 直连 page target 就能 `Runtime.evaluate`、`Input.insertText`、`Input.dispatchKeyEvent`、`Page.captureScreenshot`，**没有 Origin 403，不需要 `--remote-allow-origins`**。`devTools: !app.isPackaged`（main.js:18175，只在 `will-attach-webview` 里给 guest 设置）不阻断 CDP。坑：窗口不在前台时 Chromium 停止产帧，`Page.captureScreenshot` 会挂到超时——`run-task.ts` 先用 `focus.ps1` 激活窗口，截图再走 `fromSurface:false` + 8s 超时降级，截图失败不再让整个 run 失败。
- **Spike 2 日志：GO（有边界）。** stdout/stderr 必须重定向成 run 目录里的真实文件 fd：用管道时 harness 进程一旦先退出，64 KB 管道缓冲写满 + 读端关闭会把应用一起带走（实测过一次，harness 死掉后应用立刻消失）。重定向后 stdout 能拿到主进程 JS 日志：electron-updater 的 `Checking for update` / `Update for version 0.2.2-rc.3 is not available`，以及 `dsh web: http://127.0.0.1:<随机端口>/?token=<43 字符>`（每个实例端口不同：实测 4608、12600、1673；token 必须脱敏，`stop.ts` 已按 `[?&](token|key)=` 清洗）。`--enable-logging` + `--log-file` 在 packaged 版只建出 0 字节文件；`--enable-logging=stderr` 才在 stderr 拿到 `DevTools listening on ws://…`，此时 `--log-file` 被忽略。host 侧日志**确认只有 64 KiB 内存尾部**：main.js:11806 `this.stderr = (this.stderr + chunk).slice(-65536)`，main.js:15521 注释同样说明 Host exit error 自带 64 KiB stderr 尾部。CDP `Runtime.enable` + `Log.enable` 抓到过 `net::ERR_FAILED` 网络事件，但应用自身 console 很稀（240 s 内 29–43 条事件）。本机不存在 `crash-*.log`；插件操作日志的真实路径是 `~/.dsh/profiles/<profile>/.plugin-manager/logs/operation-<id>/pnpm.log`，不是本文假设的 `plugin-operations/operations.jsonl`（另有 `lib/operation-report-worker.js` 说明 operations 另有上报通道，位置待查）。
- **Spike 3 隔离：GO。** `DSH_HOME` 由 main 进程解析（main.js:7558-7602，优先级：显式配置 > `$DSH_HOME` > `~/.dsh`）并作为 argv 传给 host：隔离实例的 host 进程命令行第 4 参数是 `<home>\profiles\desktop`，新 home 自己长出 `.credentials.yaml`、`.anonymous-user-id`、`profiles/desktop/`、`sessions/--C-Users-Richeir-Documents-deepseek-harness-default-workspace--/`、`storages/workspace.json`。两个实例（各自 userData + DSH_HOME）确认可并行，CDP 口 9222 / 9223 各自独立。共用 userData 时第二个实例抢不到 `requestSingleInstanceLock`（main.js:14460）直接退出。关停用 CDP `Browser.close`：整棵树（含 `--expose-internals` 的 `dsh-desktop-host`）退出、端口释放、无 `Singleton*` 锁残留，`s2-cdp-probe`/`s4-isolated-home`/`s9`-`s12` 的 `stop.json` 均为 `clean: true`；`DevToolsActivePort` 文件会留在 userData，`stop.ts` 单列、不算残留。两实例并存时判据仍然对：另一个实例的 5 个 pid 进 `concurrentlyRunningOtherInstances`，不进 `residualProcessesOfThisRun`。
- **Spike 4 选择器：CONDITIONAL。** 活体 DOM 审计（`dsh-app://app/`，1409 个元素）：`[data-testid]` 0、`[data-qa]/[data-test]/[data-cy]` 0、`[role]` 16、`[aria-label]` 44、`button` 42、`input/textarea/[contenteditable]` 3；整个 `app.asar`（209 MB，21717 个文件）里 `data-testid` 只出现 8 次且不在编译产物 js 中。CSS module 类名是构建期 hash 前缀（`GRgSLq_input`、`m2hUqa_seat`、`wnFoaW_title`），跨版本不稳。可用组合：`[role=menu] [role=menuitem]`、`[role=textbox]`、`button[aria-label*="…"]` 前缀/子串匹配（标签本地化且带参数，例如 `工作区“test_broswer”的操作`、`选择模型，当前 deepseek-v4-1-flash，推理等级 Default`，不能全等匹配），并把界面语言固定（userData 里有 `desktop/locale-cache`）。够跑已验证的核心流程，但应推上游加 `data-testid`。
- **Spike 5 原生：部分 GO。** UIA 能看到应用窗口（`Chrome_WidgetWin_1`）与原生 caption 按钮（`WinCaptionButton` 最小化/最大化/关闭），`Invoke()` 最小化实测成功；Chromium 可访问性树是**按需异步开启**的——首次 UIA 查询只返回 13 个元素，稍等后再查得到 `RootWebArea` + Button/Edit/Tree/TreeItem 共 64 个，且 web 元素的 UIA `ClassName` 带 CSS module 名，可作 CDP 不可用时的兜底。**未验证**：`#32770` 原生文件对话框（点 composer 的 `文件`、点 `添加工作区` 后 polling 12 s 都没出现新窗口，需带 settle 复现确认走的是哪条通道）、菜单栏、托盘、更新确认对话框。
- **顺带打通 M1 最小闭环**（`s6-m1-verify`，exit 0）：新会话 → seat 菜单选 `OPS (PTC)` → `Input.insertText` 输入任务 → 点 `发送消息` → 17 s 内 UI 出现 `已完成，用时 5秒`（真实模型调用，UI 直接给出 `1 轮 2 步 · 149 tok/s`、`35K tok · 缓存命中 99%`，pass@1 与时延、token 指标可从 UI 或 session 侧取）→ session 记录校验通过。session 文件是**串联的独立 zstd frame**（每追加一小批一个 frame），`zlib.zstdDecompressSync` 解整个文件只出第一个 frame，必须按 magic `28 B5 2F FD` 切帧逐帧解（`session-reader.ts` 已实现，实测 12 帧 / 32 条记录）；记录类型包含 `agent-preset/selected`、`permission/preset`、`sandbox/mode`、`approval/policy`、`turn/start|end`、`step/start|end`、`tool/call`、`tool/ptc-dispatch`、`job/registered|settled`、`tool/result`、`user/message`、`assistant/message`。注意 header 记录里的 `agentPreset` 是**建会话时的默认值**（实测 `ptc`），真正生效的选择写在 `agent-preset/selected` 事件里（实测 `ops-ptc`），所以 M1 的“session 记录里能看到 agentPreset”必须校验事件记录而不是 header；UI 标签 `OPS (PTC)` 与记录 id `ops-ptc` 的映射也要落进 run 元数据。
- **驱动坑（写 runner 时要固化）**：seat 按钮是 toggle，菜单已开时再点会关；`[role=menuitem]` 在挂载动画期间 `click()` 会被吞，必须先 settle ~600 ms 再点并回读校验，失败就重开菜单重试；菜单/弹窗状态必须在同一个 CDP 会话里立刻回读，跨进程“点一下再查”会看到过期状态；`Input.*` 事件不改变 OS 前台窗口，截图前后都要确认窗口可见；composer 写文本用 `Input.insertText`（`[role=textbox]` 是 contenteditable，直接 `textContent` 赋值会让 React 状态不同步）；seat 显示文本会随 profile 变（实测见过 `PTC` 和 `PTC 模式`），匹配预设项要用 `startsWith` 而不是全等，校验 seat 用 `includes`；`cdp.ts` 的模式参数必须排在 flag 前面（`cdp.ts audit --port 9227`），写成 `--port 9227 audit` 会把 `--port` 当模式、连到默认 9222。
- **脚本换成 TypeScript 后的复测（同日，同一台机器）：**
  - 全链路复跑通过：`s12-ts-verify` exit 0、`result.json` 的 `ok: true`，seat 从 `PTC 模式` 切到 `OPS (PTC)`，47.7 s 完成，oracle 命中本 workspace 的 session（13 个 zstd frame / 32 条记录，`agent-preset/selected` 里 `agentPreset: "ops-ptc"`），4 张截图齐、`screenshotFailures` 为空，`stop.json` 干净且洗掉 1 处 token。`launch.ts` / `cdp.ts` / `asar.ts` / `session-reader.ts` / `session-dump.ts` / `stop.ts` 都在本轮实际跑过。
  - 全新 `DSH_HOME` 跑不了任务：自动生成的 `.credentials.yaml` 只有 161 B（匿名 / staging），模型目录为空——composer 显示 请选择模型、点开模型菜单得到空的 `[role=menu]`、发送按钮 disabled。把已登录的 `.credentials.yaml`（1012 B）复制进该 home 后约 9 s 模型自动默认成 `DeepSeek-V4.1-Flash High`、发送解禁。前置条件已记进 §3。
  - CDP 端口开 ≠ renderer 挂载完成：CDP ready 后约 1 s 点 `新建会话` 返回 false（DOM 还在建）。`run-task.ts` 现在先等 `[role=textbox]` 出现再 settle 1.5 s，之后 stage 0 / 1 才稳定命中。
  - 两实例共用同一个 `DSH_HOME`（各自 userData）时，第二个实例的 composer 能拿焦点、`document.activeElement` 也对，但 `Input.insertText` 的内容不落进 DOM，卡在 “composer text” 15 s 超时（`s10`）。原因未证实，怀疑 host / profile 单写者；并行 run 必须 home 和 userData 一起隔离。
  - `[class*="_seat"]` 不是可靠的 preset 句柄：profile 未就绪时它只匹配权限模式按钮（文本 “标准模式”），点开的是权限菜单，菜单项里没有 `OPS (PTC`。命中 seat 之后必须回读按钮文本并校验菜单项集合。

**结论修正：** §10 里 “CDP 可用 + 选择器可控 → 最小可信闭环 2–3 周” 的前提成立（CDP 已可用，选择器勉强够用但没有 testid）。真正剩下的未验证项是原生层（文件对话框 / 菜单 / 托盘 / 更新确认）、mandatory update 拦截的触发手段，以及全新 profile 的登录 / 模型目录前置条件；§11 的“不依赖 host stderr”已被实测证实是唯一合理选择。

---

## 2. Harness 基座（1–2 周）

- [x] `runs` / `run_events` / `artifacts` 迁移；大日志只落文件，不进 SQLite/outbox。 **已完成**：`0005_benchmark_runs.sql`（bench_runs / bench_run_tasks）+ app data 产物目录；`bench_run_events` 按设计未建表，事件只落 `events.ndjson`。
- [x] 不依赖 Tauri 的 runner crate：启动、超时、Job Object、进程树 kill、清理。 **已完成**：`crates/bench-runner`；fake runner 单测覆盖事件顺序、取消杀树、越界删除拒绝。
- [x] RPC：`run_start` / `run_cancel` / `run_list` / `run_log_tail` / `run_artifact`；在 `rpc-schema` 声明并生成 ts-rs。 **已完成**：`benchmark_run_start/list/get/cancel/delete/artifact_read/open_directory` 等；日志尾 = `benchmark_run_get` 回读最后 200 行事件。
- [x] UI：运行列表、启动/取消、流式日志、结果、产物链接、失败诊断。 **已完成**：`BenchmarksPage.tsx` 历史/发起/实时事件/详情/answer+transcript 预览/打开目录/checks 明细。
- [ ] 每 run 目录：`meta.json`、`stdout.log`、`stderr.log`、`cdp.ndjson`、`screenshots/`、`session/`、`crash/`、`ops.jsonl`。 **部分**：实际为 `summary.json`/`events.ndjson`/`control.json`/`cdp.ndjson`/`tasks/`/`home/`(sessions)/`userdata/`/`spike/desktop/`(meta/stdout/stderr/screenshots)；`crash/`、`ops.jsonl` 未落。
- [x] run 元数据：preset 快照、profile hash、app/dsh 版本、commit、model、task 版本。 **已完成**：summary.json `app` 块 + bench_runs 列（preset/model/provider/app_version/dsh_build/profile patch+cordis sha、fixture sha）。
- [ ] 脱敏与保留：token、`.credentials.yaml`、env、prompt 内容。 **部分**：stop.ts token 清洗、隔离 home 凭据用后即删已实现；env 未采集，prompt 明文存 bench_run_tasks（判卷/详情展示需要）。
- [x] 现有控制面复用：Tauri RPC、SQLite、事件总线、预设 UI、系统探针。 **已完成**：rpc router、SQLite 迁移、`bench://event` 推送 + 5s 轮询兜底、TestPresets 页、SystemStatus 探针。

## 3. Desktop 启动适配（1–2 周）

- [x] 固定安装路径 `D:\Software\DeepSeek Harness\DeepSeek Harness.exe`、版本 `rc.3`、installer hash；不要每次重新打包 DSH。 **已完成**：exe 路径进 `bench_settings.dsh_exe`、随 run 记录版本/commit/channel；installer hash 未记录。
- [ ] 启动参数：`--remote-debugging-port`、`--user-data-dir`、`DSH_HOME`、更新检查间隔、日志开关。 **部分**：CDP 端口（默认 9240）、独立 userData、DSH_HOME 隔离已实现；更新检查间隔、日志开关未接。
- [ ] 单实例处理；等待 main / welcome / login / update 窗口就绪。 **部分**：独立 userData 避开单实例锁；等待 CDP + `[role=textbox]` ready 已实现；welcome/login/update 分支未处理。
- [ ] 更新策略：nightly + mandatory policy 可能中途打断；固定版本、降低检查频率或离线运行。
- [ ] 关闭/托盘/后台/强杀；确认没有残留 `dsh-desktop-host` 或插件子进程。 **部分**：CDP `Browser.close` → `taskkill /T /F` 兜底 + stop.ts 残留校验、取消走 Job Object 杀树已实现；托盘/后台关闭路径未验证。
- [x] desktop profile 由 Electron 独占：`--dump-config` 被拒绝；改为读 `profiles/desktop/cordis.patch.yml` + session 记录。 **已完成**：`benchmark_profile_inspect` 解析 patch（provider/model/preset）+ profile 哈希随 run 记录。
- [x] 凭据注入与隔离：不要把真实 `.credentials.yaml` 复制进 run 目录。 **已完成**：凭据只短暂进隔离 `home/`，正常结束/取消即删；不写产物/DB，`bench_settings` 只存路径。
- [ ] 定隔离 profile 的凭据来源：全新 `DSH_HOME` 自动生成的 `.credentials.yaml` 只有 161 B（匿名 / staging，stdout 里会有 `Generated new staging user ID`），模型目录为空——composer 停在 请选择模型、模型菜单 `[role=menu]` 是空容器、发送按钮禁用，任务发不出去。复制已登录的凭据（1012 B）进 run home 后约 9 s 模型自动默认成 `DeepSeek-V4.1-Flash High`，发送才解禁。这条和上一条“不要把真实凭据复制进 run 目录”直接冲突，必须三选一：把登录本身自动化、用测试账号凭据、或者允许受控复制并把凭据当 secret 管。 **已定**：受控复制——source home 已登录凭据复制进隔离 home，run 结束/取消即删。
- [ ] 并行：独立 userData + DSH_HOME，或 Windows Sandbox / VM（由 spike 3 决定）。 **部分**：独立 userData + DSH_HOME 已实现（spike 双实例验证）；App 同时只允许一个 running run，VM 未做。

### 已知启动开关（rc.3 已确认存在）

| 开关 | 用途 | 限制 |
|---|---|---|
| `--remote-debugging-port` | Electron/Chromium CDP | **已实测可用**：packaged 版接受，`/json/version` 报 `Electron/44.7.0`，userData 里生成 `DevToolsActivePort`（端口 + browser ws 路径），可直接当作 run 级 CDP 口发现手段 |
| `--user-data-dir` | 隔离 Electron 设置/缓存/单实例锁 | **已实测**：独立 userData 可与另一实例并行；共用 userData 时第二个实例抢不到锁直接退出，并在 stderr 留下 `Unable to move the cache: 拒绝访问 (0x5)` |
| `DSH_HOME` | 隔离 profiles/sessions/credentials | **已实测**：main 进程解析后把 `<home>/profiles/desktop` 作为 argv 传给 host，sessions/storages/credentials 全部落到新 home；没有穿过 login-shell 覆盖 |
| `DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS` | 降低更新检查频率 | 只能降低频率，不能绕过 mandatory policy |
| `DSH_DESKTOP_HOST_INSPECT_PORT` | Host Node inspector | 仅开发版 `!app.isPackaged` 生效 |
| `DSH_DESKTOP_DSH_DIR` | 覆盖 dsh 目录 | 仅开发版生效 |
| `DSH_DESKTOP_DIAGNOSTIC_FILE` | 主进程启动失败诊断 | 只在启动 fatal 时写，不是 per-run 日志 |
| `DSH_DESKTOP_MANDATORY_UPDATE_CONFIG` | 开发版 policy 配置 | 仅开发版生效 |
| `--enable-logging` + `--log-file=<abs>` | Chromium 内部日志写文件 | 已实测：文件被创建但 0 字节，packaged 版拿不到 Chromium 文件日志；`--enable-logging=stderr` 时 stderr 才有 `DevTools listening on ws://…`，且此时 `--log-file` 被忽略 |
| `DSH_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS`、`DSH_DESKTOP_UPDATE_CHECK_JITTER`、`DSH_DESKTOP_UPDATE_JOURNAL_DIR` | 更新检查退避 / 抖动 / journal 目录 | main.js 读取（16556 附近）；没有 feedURL 覆盖开关，packaged 版无法自己造出“有新版本”的对话框 |

## 4. 可观测（1–2 周）

- [ ] CDP：console、network、trace、失败截图；按 run 落盘。 **部分**：cdp.ndjson（Runtime/Log 事件）+ 截图随 run 落盘；trace 未做，截图非仅失败时。
- [x] Electron/host stdout/stderr 捕获；确认 host stderr 是否只能拿到 64 KB 内存尾部。 **已完成**：fd 重定向落 spike/desktop/{stdout,stderr}；host stderr 确认只有 64 KiB 内存尾部（main.js:11806）。
- [x] session `session.v4.jsonl.zstd` 复制、解压、索引；关联 run id 和 `cwd`。 **已完成**：多帧 zstd 解码 + transcript 合并；session_path/session_cwd/fixture sha 入 bench_run_tasks。
- [ ] `crash-*.log`、`plugin-operations/operations.jsonl` 解析。
- [ ] 失败自动归档：截图 + console 尾部 + session + crash + ops + app/dsh 版本。 **部分**：版本/截图/console/session 失败也落盘（summary.json 失败也写）；crash/ops 无。
- [x] 关联键：run id / task id / session id / cwd / agentPreset。 **已完成**：bench_run_tasks + events.ndjson（sessionId）+ preset 列全覆盖。

## 5. 驱动（2–4 周，最高风险）

- [ ] CDP attach、window/target 选择；处理 welcome/login/update/platform view。 **部分**：attach + page target 选择/等待已实现；welcome/login/update/platform 分支未处理。
- [ ] 选择器策略：testid > role > 文本；无 testid 先推上游加钩子。 **部分**：role + aria-label 前缀匹配已固化进 runner/spikes；testid 仍为 0，上游推进未做。
- [ ] 核心流程：新会话、选 `ops-ptc`、发任务、审批/拒绝、设置、插件安装/移除、session 恢复。 **部分**：新会话/选 preset/发任务/session 校验已通（六个 bench 任务实跑）；审批/设置/插件/恢复未做。
- [ ] 原生 UIA：文件选择、菜单、托盘、窗口关闭、更新确认。
- [ ] 等待/流式/超时/重试；禁止固定 sleep。 **部分**：turn/end 事件等待 + 任务级超时已实现；重试未做；仍有 settle 类固定等待（菜单 ~600ms / DOM 1.5s）。
- [ ] 失败截图只在失败时保存，避免产物膨胀。

## 6. 隔离与可重复（1–3 周）

- [x] 每 run 独立 workspace + userData + DSH_HOME。 **已完成**：workspaces/<task-id>/、home/、userdata/ 每 run 隔离；双实例并行已在 spike 验证。
- [ ] profile patch 快照；model/provider/reasoning effort 固化。 **部分**：patch/cordis 哈希 + 配置复制随 run 记录，model/provider 入库；reasoning effort 未单独固化。
- [ ] 安装/卸载/版本固定；更新通道与签名验证。
- [x] 清理与残留检测：进程、端口、临时目录、锁文件。 **已完成**：stop.ts 残留校验（stop.json clean:true）+ 凭据/链接/scratch/userData 清理 + retain_runs 自动清理。
- [ ] 并行/VM 矩阵；单实例下先串行。 **部分**：App 串行（同时一个 running run）已实现；并行/VM 矩阵未做。
- [ ] API 限流、成本预算、任务超时。 **部分**：任务级超时（timeoutMs 覆盖 + turn 超时）已实现；限流/预算未做。

## 7. 用例与判定（2–3 周 + 长期）

- [ ] Desktop-only 用例清单：
  - 首启/欢迎页
  - 更新检查与 mandatory 拦截
  - 单实例/深链
  - 托盘/后台关闭
  - 文件对话框/拖放
  - 菜单与快捷键
  - 权限审批弹窗
  - 插件安装/移除
  - Agent 预设（`ops-ptc`）
  - 崩溃恢复/离线/长任务
- [x] Oracle：UI 状态 + session 事件 + 文件副作用；不要只比截图。 **已完成**：bench/src/verify.ts 判工作区文件/命令退出码；UI 证据 + session 事件入 result.json。
- [ ] 失败分类：app crash / host crash / model error / 断言失败 / 超时。 **部分**：ok/failed/cancelled/timed_out + error 文本已有；crash 类分类无。
- [ ] 稳定性：N 次重复；retry 不计 pass；隔离 flaky 用例。
- [ ] 指标：pass@1、时延、崩溃率、token 用量。 **部分**：pass、elapsed_ms、turns/steps、input/output/cache/total tokens 已入库；崩溃率无。

## 8. CI/运维（3–5 天 + 基建）

- [ ] Windows GUI runner（必须有交互桌面会话）。
- [ ] 产物上传、报告、告警。
- [ ] 版本矩阵（当前 rc.3，后续版本）。
- [ ] 夜间跑、清理、VM 快照。

---

## 9. 里程碑与工作量

| 里程碑 | 内容 | 单人预估 | 难度 |
|---|---|---|---|
| M0 Spike | 5 个 go/no-go | 3–5 天 | 高不确定性 |
| M1 最小闭环 | 启动 + CDP + 一个流程 + 日志 + 断言 | 1–2 周 | 中高 |
| M2 可信 E2E | 5–10 个用例、产物、失败诊断 | +2–4 周 | 高 |
| M3 规模化 | 隔离/并行/VM、原生对话框、更新/托盘 | +4–8 周 | 很高 |
| 全量 | 3 OS + 多版本矩阵 | 3–6 个月 | 极高 |

### M1 验收标准

- 被测对象是已安装官方版 `0.2.2-rc.3`；不重新构建或打包 DSH。 **已达成**：`target/spike-runs/*/result.json` 记录 exe、`appVersion`、`dshBuildCommit`、update channel、Electron/Chromium 版本。
- 安装版启动，CDP 连上主窗口。 **已达成**：`cdp-version.json`、`cdp-targets.json`。
- 在 UI 选择 `ops-ptc`，提交一个任务并拿到最终回答。 **已达成**：`s6-m1-verify` 一次 run 内选到 `OPS (PTC)` 并在 17 s 后拿到 “已完成，用时 5秒”。
- session 记录里能看到 `agentPreset`，且与 run 记录一致。 **已达成但要改判据**：必须校验 `agent-preset/selected` 事件（实测 `ops-ptc`）；header 里的 `agentPreset` 只是建会话时的默认值（实测 `ptc`）。UI 标签到记录 id 的映射（`OPS (PTC)` → `ops-ptc`）也要写进 run 元数据。
- 产物包含 CDP 日志、session、截图、app/dsh 版本、profile hash。 **部分**：console/network 事件、截图、版本、profile hash（`cordis.patch.yml` 与 `cordis.yml` 的 sha256 前 16 位）已有；session 现在只记路径引用，尚未复制进 run 目录。
- 强制结束后没有残留进程/端口/锁。 **已达成**：`stop.json` 的 `clean: true`；CDP `Browser.close` 会让整棵树（含 `dsh-desktop-host`）退出，端口释放、无 `Singleton*` 锁。
- 同一流程连续跑 5 次，结果可判定且无随机失败。 **未做**：spike 阶段有 3 次成功 run；修掉菜单 settle 竞态前有 2 次可复现失败，正好是这条要暴露的问题。

---

## 10. 结论

- CDP 可用、选择器可控：**最小可信闭环 2–3 周**。
- CDP 被挡或没有 testid：**4–6 周才能做出一个稳定流程**，维护成本高。
- 完整桌面 E2E（10–20 用例 + CI）：**1.5–3 个月**。
- 全量原生/并行/跨平台：**3–6 个月**。

**建议：**

- 官方安装版已经就绪；工作量和风险都在 harness/CDP，不在 DSH 打包。
- Agent 行为、预设、批量任务：继续用 Web，难度约 3/10。
- Desktop 只做壳层验收和小规模 E2E，难度约 7/10，不做大矩阵。
- 只测 `ops-ptc` 预设的话，不值得投入桌面自动化；Web 的 `ops-ptc` profile 已经覆盖。

## 11. 明确不做

- 不重新打包/覆盖官方 DSH 安装；不修改 `app.asar`。
- 不用 Web/headless 的结果冒充 Desktop 通过。
- 不做全量像素级截图对比。
- 不在 CDP/隔离 spike 通过前并行跑桌面实例。
- 不依赖 host stderr；已知只保留 64 KB 内存尾部。
- 不用 npm 全局 `rc.1` 绝对路径代替桌面 runtime `rc.3`。
