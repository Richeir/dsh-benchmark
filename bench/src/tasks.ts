/**
 * Task corpus loading and structure validation.
 *
 * The corpus is the experiment, so its shape is checked before anything is
 * measured: a task that silently loses its `verify` list would score zero tokens
 * and zero failures and look like a win. Failures name the file and the field.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { GENERATORS } from "./fixtures/index.ts";
import { isRecord } from "./guards.ts";
import { CHECK_TYPES } from "./types.ts";
import type { CheckType, Task, VerifyCheck } from "./types.ts";

/** The directory holding `*.task.json`. */
export const TASKS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "tasks");
/** The per-task deadline when a task does not set one: 15 min, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 900_000;
/** The floor a `timeoutMs` may take (1000 ms): below it a task measures the killer, not the model. */
export const MIN_TIMEOUT_MS = 1_000;
/** The ceiling a `timeoutMs` may take (86_400_000 ms = 24 h). */
export const MAX_TIMEOUT_MS = 86_400_000;
/** The ceiling a `repeat` may take: a budget, so evidence stays bounded. */
export const MAX_REPEAT = 100;
/** Every field a task file may carry; anything else is a typo, not an extension. */
export const TASK_FIELDS = ["id", "title", "prompt", "fixture", "verify", "repeat", "timeoutMs"];
/** Every field a `fixture` block may carry. */
export const FIXTURE_FIELDS = ["generator", "params"];
/** Every field a `verify` check may carry; which are required depends on `type`. */
export const CHECK_FIELDS = [
  "type",
  "path",
  "dir",
  "command",
  "args",
  "cwd",
  "exitCode",
  "prefix",
  "suffix",
  "extension",
  "expect",
  "text",
  "lines",
  "count",
];
/** The check types this repository ships; `verify.ts` is the authority. */
export const KNOWN_CHECK_TYPES: readonly string[] = CHECK_TYPES;

/** Which parameter each check type needs besides its expected value. */
const CHECK_LOCATION_FIELDS: Record<CheckType, string> = {
  fileExists: "path",
  fileMissing: "path",
  fileEquals: "path",
  fileContains: "path",
  fileLines: "path",
  countFiles: "dir",
  contentHashes: "dir",
  command: "command",
};
/** The expectation keys a check may set, at most one of them. */
const CHECK_EXPECTATION_FIELDS = ["expect", "text", "lines", "count"] as const;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read and parse one task file, naming it when it cannot be read or parsed. */
export function readTask(file: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`${path.basename(file)}: cannot be read (${messageOf(error)})`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`${path.basename(file)}: not valid JSON (${messageOf(error)})`);
  }
}

/** Load and validate every `*.task.json` in a directory, sorted by file name. */
export function loadTasks(dir = TASKS_DIR): Task[] {
  if (!fs.existsSync(dir)) throw new Error(`task directory not found: ${dir}`);
  const names = fs.readdirSync(dir).filter((name) => name.endsWith(".task.json")).sort();
  if (names.length === 0) throw new Error(`no *.task.json files in ${dir}`);
  return names.map((name) => validateTask(readTask(path.join(dir, name)), name));
}

/** Validate one task and return it with `repeat` and `timeoutMs` materialized. */
export function validateTask(input: unknown, origin = "task"): Task {
  const fail = (message: string): never => {
    throw new Error(`${origin}: ${message}`);
  };
  if (!isRecord(input)) return fail("task must be a JSON object");
  rejectUnknown(input, TASK_FIELDS, "", fail);

  const id = input.id;
  if (typeof id !== "string" || id.trim() === "") return fail('"id" must be a non-empty string');
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) return fail(`"${id}" is not a slug-able id`);
  const title = input.title;
  if (typeof title !== "string" || title.trim() === "") return fail('"title" must be a non-empty string');
  const prompt = input.prompt;
  if (typeof prompt !== "string" || prompt.trim() === "") return fail('"prompt" must be a non-empty string');
  if (prompt.startsWith("-")) return fail('prompt must not start with "-" (the launcher would read it as an option)');
  if (prompt.startsWith(" ")) return fail("prompt must not start with whitespace");
  if (prompt.includes("\0")) return fail("prompt must not contain NUL");

  const fixture = input.fixture;
  if (!isRecord(fixture)) return fail('"fixture" must be an object');
  rejectUnknown(fixture, FIXTURE_FIELDS, "fixture ", fail);
  const generator = fixture.generator;
  if (typeof generator !== "string" || generator.trim() === "") {
    return fail('"fixture.generator" must be a non-empty string');
  }
  if (!Object.hasOwn(GENERATORS, generator)) {
    return fail(
      `unknown fixture generator "${generator}" (known: ${Object.keys(GENERATORS).sort().join(", ")})`,
    );
  }
  const rawParams = fixture.params;
  if (rawParams !== undefined && !isRecord(rawParams)) return fail('"fixture.params" must be an object');
  const params = (rawParams ?? {}) as Record<string, unknown>;

  const verify = input.verify;
  if (!Array.isArray(verify) || verify.length === 0) return fail('"verify" must be a non-empty array');
  verify.forEach((check, index) => validateCheck(check, index, fail));

  const timeout = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS) {
    return fail(
      `"timeoutMs" must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms, got ${String(input.timeoutMs)}`,
    );
  }
  const repeat = input.repeat ?? 1;
  if (typeof repeat !== "number" || !Number.isInteger(repeat) || repeat <= 0 || repeat > MAX_REPEAT) {
    return fail(`"repeat" must be an integer between 1 and ${MAX_REPEAT}, got ${String(input.repeat)}`);
  }

  return {
    id,
    title,
    prompt,
    fixture: { generator, params },
    verify: verify as readonly VerifyCheck[],
    repeat,
    timeoutMs: timeout,
  };
}

