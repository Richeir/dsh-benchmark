#!/usr/bin/env node
/**
 * Mirror benchmark sweep sessions into a normal DeepSeek Harness DSH_HOME so
 * they show up in the desktop app's Session list.
 *
 * The benchmark runner deliberately uses an isolated home. This command copies
 * the finished session (and its projection cache) and merges the workspace row
 * into the target home:
 *
 *   node tools/bench/mirror.ts --sweep target/bench-desktop/ops-config-r2
 *
 * Close the desktop app before running this: the app may persist its own
 * workspace store on exit. The command backs up workspace.json before writing.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { SessionMetrics } from "./types.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

interface MirroredTask {
  readonly taskId: string;
  readonly sessionId: string;
  readonly slug: string;
  readonly workspace: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly newWorkspace: boolean;
  readonly sessionCopied: boolean;
  readonly cacheCopied: boolean;
}

interface TaskResultFile {
  readonly taskId?: string;
  readonly workspace?: string;
  readonly workspaceTitle?: string;
  readonly session?: SessionMetrics;
}

function normalizePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function latestSweep(): string {
  const root = path.join(repoRoot, "target", "bench-desktop");
  const names = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(root, entry.name))
    .filter((dir) => fs.existsSync(path.join(dir, "summary.json")))
    .sort((left, right) => fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs);
  if (names.length === 0) throw new Error(`no sweep with summary.json under ${root}`);
  return names[0];
}

function readResults(sweep: string): TaskResultFile[] {
  const tasksDir = path.join(sweep, "tasks");
  if (!fs.existsSync(tasksDir)) throw new Error(`no tasks directory in ${sweep}`);
  return fs.readdirSync(tasksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(tasksDir, entry.name, "result.json"))
    .filter((file) => fs.existsSync(file))
    .map((file) => JSON.parse(fs.readFileSync(file, "utf8")) as TaskResultFile);
}

async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      sweep: { type: "string" },
      home: { type: "string" },
      "title-prefix": { type: "string" },
      force: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(`Usage: node tools/bench/mirror.ts [options]

  --sweep <dir>          Sweep directory (default: newest under target/bench-desktop)
  --home <dir>           Target DSH_HOME (default: $DSH_HOME or ~/.dsh)
  --title-prefix <text>  Prefix workspace titles (default: keep the run's title)
  --force                Overwrite an existing mirrored session/cache
  --dry-run              Print the merge plan without writing
  --json                Print the merge plan as JSON
`);
    return 0;
  }

  const sweep = path.resolve(values.sweep ?? latestSweep());
  const home = path.resolve(values.home ?? process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh"));
  const dryRun = values["dry-run"] === true;
  const force = values.force === true;
  const results = readResults(sweep);
  const runHome = path.join(sweep, "home");
  const storePath = path.join(home, "storages/workspace.json");
  if (!fs.existsSync(storePath)) throw new Error(`target workspace store not found: ${storePath}`);
  const store = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
    unit: { name: string; version: number };
    global: { initialized: boolean; workspaceIds: string[]; archivedSessionIds: string[]; pinnedSessionIds: string[] };
    tables: { workspaces: Record<string, { path: string; title: string; sessionIds: string[]; createdAt: string; updatedAt: string }> };
  };

  const mirrored: MirroredTask[] = [];
  const plans: { result: TaskResultFile; sessionId: string; slug: string; sourceSession: string; targetSession: string; sourceCache: string | null; targetCache: string | null }[] = [];
  for (const result of results) {
    if (!result.taskId || !result.workspace || !result.session?.path || !result.session.slug) continue;
    if (!fs.existsSync(result.session.path)) continue;
    const sourceSession = path.dirname(result.session.path);
    const sessionId = path.basename(sourceSession);
    const slug = result.session.slug;
    const targetSession = path.join(home, "sessions", slug, sessionId);
    const sourceCache = path.join(runHome, "storages/session_projcache/sessions", `${sessionId}.json`);
    const targetCache = path.join(home, "storages/session_projcache/sessions", `${sessionId}.json`);
    plans.push({
      result,
      sessionId,
      slug,
      sourceSession,
      targetSession,
      sourceCache: fs.existsSync(sourceCache) ? sourceCache : null,
      targetCache: fs.existsSync(sourceCache) ? targetCache : null,
    });
  }

  for (const plan of plans) {
    const workspacePath = plan.result.workspace!;
    const normalized = normalizePath(workspacePath);
    let workspaceId = Object.entries(store.tables.workspaces)
      .find(([, workspace]) => normalizePath(workspace.path) === normalized)?.[0];
    const titlePrefix = values["title-prefix"];
    const title = titlePrefix === undefined
      ? (plan.result.workspaceTitle ?? `bench-${plan.result.taskId}`)
      : `${titlePrefix}${plan.result.taskId}`;
    const newWorkspace = workspaceId === undefined;
    if (workspaceId === undefined) {
      workspaceId = randomUUID();
      store.global.workspaceIds.push(workspaceId);
      store.tables.workspaces[workspaceId] = {
        path: workspacePath,
        title,
        sessionIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    const workspace = store.tables.workspaces[workspaceId];
    if (!workspace.sessionIds.includes(plan.sessionId)) workspace.sessionIds.push(plan.sessionId);
    const archivedAt = store.global.archivedSessionIds.indexOf(plan.sessionId);
    if (archivedAt !== -1) store.global.archivedSessionIds.splice(archivedAt, 1);
    workspace.updatedAt = new Date().toISOString();

    const existingSession = fs.existsSync(plan.targetSession);
    const sessionCopied = !existingSession || force;
    const cacheCopied = plan.sourceCache !== null && (!fs.existsSync(plan.targetCache!) || force);
    if (!dryRun) {
      if (sessionCopied) fs.cpSync(plan.sourceSession, plan.targetSession, { recursive: true, force: true });
      if (cacheCopied && plan.sourceCache !== null && plan.targetCache !== null) {
        fs.mkdirSync(path.dirname(plan.targetCache), { recursive: true });
        fs.copyFileSync(plan.sourceCache, plan.targetCache);
      }
    }
    mirrored.push({
      taskId: plan.result.taskId!,
      sessionId: plan.sessionId,
      slug: plan.slug,
      workspace: workspacePath,
      workspaceId,
      title: workspace.title,
      newWorkspace,
      sessionCopied,
      cacheCopied,
    });
  }

  if (!dryRun && mirrored.length > 0) {
    const backup = `${storePath}.bak-bench-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(storePath, backup);
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  }

  if (values.json) {
    console.log(JSON.stringify({ sweep, home, dryRun, mirrored }, null, 2));
  } else {
    console.log(`sweep: ${sweep}`);
    console.log(`home:  ${home}${dryRun ? "  [dry-run]" : ""}`);
    for (const item of mirrored) {
      console.log(`  ${item.taskId}: workspace=${item.newWorkspace ? "new" : "existing"} session=${item.sessionCopied ? "copied" : "exists"} cache=${item.cacheCopied ? "copied" : "exists/skip"}`);
    }
    console.log(`${mirrored.length} session(s) mirrored; restart the desktop app to see them.`);
    console.log("If the desktop was running while this ran, close it and rerun so its workspace store does not overwrite the merge.");
  }
  return mirrored.length > 0 ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`bench mirror: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
