# 命令行数据集实验：SWE-bench / Terminal-Bench

这套 CLI 复用 dsh-benchmark 的 DSH Desktop 自动化、隔离 DSH_HOME、会话指标和判卷产物，但**只改命令行**：不修改 Tauri/React GUI、不写桌面端数据库、不注册 RPC。

入口：`tools/experiments/cli.ts`，npm 脚本：`npm run experiments -- ...`。

## 环境搭建（Windows 实测）

以下本地环境放在已被忽略的 `target/` 下，不会进入 Git：

```powershell
# 1) 独立 Python 环境（不要用系统 Python 直接装包）
D:/DevEnvs/Python/Envs/3.12cli/Scripts/python.exe -m venv target/swebench-venv
target/swebench-venv/Scripts/python.exe -m pip install --upgrade pip --proxy http://127.0.0.1:7897
target/swebench-venv/Scripts/python.exe -m pip install swebench datasets --proxy http://127.0.0.1:7897

# 2) 预拉官方评测镜像（可选；不预拉时 harness 首次运行也会自动拉）
docker pull swebench/sweb.eval.x86_64.astropy_1776_astropy-12907:latest
docker pull swebench/sweb.eval.x86_64.astropy_1776_astropy-14182:latest
docker pull swebench/sweb.eval.x86_64.astropy_1776_astropy-14365:latest
docker pull swebench/sweb.eval.x86_64.astropy_1776_astropy-14995:latest
```

用 HuggingFace 的 `SWE-bench/SWE-bench_Lite` 导出前四题到本地忽略目录（`datasets` 已装在上面 venv）：

```powershell
New-Item -ItemType Directory -Force target/experiments/data | Out-Null
target/swebench-venv/Scripts/python.exe -c "import json; from datasets import load_dataset; ds=load_dataset('SWE-bench/SWE-bench_Lite', split='test'); f=open('target/experiments/data/swebench-lite-first4.jsonl','w',encoding='utf-8'); [f.write(json.dumps(dict(ds[i]),ensure_ascii=False)+'\n') for i in range(4)]; f.close()"
```

### Windows 上 swebench 5.0.2 的 CRLF 注意事项

`swebench 5.0.2` 在 Windows 用 `Path.write_text()` / `open(..., "w")` 写 `eval.sh` 和 `patch.diff`，默认会带 CRLF；复制进 Linux 容器后 `/bin/bash /eval.sh` 会把 `\r` 当成命令内容，导致 gold patch 也显示 unresolved。需要把安装目录 `swebench/harness/run_evaluation.py` 中这两处分别改为 `write_text(..., newline="\n")`（当前本地 `target/swebench-venv` 已修好）。或者在 WSL/Linux 里运行官方 harness。

### 启动 DSH Desktop 的环境坑

- `tools/spikes/launch.ts` 会优先使用 `DSH_EXE`，其次自动探测 `%LOCALAPPDATA%/Programs/DeepSeek Harness/DeepSeek Harness.exe`；也可用 `--exe "C:/Users/Auto/AppData/Local/Programs/DeepSeek Harness/DeepSeek Harness.exe"` 明确指定。
- 在 DSH 自己的 Electron 会话里运行 CLI 会继承 `ELECTRON_RUN_AS_NODE=1`；`launch.ts` 现在会移除该变量，否则桌面程序会把 `--remote-debugging-port` 当成 Node 参数并退出。
- OPS-PTC 的隔离 profile 需要 **真实复制** `profiles/desktop/node_modules`（约 50 MB）；Windows junction 下 DSH 不会加载 `dsh-ops`，会报 `Unknown agent preset: ops-ptc`。`createIsolatedHome` 已改为复制，运行结束仍会清理隔离目录里的模块副本。
- 首次用 OPS-PTC 建会话时会出现“工具目录有变化”提示并抢占焦点；`sendPrompt` 会自动点击“本会话跳过”后再聚焦输入框发送题目。

### 实测运行前四题