function rejectUnknown(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  fail: (message: string) => never,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    fail(`unknown ${where}field(s) ${unknown.map((key) => `"${key}"`).join(", ")} (known: ${allowed.join(", ")})`);
  }
}

function validateCheck(check: unknown, index: number, fail: (message: string) => never): void {
  if (!isRecord(check)) return fail(`verify[${index}] must be an object`);
  rejectUnknown(check, CHECK_FIELDS, "", (message) => fail(`verify[${index}] has ${message}`));

  const type = check.type;
  if (typeof type !== "string" || !KNOWN_CHECK_TYPES.includes(type)) {
    return fail(`verify[${index}] has unknown check type "${String(type)}" (known: ${KNOWN_CHECK_TYPES.join(", ")})`);
  }
  const checkType = type as CheckType;
  const locationField = CHECK_LOCATION_FIELDS[checkType];
  const location = check[locationField];
  if (typeof location !== "string" || location === "") {
    return fail(`verify[${index}] of type "${checkType}" needs a non-empty "${locationField}"`);
  }

  const expectations = CHECK_EXPECTATION_FIELDS.filter((key) => check[key] !== undefined);
  const needsValue = checkType !== "fileExists" && checkType !== "fileMissing" && checkType !== "command";
  if (needsValue && expectations.length === 0) {
    return fail(`verify[${index}] of type "${checkType}" needs one of ${CHECK_EXPECTATION_FIELDS.map((key) => `"${key}"`).join("/")}`);
  }
  if (expectations.length > 1) {
    return fail(`verify[${index}] sets more than one expectation: ${expectations.join(", ")}`);
  }
  if (check.expect !== undefined && (typeof check.expect !== "string" || check.expect === "")) {
    return fail(`verify[${index}] "expect" must be a non-empty string`);
  }
  if (check.text !== undefined && typeof check.text !== "string") return fail(`verify[${index}] "text" must be a string`);
  if (check.count !== undefined && (typeof check.count !== "number" || !Number.isInteger(check.count))) {
    return fail(`verify[${index}] "count" must be an integer`);
  }
  if (check.lines !== undefined && (!Array.isArray(check.lines) || check.lines.some((line) => typeof line !== "string"))) {
    return fail(`verify[${index}] "lines" must be an array of strings`);
  }
  if (check.args !== undefined && (!Array.isArray(check.args) || check.args.some((arg) => typeof arg !== "string"))) {
    return fail(`verify[${index}] "args" must be an array of strings`);
  }
  if (check.exitCode !== undefined && (typeof check.exitCode !== "number" || !Number.isInteger(check.exitCode))) {
    return fail(`verify[${index}] "exitCode" must be an integer`);
  }
  if (check.cwd !== undefined && (typeof check.cwd !== "string" || check.cwd === "")) {
    return fail(`verify[${index}] "cwd" must be a non-empty string`);
  }
  for (const key of ["prefix", "suffix", "extension"] as const) {
    if (check[key] !== undefined && typeof check[key] !== "string") {
      return fail(`verify[${index}] "${key}" must be a string`);
    }
  }
}

/** Select tasks by id, preserving corpus order, and reject unknown ids. */
export function selectTasks(tasks: readonly Task[], ids: readonly string[] = []): Task[] {
  if (ids.length === 0) return [...tasks];
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new Error(`unknown task id(s): ${missing.join(", ")} (known: ${tasks.map((task) => task.id).join(", ")})`);
  }
  return ids.map((id) => byId.get(id)!);
}
