/**
 * Machine verification of a finished benchmark workspace.
 *
 * No shell anywhere: file checks go through `node:fs` and the one command check
 * goes through `node:child_process.spawn` with an argument array, so the verdict
 * is the same on bash and PowerShell hosts.
 *
 * `fileEquals` compares exact text after CRLF normalization and one tolerated
 * trailing newline; any other surrounding whitespace is a real difference.
 * `contentHashes` walks the checked directory recursively and compares the exact
 * file set, so an added nested file cannot hide behind a flat listing.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

import { normalizeRelative, resolveInside } from "./paths.ts";
import { isRecord } from "./guards.ts";
import type { CheckResult, VerifyCheck, VerifyOptions, VerifyResult } from "./types.ts";
import { CHECK_TYPES } from "./types.ts";

/** The update-lock sidecar written beside files edited through the ops tools. */
const REPLACE_LOCK_SIDECAR = /^\.dsh-ops-update-[0-9a-f]{64}\.lock$/;

/** Verify a workspace against a task's check list. */
export async function verifyWorkspace(
  workspace: string,
  checks: readonly VerifyCheck[] = [],
  fixtureExports: Record<string, unknown> = {},
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    let result: CheckResult;
    try {
      result = await runCheck(workspace, check, fixtureExports, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { type: String(check?.type ?? "unknown"), passed: false, detail: `check threw: ${message}` };
    }
    results.push({ ...result, detail: short(result.detail) });
  }
  return { passed: results.every((result) => result.passed), checks: results };
}

async function runCheck(
  workspace: string,
  check: VerifyCheck,
  fixtureExports: Record<string, unknown>,
  options: VerifyOptions,
): Promise<CheckResult> {
  const base: CheckResult = { type: check.type, passed: false, detail: "" };
  const expected = resolveExpected(check, fixtureExports);

  switch (check.type) {
    case "fileExists": {
      const target = resolveInside(workspace, check.path ?? "", "check path");
      base.path = check.path;
      base.passed = fs.existsSync(target) && fs.statSync(target).isFile();
      base.detail = base.passed ? "present" : "file not found";
      return base;
    }
    case "fileMissing": {
      const target = resolveInside(workspace, check.path ?? "", "check path");
      base.path = check.path;
      base.passed = !fs.existsSync(target);
      base.detail = base.passed ? "absent as required" : `unexpectedly present: ${check.path}`;
      return base;
    }
    case "fileEquals": {
      const target = resolveInside(workspace, check.path ?? "", "check path");
      base.path = check.path;
      if (!fs.existsSync(target)) {
        base.detail = "file not found";
        return base;
      }
      const actual = exactText(read(workspace, check.path ?? ""));
      const want = exactText(expectedText(expected));
      base.passed = actual === want;
      base.detail = base.passed ? "matches expected content" : `expected ${short(want)} / got ${short(actual)}`;
      return base;
    }
    case "fileContains": {
      const target = resolveInside(workspace, check.path ?? "", "check path");
      base.path = check.path;
      if (!fs.existsSync(target)) {
        base.detail = "file not found";
        return base;
      }
      const actual = read(workspace, check.path ?? "");
      const needle = expectedText(expected);
      base.passed = actual !== "" && actual.includes(needle);
      base.detail = base.passed
        ? `contains ${short(needle)}`
        : `does not contain ${short(needle)} (file is ${Buffer.byteLength(actual, "utf8")} bytes)`;
      return base;
    }
    case "fileLines": {
      const target = resolveInside(workspace, check.path ?? "", "check path");
      base.path = check.path;
      if (!fs.existsSync(target)) {
        base.detail = "file not found";
        return base;
      }
      const actual = contentLines(read(workspace, check.path ?? ""));
      const want = Array.isArray(expected)
        ? expected.map((line) => String(line).trim())
        : [expectedText(expected)];
      base.passed = actual.length === want.length && actual.every((line, index) => line === want[index]);
      base.detail = base.passed
        ? `${actual.length} line(s) match`
        : `expected ${want.length} line(s) [${short(want.join("\n"))}] / got ${actual.length} line(s) [${short(actual.join("\n"))}]`;
      return base;
    }
    case "countFiles": {
      const dir = resolveInside(workspace, check.dir ?? ".", "check dir");
      base.path = check.dir ?? ".";
      if (!fs.existsSync(dir)) {
        base.detail = `directory not found: ${check.dir ?? "."}`;
        return base;
      }
      const count = countFiles(dir, {
        prefix: check.prefix ?? "",
        suffix: check.suffix ?? "",
        extension: check.extension ?? "",
      });
      const want = Number(Array.isArray(expected) ? expected.length : expected);
      base.passed = count === want;
      base.detail = base.passed ? `${count} file(s) as expected` : `expected ${want} file(s) / got ${count}`;
      return base;
    }
    case "contentHashes": {
      const dir = resolveInside(workspace, check.dir ?? ".", "check dir");
      base.path = check.dir ?? ".";
      if (!fs.existsSync(dir)) {
        base.detail = `directory not found: ${check.dir ?? "."}`;
        return base;
      }
      const wanted: { path: string; sha256: string }[] = [];
      if (Array.isArray(expected)) {
        for (const entry of expected) {
          if (!isRecord(entry)) continue;
          if (typeof entry.path !== "string" || typeof entry.sha256 !== "string") continue;
          wanted.push({ path: normalizeRelative(entry.path, "contentHashes path"), sha256: entry.sha256 });
        }
      }
      if (wanted.length === 0) {
        base.detail = "contentHashes expects a non-empty fixture export of [{path, sha256}]";
        return base;
      }
      const actual = new Map<string, string>();
      const walk = (current: string, prefix: string): void => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          if (REPLACE_LOCK_SIDECAR.test(entry.name)) continue;
          const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
          if (entry.isDirectory()) {
            walk(path.join(current, entry.name), relative);
            continue;
          }
          if (!entry.isFile()) continue;
          const digest = createHash("sha256")
            .update(fs.readFileSync(path.join(current, entry.name)))
            .digest("hex");
          actual.set(relative, digest);
        }
      };
      walk(dir, "");
      const problems: string[] = [];
      for (const entry of wanted) {
        if (!actual.has(entry.path)) problems.push(`missing: ${entry.path}`);
        else if (actual.get(entry.path) !== entry.sha256) problems.push(`content changed: ${entry.path}`);
      }
      const wantedPaths = new Set(wanted.map((entry) => entry.path));
      for (const name of actual.keys()) {
        if (!wantedPaths.has(name)) problems.push(`unexpected: ${name}`);
      }
      base.passed = problems.length === 0;
      base.detail = base.passed
        ? `${wanted.length} file(s) byte-identical`
        : problems.length > 3
          ? `${problems.slice(0, 3).join(", ")} (+${problems.length - 3} more)`
          : problems.join(", ");
      return base;
    }
    case "command": {
      const command = check.command === "node" ? (options.execPath ?? process.execPath) : check.command;
      if (typeof command !== "string" || command === "") {
        base.detail = "command check without a command";
        return base;
      }
      const args = (check.args ?? []).map((arg) => String(arg));
      const cwd = resolveInside(workspace, check.cwd ?? ".", "command cwd");
      const wantedExit = typeof check.exitCode === "number" ? check.exitCode : 0;
      const outcome = await spawnCommand(command, args, cwd, options.commandTimeoutMs ?? 120_000);
      base.passed = outcome.exitCode === wantedExit;
      base.detail = base.passed
        ? `exit ${outcome.exitCode}`
        : `expected exit ${wantedExit} / got ${
            outcome.exitCode === null ? `no exit code (${outcome.stderr || outcome.signal || "unknown"})` : outcome.exitCode
          }`;
      return base;
    }
    default:
      base.detail = `unknown check type "${String(check.type)}" (known: ${CHECK_TYPES.join(", ")})`;
      return base;
  }
}

