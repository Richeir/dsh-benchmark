#!/usr/bin/env node
/**
 * CLI-only dataset experiments for dsh-benchmark.
 *
 *   node tools/experiments/cli.ts list --dataset swebench --data ./instances.jsonl
 *   node tools/experiments/cli.ts run --dataset swebench --data ./instances.jsonl \
 *        --id django__django-11099 --swebench-dataset SWE-bench/SWE-bench_Verified
 *   node tools/experiments/cli.ts run --dataset swebench --data ./instances.jsonl --all --limit 5
 *   node tools/experiments/cli.ts run --dataset terminal-bench --data ./tasks --id hello-world
 *   node tools/experiments/cli.ts report --run target/experiments/exp-...
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { loadDataset } from "./datasets.ts";
import { writeReports } from "./report.ts";
import { runExperiment } from "./runner.ts";
import { selectItems } from "./selection.ts";
import type { ArmId, AttemptRecord, DatasetKind, ExperimentManifest } from "./types.ts";
import { ARMS } from "./types.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `dsh-benchmark CLI experiments (SWE-bench / Terminal-Bench, PTC vs OPS-PTC)

Usage:
  node tools/experiments/cli.ts list --dataset <swebench|terminal-bench> --data <path> [selection] [--json]
  node tools/experiments/cli.ts run  --dataset <swebench|terminal-bench> --data <path> [selection] [options]
  node tools/experiments/cli.ts report --run <experiment-dir>

Selection (run needs one selector; list defaults to all):
  --id <instance-id>       Select one instance (repeatable)
  --ids <a,b,c>            Select several instance ids
  --ids-file <file>        One id per line (# comments allowed)
  --filter <regex>         Match instance id or repo name (case-insensitive)
  --limit <n>              Take the first n selected instances
  --all                    Explicitly select the whole corpus

Run options:
  --arms <list>            official-ptc,ops-ptc (default: both)
  --attempts <n>           Independent attempts per arm/instance (default: 1)
  --out <dir>              Artifact directory (default: target/experiments/<run-id>)
  --run-id <name>          Run id stored in manifest/report
  --timeout <sec>          Agent timeout override (SWE-bench default 1800; Terminal-Bench uses task.yaml)
  --source-home <dir>      DSH_HOME with Desktop credentials/profile (default: $DSH_HOME or ~/.dsh)
  --exe <path>             DSH Desktop executable override
  --port <n>               CDP port for the isolated Desktop worker (default: 9240)
  --dry-run                Print the plan without launching DSH/Docker
  --resume                 Skip attempts already recorded under --out
  --no-grade               Run agents and save patches/logs without official grading
  --repo-cache <dir>       SWE-bench bare mirror cache (default: <out>/../_cache/repos)
  --repo-base-url <url>    Base URL for SWE-bench repo ids (default: https://github.com)

SWE-bench options:
  --swebench-python <cmd>  Python executable with the swebench package (default: python, or $DSH_SWE_PYTHON)
  --swebench-dataset <name> Dataset name/path passed to official harness (default: SWE-bench/SWE-bench_Lite)
  --swebench-split <name>  Dataset split (default: test)
  --swebench-max-workers <n> Official harness max_workers (default: 4)
  --swebench-test-timeout <sec> Official harness per-instance test timeout (default: 1800)

Terminal-Bench options (agent runs INSIDE the task container):
  --container-agent-cmd <cmd> Command run in the task container; prompt is stdin (default: "dsh headless --json --approval-policy never")
  --container-runtime-dir <dir> Linux DSH runtime directory copied to /opt/dsh-runtime in the task container
  --container-home-dir <dir>   DSH_HOME copied to /root/.dsh in the task container
  --arm-home <arm>=<dir>       Per-arm DSH_HOME for Terminal-Bench (repeatable)
  --arm-runtime <arm>=<dir>    Per-arm Linux DSH runtime directory (repeatable)
  --arm-agent-cmd <arm>=<cmd>  Per-arm command run inside the task container (repeatable)
  --container-env <K=V>        Extra env passed to the agent container (repeatable; values are not written to manifest)
  --docker <cmd>               Docker executable (default: docker)
  --keep-containers            Do not tear down task containers after an attempt (debugging only)

Artifacts per attempt: runs/<arm>/<instance>/attempt-N/{prompt.txt,attempt.json,...}
SWE-bench predictions: predictions/<arm>/attempt-N/<instance>.jsonl (official format)
Reports: summary.json, report.md at the experiment root.
`;

interface CliValues {
  readonly help?: boolean;
  readonly json?: boolean;
  readonly dataset?: string;
  readonly data?: string;
  readonly id?: readonly string[];
  readonly ids?: string;
  readonly "ids-file"?: string;
  readonly filter?: string;
  readonly limit?: string;
  readonly all?: boolean;
  readonly arms?: string;
  readonly attempts?: string;
  readonly out?: string;
  readonly "run-id"?: string;
  readonly run?: string;
  readonly timeout?: string;
  readonly "source-home"?: string;
  readonly exe?: string;
  readonly port?: string;
  readonly "dry-run"?: boolean;
  readonly resume?: boolean;
  readonly "no-grade"?: boolean;
  readonly "repo-cache"?: string;
  readonly "repo-base-url"?: string;
  readonly "swebench-python"?: string;
  readonly "swebench-dataset"?: string;
  readonly "swebench-split"?: string;
  readonly "swebench-max-workers"?: string;
  readonly "swebench-test-timeout"?: string;
  readonly "container-agent-cmd"?: string;
  readonly "container-runtime-dir"?: string;
  readonly "container-home-dir"?: string;
  readonly "arm-home"?: readonly string[];
  readonly "arm-runtime"?: readonly string[];
  readonly "arm-agent-cmd"?: readonly string[];
  readonly "container-env"?: readonly string[];
  readonly docker?: string;
  readonly "keep-containers"?: boolean;
}

const OPTIONS = {
  help: { type: "boolean" },
  json: { type: "boolean" },
  dataset: { type: "string" },
  data: { type: "string" },
  id: { type: "string", multiple: true },
  ids: { type: "string" },
  "ids-file": { type: "string" },
  filter: { type: "string" },
  limit: { type: "string" },
  all: { type: "boolean" },
  arms: { type: "string" },
  attempts: { type: "string" },
  out: { type: "string" },
  "run-id": { type: "string" },
  run: { type: "string" },
  timeout: { type: "string" },
  "source-home": { type: "string" },
  exe: { type: "string" },
  port: { type: "string" },
  "dry-run": { type: "boolean" },
  resume: { type: "boolean" },
  "no-grade": { type: "boolean" },
  "repo-cache": { type: "string" },
  "repo-base-url": { type: "string" },
  "swebench-python": { type: "string" },
  "swebench-dataset": { type: "string" },
  "swebench-split": { type: "string" },
  "swebench-max-workers": { type: "string" },
  "swebench-test-timeout": { type: "string" },
  "container-agent-cmd": { type: "string" },
  "container-runtime-dir": { type: "string" },
  "container-home-dir": { type: "string" },
  "arm-home": { type: "string", multiple: true },
  "arm-runtime": { type: "string", multiple: true },
  "arm-agent-cmd": { type: "string", multiple: true },
  "container-env": { type: "string", multiple: true },
  docker: { type: "string" },
  "keep-containers": { type: "boolean" },
} as const;

function datasetKind(value: string | undefined): DatasetKind {
  if (value === "swebench" || value === "terminal-bench") return value;
  throw new Error(`--dataset must be "swebench" or "terminal-bench"`);
}

function csv(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);
}

function parseArms(value: string | undefined): ArmId[] {
  const ids = csv(value);
  const chosen = (ids.length === 0 ? Object.keys(ARMS) : ids) as string[];
  const out: ArmId[] = [];
  for (const id of chosen) {
    if (!Object.hasOwn(ARMS, id)) throw new Error(`unknown arm "${id}" (known: ${Object.keys(ARMS).join(", ")})`);
    if (!out.includes(id as ArmId)) out.push(id as ArmId);
  }
  return out;
}

function parseIntOption(name: string, raw: string | undefined, fallback: number | undefined): number | undefined {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) throw new Error(`--${name} must be a positive integer`);
  return value;
}

function selection(values: CliValues, defaultAll: boolean) {
  return {
    ids: values.id,
    idsFile: values["ids-file"],
    filter: values.filter,
    limit: parseIntOption("limit", values.limit, undefined),
    all: values.all ?? defaultAll,
  };
}

function loadRecordedAttempts(outDir: string): AttemptRecord[] {
  const records: AttemptRecord[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 6 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.name === "attempt.json") {
        records.push(JSON.parse(fs.readFileSync(full, "utf8")) as AttemptRecord);
      }
    }
  };
  walk(path.join(outDir, "runs"), 0);
  return records;
}

function parseArmAssignments(values: readonly string[] | undefined, option: string): Partial<Record<ArmId, string>> {
  const result: Partial<Record<ArmId, string>> = {};
  for (const entry of values ?? []) {
    const index = entry.indexOf("=");
    if (index <= 0) throw new Error(`--${option} expects <arm>=<value>, got "${entry}"`);
    const arm = entry.slice(0, index);
    const value = entry.slice(index + 1);
    if (!Object.hasOwn(ARMS, arm)) throw new Error(`--${option}: unknown arm "${arm}"`);
    if (value === "") throw new Error(`--${option}: empty value for "${arm}"`);
    result[arm as ArmId] = value;
  }
  return result;
}

function parseContainerEnv(values: readonly string[] | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of values ?? []) {
    const index = entry.indexOf("=");
    if (index <= 0) throw new Error(`--container-env expects KEY=VALUE, got "${entry}"`);
    env[entry.slice(0, index)] = entry.slice(index + 1);
  }
  return env;
}

async function main(argv: readonly string[]): Promise<number> {
  const { values: rawValues, positionals } = parseArgs({ args: [...argv], allowPositionals: true, options: OPTIONS });
  const values = rawValues as CliValues;
  const command = positionals[0];
  if (values.help === true || command === undefined || command === "help") {
    console.log(USAGE.trimEnd());
    return values.help === true || command === "help" ? 0 : 2;
  }

  if (command === "list") {
    if (values.data === undefined) throw new Error("list needs --data <path>");
    const kind = datasetKind(values.dataset);
    const all = loadDataset(kind, values.data);
    const selected = selectItems(all, selection(values, true));
    if (values.json === true) {
      console.log(JSON.stringify(selected, null, 2));
      return 0;
    }
    for (const item of selected) {
      if (item.kind === "swebench") console.log(`${item.id}\tswebench\t${item.repo}\t${item.baseCommit.slice(0, 12)}`);
      else console.log(`${item.id}\tterminal-bench\t${item.difficulty}\t${item.parserName}\t${item.maxAgentTimeoutSec}s`);
    }
    return 0;
  }

  if (command === "run") {
    if (values.data === undefined) throw new Error("run needs --data <path>");
    const kind = datasetKind(values.dataset);
    const all = loadDataset(kind, values.data);
    const instances = selectItems(all, selection(values, false));
    const arms = parseArms(values.arms);
    const attempts = parseIntOption("attempts", values.attempts, 1) as number;
    const timeout = parseIntOption("timeout", values.timeout, undefined) ?? null;
    const runId = values["run-id"] ?? `exp-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    const outDir = values.out ?? path.join(REPO_ROOT, "target", "experiments", runId);
    const sourceHome = values["source-home"] ?? process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh");
    const containerEnv = parseContainerEnv(values["container-env"]);
    const result = await runExperiment({
      dataset: kind,
      dataPath: values.data,
      instances,
      arms,
      attempts,
      outDir,
      runId,
      timeoutSec: timeout,
      dryRun: values["dry-run"] === true,
      resume: values.resume === true,
      noGrade: values["no-grade"] === true,
      sourceHome,
      exe: values.exe,
      port: parseIntOption("port", values.port, 9240),
      repoCacheDir: values["repo-cache"],
      repoBaseUrl: values["repo-base-url"],
      swebench: {
        datasetName: values["swebench-dataset"] ?? "SWE-bench/SWE-bench_Lite",
        split: values["swebench-split"] ?? "test",
        pythonCommand: values["swebench-python"] ?? process.env.DSH_SWE_PYTHON ?? "python",
        maxWorkers: parseIntOption("swebench-max-workers", values["swebench-max-workers"], 4),
        testTimeoutSec: parseIntOption("swebench-test-timeout", values["swebench-test-timeout"], 1800),
      },
      terminal: {
        dockerBinary: values.docker,
        containerAgentCmd: values["container-agent-cmd"],
        containerAgentCmds: parseArmAssignments(values["arm-agent-cmd"], "arm-agent-cmd"),
        containerRuntimeDir: values["container-runtime-dir"],
        containerRuntimeDirs: parseArmAssignments(values["arm-runtime"], "arm-runtime"),
        containerHomeDir: values["container-home-dir"],
        containerHomeDirs: parseArmAssignments(values["arm-home"], "arm-home"),
        containerEnv,
        keepContainers: values["keep-containers"] === true,
      },
      log: (message) => console.log(message),
    });
    if (values["dry-run"] === true) console.log(`dry-run manifest: ${path.join(result.outDir, "manifest.json")} (${result.manifest.instanceIds.length} instances, ${result.manifest.arms.length} arms, ${attempts} attempts)`);
    return 0;
  }

  if (command === "report") {
    if (values.run === undefined) throw new Error("report needs --run <experiment-dir>");
    const outDir = path.resolve(values.run);
    const manifestPath = path.join(outDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) throw new Error(`manifest not found: ${manifestPath}`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ExperimentManifest;
    const records = loadRecordedAttempts(outDir);
    const { markdown } = writeReports(manifest, records, outDir);
    console.log(markdown);
    return 0;
  }

  throw new Error(`unknown command "${command}"`);
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    console.error(`experiments: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
