# dsh-benchmark

DeepSeek Harness（DSH）桌面端跨平台评测控制台与自动化基准测试套件，用于系统化对比不同 Agent 预设与插件在真实任务上的通过率、耗时、Token 用量、工具调用及成本开销。

## 界面预览

| 测试报告 | 运行记录 |
| --- | --- |
| ![测试报告](docs/images/report-view.png) | ![运行记录](docs/images/run-logs.png) |
| **测试预设** | **环境诊断** |
| ![测试预设](docs/images/test-condition.png) | ![环境诊断](docs/images/env-doctor.png) |

## 核心功能

- **概览看板**：汇总总体通过率、累计运行次数、工具链就绪度与最近运行状态，并在运行或单任务重跑完成后自动刷新。
- **环境与插件诊断**：检测 Node.js / npm / pnpm / Git / DSH / Cargo / PowerShell / Bash 等本机工具链与 DSH Profile、插件安装状态。
- **测试预设管理**：内置受保护的基准预设（`DSH 默认`、`DSH（PTC）`，标有绿色「基准」标识），支持自定义插件预设（蓝色插件标签）并自动联动评测下拉菜单。
- **性能测试**：单列选择评测任务，支持 `1–3` 并发任务执行与 `0–3` 次失败自动重试。
- **运行记录与实时看板**：实时展示每个任务的排队/运行/通过/失败/取消状态，支持点击展开校验明细与产物预览，运行中可**单任务手动停止**，失败或取消的任务可在当前 Session 内**原地重跑**而不影响其他已完成任务。
- **测试报告与导出**：弹窗选择基准运行与多个对比运行，展示任务配对、Token 明细、Tool Call 统计与人民币成本估算；支持一键复制 Markdown 或通过系统原生保存对话框导出 `.md` 报告。

## 目录结构

```text
apps/desktop/          # Tauri 2 + React + TypeScript 桌面应用（含 src-tauri 宿主）
crates/
  app-core/            # 本地存储、预设与运行记录管理
  app-commands/        # 业务用例、环境诊断与 Runner 编排
  bench-runner/        # Runner 进程监管与产物清理
  common/rpc/          # 通用 RPC 路由
  common/rpc-schema/   # RPC 契约定义（通过 ts-rs 生成 TypeScript 类型）
packages/
  platform/            # 桌面 / 浏览器预览平台抽象
  model-store/         # 前端状态同步存储
  shared/              # 自动生成的共享类型定义
bench/                 # 基准任务定义、Fixture 生成与判卷逻辑
tools/bench/           # 桌面端自动化评测 Runner 与会话镜像工具
```

## 环境要求

- **Node.js** >= 22（含 npm）
- **Rust** >= 1.90（`edition = "2024"`）
- **DeepSeek Harness Desktop**（用于实际执行桌面端基准评测）

## 快速开始

```bash
# 安装依赖
npm install

# 启动 Tauri 桌面端开发环境（推荐）
npm run tauri:dev

# 仅启动浏览器预览界面（不执行本机命令与真实评测）
npm run dev
```

### 命令行运行评测

```bash
# 查看所有可用基准任务
npm run bench:list

# 使用桌面端 Runner 运行指定任务
npm run bench:desktop -- --tasks csv-sum

# 指定预设与并发/重试运行
npm run bench:desktop -- --preset "DSH-OPS (PTC)" --concurrency 2 --retries 1
```

### 命令行数据集实验（SWE-bench / Terminal-Bench）

不经过桌面端 GUI，直接用 CLI 对比官方 PTC 与 OPS-PTC：

```bash
# 单题单跑 / 查看题库 / 按条件选多题
node tools/experiments/cli.ts list --dataset swebench --data ./swebench.jsonl
node tools/experiments/cli.ts run --dataset swebench --data ./swebench.jsonl --id django__django-11099
node tools/experiments/cli.ts run --dataset terminal-bench --data ./terminal-bench/tasks --ids task-a,task-b --attempts 2
node tools/experiments/cli.ts run --dataset swebench --data ./swebench.jsonl --all --filter django --limit 5
```

支持 `--arms official-ptc,ops-ptc`、`--dry-run`、`--resume`、`--no-grade`；完整参数、Docker/官方判卷前提和产物说明见 [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)。

## MCP 与 Agent Skill

项目内置 MCP Server 与配套 Agent Skill（[skills/dsh-benchmark/SKILL.md](skills/dsh-benchmark/SKILL.md)），方便第三方 Harness 学习工作流并直接驱动 `dsh-benchmark`：

- **桌面端内嵌 Streamable HTTP**：桌面端启动后自动监听本地端口（默认 `http://127.0.0.1:9421/mcp`，健康检查 `GET /health`），并写入发现文件 `~/.tranquillitatis-lab/dsh-benchmark/mcp-server.json`。可在应用「设置 → MCP 设置」中开关服务、修改端口（`0` = 随机端口），也可通过环境变量 `DSH_BENCHMARK_MCP_PORT` 指定端口或 `DSH_BENCHMARK_MCP_DISABLE=1` 关闭。
- **Stdio 模式（自动代理 / 无头独立运行）**：运行 `npm run mcp` 或 `dsh-benchmark-mcp`。若桌面端正在运行则自动代理到内嵌 HTTP 服务，否则直接以无头模式读写同一配置目录并执行评测。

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

## 常用开发命令

| 命令 | 说明 |
| --- | --- |
| `npm run mcp` | 启动 `dsh-benchmark-mcp`（stdio 模式，自动代理至运行中的桌面端或无头运行） |
| `npm run bindings` | 重新从 Rust `app-rpc-schema` 导出 TypeScript RPC 类型 |
| `npm run typecheck` | 前端 TypeScript 类型检查 |
| `npm run test` | 运行 Vitest 前端单元测试 |
| `npm run bench:test` | 运行 `bench/` 与 `tools/bench/` 测试 |
| `npm run experiments:typecheck` | 检查 `tools/experiments/` CLI 实验模块类型 |
| `npm run experiments:test` | 运行 `tools/experiments/` 单元与集成测试 |
| `npm run build` | 构建桌面端前端产物 |
| `npm run check` | 运行全量类型检查、构建、`cargo check` 与单元测试 |
| `npm run tauri:build` | 打包 Tauri 桌面应用 |

## 许可证

MIT