/** Resolve the expected value of a check: `expect` names a fixture export, others are literals. */
function resolveExpected(check: VerifyCheck, fixtureExports: Record<string, unknown>): unknown {
  if (check.expect !== undefined) {
    if (!Object.hasOwn(fixtureExports, check.expect)) {
      throw new Error(
        `fixture exports have no key "${check.expect}" (known: ${Object.keys(fixtureExports).sort().join(", ")})`,
      );
    }
    return fixtureExports[check.expect];
  }
  if (check.text !== undefined) return check.text;
  if (check.lines !== undefined) return check.lines;
  if (check.count !== undefined) return check.count;
  return undefined;
}

/** The text a single-value check compares against. */
function expectedText(expected: unknown): string {
  if (Array.isArray(expected)) return expected.join("\n");
  return expected === undefined ? "" : String(expected);
}

/** Read a workspace file as UTF-8 with CRLF folded to LF. */
function read(workspace: string, relative: string): string {
  return fs.readFileSync(resolveInside(workspace, relative, "read path"), "utf8").replace(/\r\n/g, "\n");
}

/**
 * The comparison view of `fileEquals`: CRLF folded, exactly one trailing newline
 * tolerated, everything else significant.
 */
function exactText(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  return normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
}

/** The comparison view of a text file for `fileLines`: trimmed, blank lines dropped. */
export function contentLines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/** Count files under a directory (recursively) matching the name filters. */
export function countFiles(
  dir: string,
  filters: { prefix?: string; suffix?: string; extension?: string } = {},
): number {
  const { prefix = "", suffix = "", extension = "" } = filters;
  let count = 0;
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(target);
        continue;
      }
      if (!entry.isFile()) continue;
      if (prefix !== "" && !entry.name.startsWith(prefix)) continue;
      if (suffix !== "" && !entry.name.endsWith(suffix)) continue;
      if (extension !== "" && path.extname(entry.name).toLowerCase() !== extension.toLowerCase()) continue;
      count += 1;
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return count;
}

export interface SpawnOutcome {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Spawn a command without a shell and collect its exit status. The child's
 * output is deliberately not piped: a command check compares exit codes only,
 * and a confined parent cannot always open the pipes a capturing spawn needs.
 */
export function spawnCommand(
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<SpawnOutcome> {
  const { promise, resolve } = Promise.withResolvers<SpawnOutcome>();
  let child;
  try {
    child = spawn(command, args, { cwd, stdio: "ignore", windowsHide: true, env: process.env });
  } catch (error) {
    resolve({ exitCode: null, signal: null, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
    return promise;
  }
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    try {
      child.kill("SIGKILL");
    } catch {
      // The child may already be gone; the timeout verdict stands.
    }
    resolve({ exitCode: null, signal: "timeout", stdout: "", stderr: `command timed out after ${timeoutMs} ms` });
  }, timeoutMs);
  timer.unref();
  child.once("error", (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    const code = (error as NodeJS.ErrnoException).code;
    resolve({ exitCode: null, signal: null, stdout: "", stderr: code ?? error.message });
  });
  child.once("close", (code, signal) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ exitCode: code, signal, stdout: "", stderr: "" });
  });
  return promise;
}

/** A detail string is read by a human in a report: keep it short. */
function short(text: string): string {
  const flat = String(text).replace(/\n/g, "\\n");
  return flat.length <= 200 ? flat : `${flat.slice(0, 200)}…`;
}
