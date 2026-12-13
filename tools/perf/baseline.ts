#!/usr/bin/env node
/**
 * Local performance baseline: runner startup overhead and, when a built app
 * binary exists, cold start to setup completion plus working-set samples.
 *
 *   npm run perf:baseline
 *
 * Writes target/perf-baseline.json and prints a table. This is a snapshot on
 * one machine, not a budget; the design report's numbers are targets.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

interface Baseline {
  takenAt: string;
  node: string;
  runnerStartupMs: { min: number; median: number; max: number };
  app: {
    exe: string;
    exeModifiedAt: string;
    coldStartMs: number | null;
    workingSetMb: { at2s: number | null; at6s: number | null };
  } | null;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

async function runnerStartup(samples: number): Promise<Baseline["runnerStartupMs"]> {
  const times: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const started = performance.now();
    const result = spawnSync(
      process.execPath,
      [path.join(repoRoot, "tools", "bench", "run.ts"), "--help"],
      { cwd: repoRoot, encoding: "utf8", timeout: 60_000 },
    );
    if (result.status !== 0) {
      throw new Error(`runner --help failed: ${result.stderr || result.error?.message}`);
    }
    times.push(performance.now() - started);
  }
  return {
    min: Math.min(...times),
    median: median(times),
    max: Math.max(...times),
  };
}

function findAppBinary(): string | null {
  for (const candidate of [
    path.join(repoRoot, "target", "release", "dsh-benchmark.exe"),
    path.join(repoRoot, "target", "debug", "dsh-benchmark.exe"),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function workingSetMb(pid: number): Promise<number | null> {
  if (process.platform !== "win32") return null;
  const result = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.status !== 0) return null;
  const match = /"([\d,]+)\s*K"/.exec(result.stdout);
  if (!match) return null;
  const kb = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(kb) ? Math.round((kb / 1024) * 10) / 10 : null;
}

/**
 * Cold start: spawn the app and time until its logger reports the config root
 * (setup completion). The window is created after setup, so this is a lower
 * bound on "app is usable".
 */
async function appColdStart(exe: string): Promise<Baseline["app"]> {
  const started = performance.now();
  const child = spawn(exe, { stdio: ["ignore", "pipe", "pipe"] });
  let coldStartMs: number | null = null;
  const { promise: seenPromise, resolve: settleSeen } = Promise.withResolvers<boolean>();
  let settled = false;
  const finish = (value: boolean): void => {
    if (!settled) {
      settled = true;
      settleSeen(value);
    }
  };
  child.stderr.on("data", (chunk: Buffer) => {
    if (chunk.toString().includes("config root at") && coldStartMs === null) {
      coldStartMs = performance.now() - started;
      finish(true);
    }
  });
  child.on("exit", () => finish(false));
  setTimeout(() => finish(false), 60_000);
  const seen = await seenPromise;

  let at2s: number | null = null;
  let at6s: number | null = null;
  if (seen && child.pid) {
    await delay(2_000);
    at2s = await workingSetMb(child.pid);
    await delay(4_000);
    at6s = await workingSetMb(child.pid);
  }

  if (process.platform === "win32" && child.pid) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      timeout: 15_000,
    });
  } else {
    child.kill("SIGKILL");
  }

  return {
    exe,
    exeModifiedAt: fs.statSync(exe).mtime.toISOString(),
    coldStartMs: seen ? coldStartMs : null,
    workingSetMb: { at2s, at6s },
  };
}

async function main(): Promise<number> {
  const baseline: Baseline = {
    takenAt: new Date().toISOString(),
    node: process.version,
    runnerStartupMs: await runnerStartup(5),
    app: null,
  };

  const exe = findAppBinary();
  if (exe) baseline.app = await appColdStart(exe);

  const outPath = path.join(repoRoot, "target", "perf-baseline.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(baseline, null, 2));

  console.log(`perf baseline written to ${outPath}`);
  console.log(`node: ${baseline.node}`);
  console.log(
    `runner startup (5 samples): min ${baseline.runnerStartupMs.min.toFixed(0)}ms · median ${baseline.runnerStartupMs.median.toFixed(0)}ms · max ${baseline.runnerStartupMs.max.toFixed(0)}ms`,
  );
  if (baseline.app) {
    const cold =
      baseline.app.coldStartMs === null ? "n/a" : `${baseline.app.coldStartMs.toFixed(0)}ms`;
    const ws = baseline.app.workingSetMb;
    console.log(
      `app (${path.basename(baseline.app.exe)} @ ${baseline.app.exeModifiedAt}): cold start ${cold} · working set @2s ${ws.at2s ?? "n/a"} MB · @6s ${ws.at6s ?? "n/a"} MB`,
    );
  } else {
    console.log("app binary not found; build one first (npm run tauri:build)");
  }
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`perf baseline: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);