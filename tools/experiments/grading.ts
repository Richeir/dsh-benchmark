import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import type { GradeRecord } from "./types.ts";

export interface PredictionRecord {
  readonly instance_id: string;
  readonly model_name_or_path: string;
  readonly model_patch: string;
}

/** Write SWE-bench's predictions JSONL format. */
export function writePredictions(file: string, records: readonly PredictionRecord[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The official harness opens predictions with Python's locale default on
  // Windows (GBK here), so keep the JSONL pure ASCII with \u escapes.
  const asciiJson = (record: PredictionRecord): string =>
    JSON.stringify(record).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  fs.writeFileSync(file, records.map(asciiJson).join("\n") + "\n", "ascii");
}

/** SWE-bench replaces "/" in model names for report paths, so keep this slug simple. */
export function predictionModelName(armId: string, attempt: number): string {
  return `dsh-${armId}-a${attempt}`.replace(/[^A-Za-z0-9._-]/g, "-");
}

function findReport(root: string, runId: string, instanceId: string): string | null {
  const preferred = path.join(root, "logs", "run_evaluation", runId);
  const matches: string[] = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = path.join(dir, entry.name);
      if (seen.has(child)) continue;
      seen.add(child);
      if (entry.name === runId) {
        const candidate = findReportUnder(child, instanceId);
        if (candidate !== null) matches.push(candidate);
        continue;
      }
      walk(child, depth + 1);
    }
  };
  if (fs.existsSync(preferred)) {
    const candidate = findReportUnder(preferred, instanceId);
    if (candidate !== null) return candidate;
  }
  walk(root, 0);
  return matches[0] ?? null;
}

function findReportUnder(runDir: string, instanceId: string): string | null {
  let models: fs.Dirent[];
  try {
    models = fs.readdirSync(runDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const model of models) {
    if (!model.isDirectory()) continue;
    const candidate = path.join(runDir, model.name, instanceId, "report.json");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readReport(file: string, instanceId: string): { resolved: boolean; detail: string } {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed === null || typeof parsed !== "object") return { resolved: false, detail: "report is not an object" };
  const obj = parsed as Record<string, unknown>;
  const entry = instanceId in obj ? obj[instanceId] : obj;
  if (entry === null || typeof entry !== "object") return { resolved: false, detail: "report has no instance entry" };
  const resolved = (entry as { resolved?: unknown }).resolved === true;
  return { resolved, detail: JSON.stringify(entry).slice(0, 2_000) };
}

export interface SwebenchGradeOptions {
  readonly instanceId: string;
  readonly armId: string;
  readonly attempt: number;
  readonly predictionsPath: string;
  readonly modelName: string;
  readonly datasetName: string;
  readonly split?: string;
  readonly graderDir: string;
  readonly pythonCommand?: string;
  readonly pythonPrefixArgs?: readonly string[];
  readonly maxWorkers?: number;
  readonly testTimeoutSec?: number;
}

/**
 * Run the official SWE-bench harness for one prediction and read its report.json.
 * The official harness needs Docker and the swebench Python package; both stay
 * outside the DSH session/workspace.
 */
export function gradeSwebenchAttempt(options: SwebenchGradeOptions): GradeRecord {
  fs.mkdirSync(options.graderDir, { recursive: true });
  const runId = `${options.armId}-a${options.attempt}-${options.instanceId}`.replace(/[^A-Za-z0-9._-]/g, "-");
  const python = options.pythonCommand ?? "python";
  const args = [
    ...(options.pythonPrefixArgs ?? []),
    "-m",
    "swebench.harness.run_evaluation",
    "--dataset_name",
    options.datasetName,
    "--split",
    options.split ?? "test",
    "--predictions_path",
    path.resolve(options.predictionsPath),
    "--run_id",
    runId,
    "--max_workers",
    String(options.maxWorkers ?? 4),
    "--timeout",
    String(options.testTimeoutSec ?? 1_800),
    "--instance_ids",
    options.instanceId,
  ];
  const result = spawnSync(python, args, {
    cwd: options.graderDir,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8",
    },
  });
  const logPath = path.join(options.graderDir, "grader.log");
  fs.writeFileSync(logPath, `$ ${python} ${args.join(" ")}\n\n--- stdout ---\n${result.stdout ?? ""}\n--- stderr ---\n${result.stderr ?? ""}\n`);
  if (result.error) {
    return { resolved: false, status: "error", detail: `grader failed to start: ${result.error.message}` };
  }
  const reportPath = findReport(options.graderDir, runId, options.instanceId);
  if (reportPath !== null) {
    try {
      const report = readReport(reportPath, options.instanceId);
      return {
        resolved: report.resolved,
        status: report.resolved ? "resolved" : "unresolved",
        detail: report.detail,
        reportPath,
      };
    } catch (error) {
      return { resolved: false, status: "error", detail: `cannot read grader report: ${error instanceof Error ? error.message : String(error)}`, reportPath };
    }
  }
  if (result.status !== 0) {
    return {
      resolved: false,
      status: "error",
      detail: `grader exited ${String(result.status)} without report.json: ${(result.stderr || result.stdout || "").trim().slice(0, 1_000)}`,
    };
  }
  return { resolved: false, status: "unresolved", detail: "grader produced no report.json (empty or skipped patch)" };
}

export interface TerminalTestResult {
  readonly resolved: boolean;
  readonly exitCode: number | null;
  readonly tests: Record<string, string>;
  readonly detail: string;
}

/** Parse the final pytest summary line; other parsers fall back to the script exit code. */
export function parseTerminalTests(parserName: string, output: string, exitCode: number | null): TerminalTestResult {
  const tests: Record<string, string> = {};
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (parserName === "pytest") {
    const summary = [...lines].reverse().find((line) => /\b(passed|failed|error|errors|skipped|xfailed|xpassed)\b/.test(line) && /={2,}|\bin\s+[\d.]+s\b/.test(line));
    if (summary !== undefined) {
      for (const match of summary.matchAll(/(\d+)\s+(passed|failed|errors?|skipped|xfailed|xpassed)\b/g)) {
        tests[match[2]] = match[1];
      }
      const bad = Number(tests.failed ?? 0) + Number(tests.error ?? 0) + Number(tests.errors ?? 0);
      const good = Number(tests.passed ?? 0) + Number(tests.xfailed ?? 0) + Number(tests.xpassed ?? 0) + Number(tests.skipped ?? 0);
      if (bad > 0) return { resolved: false, exitCode, tests, detail: summary };
      if (good > 0) return { resolved: exitCode === 0, exitCode, tests, detail: summary };
    }
  }
  return {
    resolved: exitCode === 0,
    exitCode,
    tests,
    detail: exitCode === 0 ? "test command exited 0" : `test command exited ${String(exitCode)}`,
  };
}
