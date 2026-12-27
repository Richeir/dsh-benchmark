import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import type { BenchmarkInstance, DatasetKind, SwebenchInstance, TerminalBenchTask } from "./types.ts";

function fail(origin: string, message: string): never {
  throw new Error(`${origin}: ${message}`);
}

function stringField(raw: Record<string, unknown>, key: string, origin: string): string {
  const value = raw[key];
  if (typeof value !== "string" || value.trim() === "") fail(origin, `missing string field "${key}"`);
  return value;
}

function stringList(value: unknown, origin: string, key: string): string[] {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) {
    if (value.some((entry) => typeof entry !== "string")) fail(origin, `"${key}" must contain strings`);
    return value as string[];
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (text.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string")) {
          return fail(origin, `"${key}" must be a JSON array of strings or a string array`);
        }
        return parsed as string[];
      } catch (error) {
        return fail(origin, `"${key}" is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return text === "" ? [] : [text];
  }
  return fail(origin, `"${key}" must be an array or JSON-encoded array of strings`);
}

/** Parse a SWE-bench instance array or JSONL export into the normalized shape. */
export function parseSwebenchRecords(records: readonly unknown[], origin: string): SwebenchInstance[] {
  const seen = new Set<string>();
  return records.map((entry, index) => {
    const where = `${origin}[${index}]`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) fail(where, "instance must be an object");
    const raw = entry as Record<string, unknown>;
    const id = stringField(raw, "instance_id", where);
    if (seen.has(id)) fail(where, `duplicate instance_id "${id}"`);
    seen.add(id);
    const repo = stringField(raw, "repo", where);
    const baseCommit = stringField(raw, "base_commit", where);
    const problemStatement = stringField(raw, "problem_statement", where);
    const testPatch = typeof raw.test_patch === "string" ? raw.test_patch : null;
    return {
      kind: "swebench",
      id,
      repo,
      baseCommit,
      problemStatement,
      testPatch,
      failToPass: stringList(raw.FAIL_TO_PASS, where, "FAIL_TO_PASS"),
      passToPass: stringList(raw.PASS_TO_PASS, where, "PASS_TO_PASS"),
      raw,
    };
  });
}

export function loadSwebench(pathname: string): SwebenchInstance[] {
  const absolute = path.resolve(pathname);
  const text = fs.readFileSync(absolute, "utf8").trim();
  if (text === "") fail(absolute, "dataset file is empty");
  let records: unknown[];
  if (text.startsWith("[")) {
    const parsed: unknown = JSON.parse(text);
    records = parsed as unknown[];
  } else if (text.startsWith("{")) {
    // Accept either a JSONL stream or a single instance object.
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
    if (lines.length === 1) {
      const parsed: unknown = JSON.parse(lines[0]);
      if (Array.isArray(parsed)) records = parsed;
      else if (parsed !== null && typeof parsed === "object" && "instances" in parsed && Array.isArray((parsed as { instances?: unknown }).instances)) {
        records = (parsed as { instances: unknown[] }).instances;
      } else records = [parsed];
    } else {
      records = lines.map((line, i) => {
        try {
          return JSON.parse(line) as unknown;
        } catch (error) {
          return fail(`${absolute}:${i + 1}`, `invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    }
  } else {
    return fail(absolute, "expected a JSON array, JSON object, or JSONL stream");
  }
  if (!Array.isArray(records)) fail(absolute, "dataset root must be an array or JSONL records");
  return parseSwebenchRecords(records, absolute);
}

/** Load legacy Terminal-Bench task directories (task.yaml + tests/run-tests.sh). */
export function loadTerminalBench(root: string): TerminalBenchTask[] {
  const absolute = path.resolve(root);
  const entries = fs.readdirSync(absolute, { withFileTypes: true }).filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  const tasks: TerminalBenchTask[] = [];
  for (const entry of entries) {
    const dir = path.join(absolute, entry.name);
    const taskYaml = path.join(dir, "task.yaml");
    if (!fs.existsSync(taskYaml)) continue;
    let raw: unknown;
    try {
      raw = parseYaml(fs.readFileSync(taskYaml, "utf8"));
    } catch (error) {
      fail(taskYaml, `invalid YAML: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) fail(taskYaml, "task.yaml must be a mapping");
    const doc = raw as Record<string, unknown>;
    const instruction = stringField(doc, "instruction", taskYaml);
    const numberOr = (key: string, fallback: number): number => {
      const value = doc[key];
      return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
    };
    tasks.push({
      kind: "terminal-bench",
      id: entry.name,
      dir,
      instruction,
      difficulty: typeof doc.difficulty === "string" ? doc.difficulty : "unknown",
      parserName: typeof doc.parser_name === "string" ? doc.parser_name : "pytest",
      maxAgentTimeoutSec: numberOr("max_agent_timeout_sec", 360),
      maxTestTimeoutSec: numberOr("max_test_timeout_sec", 60),
      runTestsInSameShell: doc.run_tests_in_same_shell === true,
    });
  }
  if (tasks.length === 0) fail(absolute, "no task directories with task.yaml found");
  return tasks;
}

export function loadDataset(kind: DatasetKind, dataPath: string): BenchmarkInstance[] {
  return kind === "swebench" ? loadSwebench(dataPath) : loadTerminalBench(dataPath);
}