```powershell
node tools/experiments/cli.ts run --dataset swebench \
  --data target/experiments/data/swebench-lite-first4.jsonl --all --limit 4 \
  --arms official-ptc,ops-ptc --attempts 1 --timeout 900 --resume \
  --out target/experiments/real-first4 \
  --exe "C:/Users/Auto/AppData/Local/Programs/DeepSeek Harness/DeepSeek Harness.exe" \
  --swebench-python D:/DevEnvs/Projects/dsh-benchmark/target/swebench-venv/Scripts/python.exe \
  --swebench-dataset SWE-bench/SWE-bench_Lite --swebench-split test \
  --swebench-max-workers 1 --swebench-test-timeout 600
```

结果、工作区、日志、缓存、虚拟环境、二进制和数据集均被 `.gitignore` 排除；只提交源码、测试与文档。

## 核心命令

```bash
# 查看题库 / 筛选
node tools/experiments/cli.ts list --dataset swebench --data D:/data/swebench.jsonl
node tools/experiments/cli.ts list --dataset swebench --data D:/data/swebench.jsonl --filter django --limit 10
node tools/experiments/cli.ts list --dataset terminal-bench --data D:/data/terminal-bench/tasks

# 单题单跑（两个 arm 各一次）
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl \
  --id django__django-11099 --arms official-ptc,ops-ptc --attempts 1

# 选多题 / 导入 ID 文件 / 前 N 题 / 全部
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --ids id1,id2
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --ids-file selected.txt
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --all --filter django --limit 5
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --all --limit 20

# 只跑一个 arm、只看计划、不判卷、断点续跑
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --id X --arms official-ptc
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --id X --dry-run
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --id X --no-grade
node tools/experiments/cli.ts run --dataset swebench --data D:/data/swebench.jsonl --all --limit 20 --resume

# 重新生成报告
node tools/experiments/cli.ts report --run target/experiments/<run-id>
```

`run` 必须显式选择题目：`--id`、`--ids`、`--ids-file`、`--filter` 或 `--all`。不选会报错，避免误跑全量题库。`list` 默认列出全部题目。

## 两个对比组

默认 `--arms official-ptc,ops-ptc`：

| arm id | 含义 | Desktop preset | 隔离插件 |
| --- | --- | --- | --- |
| `official-ptc` | 官方 PTC 基线 | `PTC 模式` | 不启用非核心插件 |
| `ops-ptc` | OPS-PTC | `OPS (PTC)` | 仅 `dsh-ops` |

每个 arm/题目/attempt 都建独立 DSH_HOME，从源 profile 复制凭据与模型配置后过滤插件；同一题的 base commit、prompt、超时、重试策略保持一致。`--source-home` 默认取 `$DSH_HOME` 或 `~/.dsh`。

## SWE-bench

输入：SWE-bench 风格的 JSON 数组或 JSONL，至少包含：

`instance_id`、`repo`、`base_commit`、`problem_statement`；可选 `test_patch`、`FAIL_TO_PASS`、`PASS_TO_PASS`。

流程：

1. 用 `--repo-base-url`（默认 `https://github.com`）或本地仓库路径建立 repo bare mirror cache，缓存默认在 `target/experiments/_cache/repos`。
2. 每个 attempt 在 `runs/<arm>/<instance>/attempt-N/workspace` 创建干净的 base commit checkout。
3. 复用 `tools/bench/desktop.ts` 启动隔离的 DSH Desktop，选择 arm 对应预设，发送原始 `problem_statement`。
4. turn 结束后从 git diff 提取完整模型 patch（包含未跟踪文件），写入 `patch.diff` 和官方 predictions JSONL。
5. 调用官方 `python -m swebench.harness.run_evaluation` 判卷，读取其 `report.json`。

依赖：

- DSH Desktop 已安装并登录，源 DSH_HOME 有 `.credentials.yaml` 和桌面 profile。
- Python 环境装有 `swebench` 包，且 Docker 可运行官方评测镜像。
- 用 `--swebench-dataset` 指定官方 dataset name/path（默认 `SWE-bench/SWE-bench_Lite`），`--swebench-python` 指定装了 swebench 的 Python（默认 `python` 或 `$DSH_SWE_PYTHON`）。

空 patch 不调用官方 harness，直接记为 `empty_patch`（不计入 resolved）。判卷失败记为 `error`，不计入分母。预测 JSONL 会写成纯 ASCII（非 ASCII 字符用 `\uXXXX` 转义），避免 Windows 上官方 harness 用 GBK 默认编码读取时崩溃。

## Terminal-Bench

当前支持经典 Terminal-Bench 任务目录格式：每个题目子目录包含 `task.yaml`、`docker-compose.yaml`（或 `Dockerfile`）、`run-tests.sh`、`tests/`。`task.yaml` 读取 `instruction`、`difficulty`、`parser_name`、`max_agent_timeout_sec`、`max_test_timeout_sec`。

流程：

1. 用题目自己的 compose/Dockerfile 启动隔离任务容器。
2. 在任务容器里运行 DSH headless（默认命令 `dsh headless --json --approval-policy never`），prompt 从 stdin 传入，并注入 `DSH_BENCH_ARM`、`DSH_BENCH_PRESET`。
3. Agent 结束后才把 `run-tests.sh` 与 `tests/` 注入 `/tests`，在容器内执行测试。
4. 根据 pytest 摘要/退出码判 resolved，最后销毁容器（除非 `--keep-containers`）。

**关键前提**：任务容器里必须能运行 DSH。当前 CLI 不会自动构建 Linux DSH 运行时；可以通过：

- 任务镜像本身已安装 DSH；或
- `--container-runtime-dir <dir>`：把一个 Linux 可运行的 DSH 运行时目录复制到容器 `/opt/dsh-runtime`（脚本自动加入 PATH）；或
- `--container-home-dir <dir>`：把准备好的 DSH_HOME 复制到容器 `/root/.dsh`。

为两个 arm 分别准备不同的运行时/profile 时，用可重复参数：

```bash
node tools/experiments/cli.ts run --dataset terminal-bench --data D:/data/terminal-bench/tasks \
  --id some-task --arms official-ptc,ops-ptc --attempts 1 \
  --arm-runtime official-ptc=D:/runtime/dsh-official \
  --arm-runtime ops-ptc=D:/runtime/dsh-ops \
  --arm-home official-ptc=D:/homes/official-ptc \
  --arm-home ops-ptc=D:/homes/ops-ptc \
  --arm-agent-cmd official-ptc="dsh headless --json --approval-policy never" \
  --arm-agent-cmd ops-ptc="dsh headless --json --approval-policy never"
```

容器内 DSH 的模型认证通过 `--container-env KEY=VALUE`（可重复，例如 API key 环境变量）或容器 home 中的凭据提供；env 的值不会写入 manifest。也可以用 `--arm-agent-cmd` 自定义每个 arm 的容器内启动命令。

限制：

- 目前仅对 `parser_name: pytest` 做摘要解析，其余 parser 退化为“测试脚本退出码为 0 即通过”。需要严格逐项一致时，应把对应 parser 补齐或接入官方 harness。
- 容器内 DSH headless 每次以独立进程运行，无法保留 agent 交互过程中 shell 的会话级状态；`run_tests_in_same_shell: true` 的题目暂不等价。
- Docker 运行时和 Linux DSH 发行包（Node 版本、libc、插件、模型认证）需要自备；Windows 上本机 DSH Desktop 不能直接作为容器内的 Linux 运行时。

## 产物

```text
<out>/
  manifest.json                  # arm、题目列表、尝试次数、设置（不含凭据）
  runs/<arm>/<instance>/attempt-N/
    prompt.txt
    attempt.json                 # 过程指标、patch 信息、grade
    transcript.json              # SWE-bench Desktop 会话
    patch.diff
    dsh/...                      # 隔离 home/userdata（运行后移除凭据和 node_modules 链接）
    docker.log / agent.*.log / tests.log   # Terminal-Bench
  predictions/<arm>/attempt-N/<instance>.jsonl   # 官方 SWE-bench predictions
  graders/swebench/<arm>/<instance>/attempt-N/... # 官方 harness 日志与 report
  summary.json
  report.md
```

报告包含每个 arm 的 resolved rate、empty patch、错误数、平均耗时、平均 Token/工具调用，以及逐题结果和两个 arm 的成对胜负平。

## 开发验证

```bash
npm run experiments:typecheck
npm run experiments:test
```

测试覆盖：题目选择、SWE-bench/Terminal-Bench 数据解析、git mirror/checkout/patch、官方判卷报告读取、pytest 判卷、假 Docker 容器生命周期集成、SWE-bench 双 arm 流水线（注入 fake agent/grader）、报告统计。
