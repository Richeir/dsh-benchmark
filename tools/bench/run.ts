#!/usr/bin/env node
/**
 * Run the benchmark corpus through the installed DeepSeek Harness desktop app.
 *
 * Flow: materialize one workspace per task, seed a throwaway DSH_HOME with the
 * desktop's model credentials/profile, launch the app, click "new session" in
 * each workspace, send the task prompt, wait for the persisted `turn/end`, then
 * judge the workspace with `bench/src/verify.ts`. A task whose `repeat` is
 * above 1 runs that many independent attempts; the task-level verdict is
 * strict (every attempt must pass) while `passRate` exposes the pass@N
 * fraction.
 *
 *   node tools/bench/run.ts --tasks csv-sum --timeout 300
 *   npm run bench:desktop -- --preset "OPS (PTC)"
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { setTimeout as delay } from "node:timers/promises";

import { fingerprintFiles } from "../../bench/src/hash.ts";
import { generate } from "../../bench/src/fixtures/index.ts";
import { isRecord } from "../../bench/src/guards.ts";
import { loadTasks, selectTasks } from "../../bench/src/tasks.ts";
import type { Fixture, Task, VerifyResult } from "../../bench/src/types.ts";
import { verifyWorkspace } from "../../bench/src/verify.ts";
import { materializeFixture } from "../../bench/src/workspace.ts";
import type { CdpVersion } from "../spikes/types.ts";
import { launchDesktop, stopDesktop, openWorkspaceSession, readSeat, sendPrompt, selectPreset } from "./desktop.ts";
import { autoApprove, clickStop, readUiEvidence } from "./desktop.ts";
import type { DesktopUi } from "./desktop.ts";
import { createIsolatedHome, removeProfileModules, removeRunScratch, removeSecrets } from "./home.ts";
import type { WorkspaceSeed } from "./home.ts";
import { emptyMetrics, readMetrics, waitForSession, waitForTurnEnd, writeTranscript } from "./session.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  AttemptResult,
  PermissionPromptRecord,
  SweepSummary,
  TaskRunResult,
  UiEvidence,
} from "./types.ts";

import { createEventWriter, mergeTranscripts, writeControlFile } from "./protocol.ts";
import { loadSwebench } from "../experiments/datasets.ts";
import { capturePatch, ensureMirror, prepareGitWorkspace } from "../experiments/git.ts";
import { gradeSwebenchAttempt, predictionModelName, writePredictions } from "../experiments/grading.ts";
import type { SwebenchInstance } from "../experiments/types.ts";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface PreparedTask {
  readonly task: Task;
  readonly fixture: Fixture<Record<string, unknown>>;
  readonly fixtureSha256: string;
  readonly workspace: WorkspaceSeed;
  readonly swebenchInstance?: SwebenchInstance;
  readonly swebenchMirrorDir?: string;
}

export function emptyUi(): UiEvidence {
  return {
    seatBefore: null,
    seatAfter: null,
    modelLabel: null,
    answerTail: "",
    bodyTail: "",
    permissionPrompts: [],
  };
}

function hashShort(file: string): string | null {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

function readDshPid(metaPath: string): number | null {
  try {
    const meta: unknown = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (isRecord(meta) && typeof meta.pid === "number") return meta.pid;
  } catch {
    // The control file is diagnostic; a missing pid is not fatal here.
  }
  return null;
}

function readAppIdentity(home: string, version: CdpVersion): SweepSummary["app"] {
  let manifest: {
    version?: string;
    dshBuildCommit?: string;
    dshDesktopUpdateChannel?: string;
  } = {};
  const asar = spawnSync(
    process.execPath,
    [path.join(repoRoot, "tools/spikes/asar.ts"), "cat", "package.json"],
    { cwd: repoRoot, encoding: "utf8", timeout: 60_000 },
  );
  if (asar.status === 0 && asar.stdout) {
    try {
      manifest = JSON.parse(asar.stdout) as typeof manifest;
    } catch {
      // The app identity is evidence, not a reason to fail a benchmark.
    }
  }
  return {
    appVersion: manifest.version ?? null,
    dshBuildCommit: manifest.dshBuildCommit ?? null,
    updateChannel: manifest.dshDesktopUpdateChannel ?? null,
    electronBrowser: version.Browser ?? null,
    userAgent: version["User-Agent"] ?? null,
    profilePatchSha256: hashShort(path.join(home, "profiles/desktop/cordis.patch.yml")),
    profileCordisSha256: hashShort(path.join(home, "profiles/desktop/cordis.yml")),
  };
}

/** The task-level verdict of a finished set of attempts. */
export function aggregateTask(
  prepared: PreparedTask,
  attempts: readonly AttemptResult[],
  taskResultDir: string,
): TaskRunResult {
  const repeat = prepared.task.repeat;
  const passedCount = attempts.filter((attempt) => attempt.ok).length;
  const last = attempts[attempts.length - 1];
  // The first failure explains the verdict; a single attempt is its own failure.
  const failed = attempts.find((attempt) => !attempt.ok);
  return {
    taskId: prepared.task.id,
    title: prepared.task.title,
    prompt: prepared.task.prompt,
    workspace: prepared.workspace.path,
    workspaceTitle: prepared.workspace.title,
    fixtureSha256: prepared.fixtureSha256,
    transcriptPath: attempts.length === 0 ? "" : path.join(taskResultDir, "transcript.json"),
    repeat,
    attempts,
    passedCount,
    passRate: passedCount / repeat,
    startedAt: last?.startedAt ?? new Date().toISOString(),
    finishedAt: last?.finishedAt ?? new Date().toISOString(),
    elapsedMs: attempts.reduce((sum, attempt) => sum + attempt.elapsedMs, 0),
    completed: last?.completed ?? false,
    timedOut: last?.timedOut ?? false,
    cancelled: last?.cancelled ?? false,
    workspaceCwdMatches: last?.workspaceCwdMatches ?? false,
    session: last?.session ?? emptyMetrics(),
    ui: last?.ui ?? emptyUi(),
    verify: (failed ?? last)?.verify ?? { passed: false, checks: [] },
    // Strict: every planned attempt must run and pass.
    ok: attempts.length === repeat && passedCount === repeat,
    ...(failed?.error === undefined ? {} : { error: failed.error }),
  };
}

/** An attempt that threw before producing a result of its own. */
function errorAttempt(
  attempt: number,
  startedAt: string,
  elapsedMs: number,
  error: string,
): AttemptResult {
  return {
    attempt,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs,
    completed: false,
    timedOut: false,
    cancelled: false,
    workspaceCwdMatches: false,
    session: emptyMetrics(),
    ui: emptyUi(),
    verify: { passed: false, checks: [] },
    ok: false,
    transcriptPath: "",
    error,
  };
}

function printAttempt(result: AttemptResult, taskId: string): void {
  const verdict = result.cancelled ? "CANCEL" : result.ok ? "PASS" : "FAIL";
  const seconds = (result.elapsedMs / 1_000).toFixed(1);
  const tokens = result.session.totalTokens;
  const reason = result.cancelled
    ? "cancelled"
    : result.timedOut
      ? "timeout"
      : result.session.turnReason ?? (result.error ? "error" : "unknown");
  console.log(
    `${verdict.padEnd(6)} attempt ${String(result.attempt).padEnd(2)} ${taskId.padEnd(20)} ${seconds.padStart(7)}s ${String(tokens).padStart(8)} tok  ${reason}`,
  );
}

function printTask(result: TaskRunResult): void {
  const verdict = result.cancelled ? "CANCEL" : result.ok ? "PASS" : "FAIL";
  const seconds = (result.elapsedMs / 1_000).toFixed(1);
  const tokens = result.session.totalTokens;
  const reason = result.cancelled
    ? "cancelled"
    : result.timedOut
      ? "timeout"
      : result.session.turnReason ?? (result.error ? "error" : "unknown");
  const repeats = result.repeat > 1 ? `  ${result.passedCount}/${result.repeat} passed` : "";
  console.log(
    `${verdict.padEnd(6)} ${result.taskId.padEnd(20)} ${seconds.padStart(7)}s ${String(tokens).padStart(8)} tok${repeats}  ${reason}`,
  );
}

/** Merge the per-attempt transcripts into the task-level preview file. */
export function writeAggregateTranscript(result: TaskRunResult, taskResultDir: string): void {
  const entries: unknown[] = [];
  for (const attempt of result.attempts) {
    if (attempt.transcriptPath === "" || !fs.existsSync(attempt.transcriptPath)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(attempt.transcriptPath, "utf8")) as { entries?: readonly unknown[] };
      entries.push(...(doc.entries ?? []));
    } catch {
      // A torn transcript is a diagnostic, not a failure.
    }
  }
  fs.mkdirSync(taskResultDir, { recursive: true });
  fs.writeFileSync(
    path.join(taskResultDir, "transcript.json"),
    JSON.stringify(
      { taskId: result.taskId, sessionPath: result.session.path ?? "", entries },
      null,
      2,
    ),
  );
}

async function main(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      tasks: { type: "string" },
      name: { type: "string" },
      "run-id": { type: "string" },
      root: { type: "string" },
      events: { type: "string" },
      transcript: { type: "string" },
      port: { type: "string" },
      preset: { type: "string" },
      plugins: { type: "string" },
      "no-plugins": { type: "boolean", default: false },
      timeout: { type: "string" },
      concurrency: { type: "string" },
      retries: { type: "string" },
      "source-home": { type: "string" },
      exe: { type: "string" },
      focus: { type: "boolean", default: false },
      minimize: { type: "boolean", default: true },
      "no-minimize": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "no-stop": { type: "boolean", default: false },
      rerun: { type: "boolean", default: false },
      "keep-credentials": { type: "boolean", default: false },
      suite: { type: "string" },
      data: { type: "string" },
      "swebench-dataset": { type: "string" },
      "swebench-split": { type: "string" },
      "swebench-python": { type: "string" },
      "swebench-test-timeout": { type: "string" },
      "repo-cache": { type: "string" },
      "repo-base-url": { type: "string" },
      "no-grade": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || positionals.length > 0) {
    console.log(`Usage: node tools/bench/run.ts [options]

  --tasks <ids>          Comma-separated task ids (default: the whole corpus)
  --name <sweep>         Artifact directory name (default: timestamped)
  --run-id <id>          Alias for --name; the App passes this
  --root <dir>           Artifact root (default: target/bench-desktop)
  --events <file>        NDJSON event file (default: <sweep>/events.ndjson)
  --transcript <file>    Merged per-task transcripts written here when set
  --port <n>             CDP port (default: 9240)
  --preset <label>       Select an agent preset before each task (e.g. "OPS (PTC)")
  --plugins <ids>        Comma-separated plugins to keep enabled (strips all other non-core plugins)
  --no-plugins           Disable all non-core plugins in the isolated profile
  --timeout <sec>        Per-task deadline override
  --concurrency <n>      Parallel desktop workers (1-3, default: 1)
  --retries <n>          Automatic retries per failed or timed-out attempt (0-3, default: 1)
  --source-home <dir>    DSH_HOME carrying the desktop model credentials (default: $DSH_HOME or ~/.dsh)
  --exe <path>           Desktop executable override
  --focus                Bring the launched window to the foreground (off by default)
  --no-minimize          Keep the launched window restored instead of minimizing it
  --no-stop              Leave the desktop running (and the profile node_modules link) for inspection
  --rerun                Rerun selected tasks in-place inside an existing sweep directory
  --keep-credentials     Keep the copied .credentials.yaml in the run home
  --json                 Print the sweep summary as JSON

A task's "repeat" field (1-100) runs that many independent attempts; the
task verdict is strict, and the summary reports the pass@N fraction.
`);
    return values.help ? 0 : 2;
  }

  const suite = (values.suite ?? "builtin").trim();
  if (suite !== "builtin" && suite !== "swebench") {
    throw new Error(`unsupported --suite: ${suite} (expected "builtin" or "swebench")`);
  }
  const taskIds = values.tasks === undefined
    ? []
    : values.tasks.split(",").map((id) => id.trim()).filter(Boolean);
  const builtinTasks = suite === "builtin" ? selectTasks(loadTasks(), taskIds) : [];
  const swebenchInstances = (() => {
    if (suite !== "swebench") return [] as SwebenchInstance[];
    if (values.data === undefined || values.data.trim() === "") {
      throw new Error("--suite swebench requires --data <jsonl-or-json>");
    }
    const all = loadSwebench(values.data);
    if (taskIds.length === 0) return all;
    const byId = new Map(all.map((item) => [item.id, item]));
    const selected: SwebenchInstance[] = [];
    for (const id of taskIds) {
      const found = byId.get(id);
      if (!found) throw new Error(`SWE-bench instance not found in ${values.data}: ${id}`);
      selected.push(found);
    }
    return selected;
  })();
  const defaultVenvPython = path.join(repoRoot, "target", "swebench-venv", "Scripts", "python.exe");
  const swebenchPython =
    values["swebench-python"]?.trim() ||
    (fs.existsSync(defaultVenvPython) ? defaultVenvPython : undefined) ||
    process.env.DSH_SWE_PYTHON ||
    "python";
  const swebenchDataset = values["swebench-dataset"]?.trim() || "SWE-bench/SWE-bench_Lite";
  const swebenchSplit = values["swebench-split"]?.trim() || "test";
  const swebenchTestTimeoutSec = values["swebench-test-timeout"] === undefined
    ? 600
    : Number(values["swebench-test-timeout"]);
  if (!Number.isFinite(swebenchTestTimeoutSec) || swebenchTestTimeoutSec <= 0) {
    throw new Error(`invalid --swebench-test-timeout: ${values["swebench-test-timeout"]}`);
  }
  const repoCacheDir = path.resolve(
    values["repo-cache"] ?? path.join(repoRoot, "target", "experiments", "_cache", "repos"),
  );
  const repoBaseUrl = values["repo-base-url"]?.trim() || "https://github.com";
  const noGrade = values["no-grade"] === true;
  const name = (values["run-id"] ?? values.name ?? `bench-desktop-${new Date().toISOString().replace(/[:.]/g, "-")}`)
    .replace(/[^A-Za-z0-9._-]/g, "-");
  const rootDir = path.resolve(values.root ?? path.join(repoRoot, "target", "bench-desktop"));
  const sweepDir = path.join(rootDir, name);
  if (fs.existsSync(sweepDir) && !values.rerun) {
    const entries = fs.readdirSync(sweepDir);
    const hasUnexpected = entries.some((entry) => entry !== "runner.log");
    if (hasUnexpected) {
      throw new Error(`artifact directory already exists: ${sweepDir}`);
    }
  }
  const eventsPath = path.resolve(values.events ?? path.join(sweepDir, "events.ndjson"));
  const sourceHome = path.resolve(values["source-home"] ?? process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh"));
  const port = values.port === undefined ? 9240 : Number(values.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error(`invalid --port: ${values.port}`);
  const timeoutOverride = values.timeout === undefined ? null : Number(values.timeout) * 1_000;
  if (timeoutOverride !== null && (!Number.isFinite(timeoutOverride) || timeoutOverride <= 0)) {
    throw new Error(`invalid --timeout: ${values.timeout}`);
  }
  const concurrency = values.concurrency === undefined ? 1 : Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) {
    throw new Error(`invalid --concurrency: ${values.concurrency} (expected integer 1-3)`);
  }
  const retries = values.retries === undefined ? 1 : Number(values.retries);
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) {
    throw new Error(`invalid --retries: ${values.retries} (expected integer 0-3)`);
  }
  const enabledPlugins: readonly string[] | undefined = values["no-plugins"]
    ? []
    : values.plugins !== undefined
      ? values.plugins.split(",").map((id) => id.trim()).filter(Boolean)
      : undefined;

  fs.mkdirSync(sweepDir, { recursive: true });
  fs.mkdirSync(path.dirname(eventsPath), { recursive: true });
  if (!values.rerun) {
    fs.writeFileSync(eventsPath, "");
  } else if (!fs.existsSync(eventsPath)) {
    fs.writeFileSync(eventsPath, "");
  }
  const cancelTasksDir = path.join(sweepDir, "cancel-tasks");
  fs.rmSync(cancelTasksDir, { recursive: true, force: true });

  if (values.rerun) {
    // Clean only runner scratch and the targeted tasks so sibling task artifacts remain intact.
    for (const stale of ["home", "userdata", "summary.json"]) {
      fs.rmSync(path.join(sweepDir, stale), { recursive: true, force: true });
    }
    fs.rmSync(path.join(sweepDir, "spike", "desktop"), { recursive: true, force: true });
    const targetTaskIds = suite === "swebench"
      ? swebenchInstances.map((instance) => instance.id)
      : builtinTasks.map((task) => task.id);
    for (const taskId of targetTaskIds) {
      fs.rmSync(path.join(sweepDir, "workspaces", taskId), { recursive: true, force: true });
      fs.rmSync(path.join(sweepDir, "tasks", taskId), { recursive: true, force: true });
    }
  }

  let cancelled = false;
  let cancelReason: string | null = null;
  const emit = createEventWriter(eventsPath, name);
  const abort = new AbortController();
  const requestCancel = (signalName: string): void => {
    if (abort.signal.aborted) return;
    cancelled = true;
    cancelReason = signalName;
    emit("cancel_requested", { signal: signalName });
    abort.abort();
  };
  process.once("SIGINT", () => requestCancel("SIGINT"));
  process.once("SIGTERM", () => requestCancel("SIGTERM"));

  const prepared: PreparedTask[] = suite === "swebench"
    ? swebenchInstances.map((instance) => {
        const workspaceDir = path.join(sweepDir, "workspaces", instance.id);
        emit("prepare_workspace", { taskId: instance.id, repo: instance.repo });
        const mirrorDir = ensureMirror(instance.repo, repoCacheDir, repoBaseUrl);
        prepareGitWorkspace(mirrorDir, instance.baseCommit, workspaceDir);
        return {
          task: {
            id: instance.id,
            title: `${instance.repo} · ${instance.id}`,
            prompt: instance.problemStatement,
            fixture: {
              generator: "swebench",
              params: { repo: instance.repo, baseCommit: instance.baseCommit },
            },
            verify: [],
            repeat: 1,
            timeoutMs: timeoutOverride ?? 1_800_000,
          },
          fixture: { files: [], exports: {} },
          fixtureSha256: instance.baseCommit,
          workspace: {
            id: randomUUID(),
            path: path.resolve(workspaceDir),
            title: `bench-${instance.id}`,
          },
          swebenchInstance: instance,
          swebenchMirrorDir: mirrorDir,
        };
      })
    : builtinTasks.map((task) => {
        const fixture = generate(task.fixture.generator, task.fixture.params);
        const workspaceDir = path.join(sweepDir, "workspaces", task.id);
        materializeFixture(workspaceDir, fixture);
        return {
          task,
          fixture,
          fixtureSha256: fingerprintFiles(fixture.files),
          workspace: {
            id: randomUUID(),
            path: path.resolve(workspaceDir),
            title: `bench-${task.id}`,
          },
        };
      });

  const resetPreparedWorkspace = (entry: PreparedTask): void => {
    if (entry.swebenchInstance && entry.swebenchMirrorDir) {
      prepareGitWorkspace(entry.swebenchMirrorDir, entry.swebenchInstance.baseCommit, entry.workspace.path);
    } else {
      fs.rmSync(entry.workspace.path, { recursive: true, force: true });
      materializeFixture(entry.workspace.path, entry.fixture);
    }
  };

  const workerCount = Math.max(1, Math.min(concurrency, prepared.length));

  interface WorkerState {
    readonly index: number;
    readonly runName: string;
    readonly port: number;
    readonly homeDir: string;
    readonly userData: string;
    readonly spikeMeta: string;
    readonly isolated: ReturnType<typeof createIsolatedHome>;
    ui: DesktopUi | null;
    launched: boolean;
    stopped: boolean;
  }

  const workers: WorkerState[] = [];
  for (let idx = 0; idx < workerCount; idx += 1) {
    const runName = idx === 0 ? "desktop" : `desktop-w${idx}`;
    const homeDir = idx === 0 ? path.join(sweepDir, "home") : path.join(sweepDir, `home-w${idx}`);
    const userData = idx === 0 ? path.join(sweepDir, "userdata") : path.join(sweepDir, `userdata-w${idx}`);
    const isolated = createIsolatedHome({
      sweepDir,
      sourceHome,
      workspaces: prepared.map((entry) => entry.workspace),
      homeDir,
      enabledPlugins,
    });
    workers.push({
      index: idx,
      runName,
      port: port + idx,
      homeDir,
      userData,
      spikeMeta: path.join(sweepDir, "spike", runName, "meta.json"),
      isolated,
      ui: null,
      launched: false,
      stopped: true,
    });
  }

  const primary = workers[0];
  const startedAt = new Date().toISOString();
  const controlPath = path.join(sweepDir, "control.json");
  const writeControl = (extra: Record<string, unknown> = {}): void => {
    writeControlFile(controlPath, {
      runId: name,
      runHome: primary.isolated.home,
      userData: primary.userData,
      cdpPort: primary.port,
      eventsPath,
      spikeMeta: primary.spikeMeta,
      concurrency: workerCount,
      ...extra,
    });
  };
  writeControl();
  emit("run_start", {
    taskIds: prepared.map((entry) => entry.task.id),
    concurrency: workerCount,
    ...(enabledPlugins === undefined ? {} : { enabledPlugins }),
  });

  const results: TaskRunResult[] = [];
  let summaryError: string | undefined;

  try {
    // Launch isolated desktop workers sequentially so startup/CDP never race.
    for (const worker of workers) {
      if (abort.signal.aborted) break;
      const launchedUi = await launchDesktop({
        repoRoot,
        sweepDir,
        runName: worker.runName,
        port: worker.port,
        home: worker.isolated.home,
        userData: worker.userData,
        exe: values.exe,
        focus: values.focus,
        minimize: values["no-minimize"] ? false : values.minimize,
      });
      worker.ui = launchedUi;
      worker.launched = true;
      worker.stopped = false;
      if (worker.index === 0) {
        writeControl({ dshPid: readDshPid(worker.spikeMeta) });
      }
      await launchedUi.wait(
        `(() => [...document.querySelectorAll("button,[role=button]")].some((element) => /在[“"]bench-|new session in/i.test(element.getAttribute("aria-label") || "")))()`,
        90_000,
        `workspace sidebar (worker ${worker.index + 1})`,
      );
    }

    /** One attempt of one task on a dedicated worker desktop. */
    async function runAttempt(worker: WorkerState, entry: PreparedTask, attempt: number): Promise<AttemptResult> {
      const desktop = worker.ui;
      if (!desktop) throw new Error(`worker ${worker.index + 1} desktop unavailable`);
      const taskStartedAt = Date.now();
      const startedAtIso = new Date(taskStartedAt).toISOString();
      emit("attempt_start", { taskId: entry.task.id, attempt, worker: worker.index + 1 });
      if (attempt > 1) {
        // A repeat attempt starts from a fresh fixture or base commit state.
        resetPreparedWorkspace(entry);
      }
      const attemptDir = path.join(sweepDir, "tasks", entry.task.id, "attempts", String(attempt));
      fs.mkdirSync(attemptDir, { recursive: true });

      // Per-task abort controller so stopping one task doesn't cancel sibling workers.
      const taskAbort = new AbortController();
      const stopFile = path.join(cancelTasksDir, `${entry.task.id}.stop`);
      const onRunAbort = (): void => {
        if (!taskAbort.signal.aborted) taskAbort.abort();
      };
      if (abort.signal.aborted) {
        taskAbort.abort();
      } else {
        abort.signal.addEventListener("abort", onRunAbort, { once: true });
      }
      const checkTaskStop = (): boolean => {
        if (taskAbort.signal.aborted) return true;
        if (fs.existsSync(stopFile)) {
          fs.rmSync(stopFile, { force: true });
          emit("task_cancel_requested", { taskId: entry.task.id, attempt });
          taskAbort.abort();
          return true;
        }
        return false;
      };

      try {
        checkTaskStop();
        if (taskAbort.signal.aborted) throw new Error("cancelled");
        await openWorkspaceSession(desktop, entry.workspace.title);
        checkTaskStop();
        if (taskAbort.signal.aborted) throw new Error("cancelled");
        const seatBefore = await readSeat(desktop);
        if (values.preset) await selectPreset(desktop, values.preset);
        const sessionFile = await waitForSession(worker.isolated.home, entry.workspace.path, taskStartedAt - 5_000, 30_000);
        emit("session_created", {
          taskId: entry.task.id,
          attempt,
          sessionId: path.basename(path.dirname(sessionFile.path)),
          cwd: path.basename(path.dirname(path.dirname(sessionFile.path))),
        });
        checkTaskStop();
        if (taskAbort.signal.aborted) throw new Error("cancelled");
        const permissionPrompts: PermissionPromptRecord[] = [];
        await sendPrompt(desktop, entry.task.prompt);
        emit("prompt_sent", { taskId: entry.task.id, attempt });
        const timeoutMs = timeoutOverride ?? entry.task.timeoutMs;
        const completion = await waitForTurnEnd(
          sessionFile.path,
          timeoutMs,
          async () => {
            if (checkTaskStop()) return;
            const prompt = await autoApprove(desktop);
            if (prompt) permissionPrompts.push(prompt);
          },
          taskAbort.signal,
        );
        if (completion.aborted) {
          await clickStop(desktop);
          await delay(2_000);
        } else if (completion.timedOut) {
          await clickStop(desktop);
          await delay(2_000);
        } else {
          await delay(300);
        }
        const metrics = readMetrics(sessionFile);
        const transcriptPath = path.join(attemptDir, "transcript.json");
        writeTranscript(sessionFile.path, entry.task.id, transcriptPath);
        const workspaceCwdMatches = metrics.cwd !== null && (process.platform === "win32"
          ? path.resolve(metrics.cwd).toLowerCase() === path.resolve(entry.workspace.path).toLowerCase()
          : path.resolve(metrics.cwd) === path.resolve(entry.workspace.path));
        const cwdError = workspaceCwdMatches
          ? undefined
          : `session cwd ${String(metrics.cwd)} does not match ${entry.workspace.path}`;
        const uiEvidence = await readUiEvidence(desktop, seatBefore, permissionPrompts);
        let verify: VerifyResult;
        if (entry.swebenchInstance) {
          const patch = capturePatch(entry.workspace.path, entry.swebenchInstance.baseCommit);
          const patchPath = path.join(attemptDir, "patch.diff");
          fs.writeFileSync(patchPath, patch, "utf8");
          const modelName = predictionModelName(values.preset ?? "default", attempt);
          const predictionsPath = path.join(attemptDir, "predictions.jsonl");
          writePredictions(predictionsPath, [
            {
              instance_id: entry.swebenchInstance.id,
              model_name_or_path: modelName,
              model_patch: patch,
            },
          ]);
          const hasPatch = patch.trim().length > 0;
          if (noGrade) {
            verify = {
              passed: hasPatch,
              checks: [
                {
                  type: "swebench",
                  path: "patch.diff",
                  passed: hasPatch,
                  detail: hasPatch ? "patch captured (grading skipped)" : "empty_patch (grading skipped)",
                },
              ],
            };
          } else if (!hasPatch) {
            verify = {
              passed: false,
              checks: [
                {
                  type: "swebench",
                  path: "patch.diff",
                  passed: false,
                  detail: "empty_patch: no diff produced",
                },
              ],
            };
          } else {
            const grade = gradeSwebenchAttempt({
              instanceId: entry.swebenchInstance.id,
              armId: (values.preset ?? "default").replace(/[^A-Za-z0-9._-]+/g, "-"),
              attempt,
              predictionsPath,
              modelName,
              datasetName: swebenchDataset,
              split: swebenchSplit,
              graderDir: path.join(attemptDir, "grader"),
              pythonCommand: swebenchPython,
              maxWorkers: 1,
              testTimeoutSec: swebenchTestTimeoutSec,
            });
            verify = {
              passed: grade.resolved,
              checks: [
                {
                  type: "swebench",
                  path: grade.reportPath ?? "patch.diff",
                  passed: grade.resolved,
                  detail: `${grade.status}: ${grade.detail}`,
                },
              ],
            };
          }
        } else {
          verify = await verifyWorkspace(entry.workspace.path, entry.task.verify, entry.fixture.exports);
        }
        const finishedAt = Date.now();
        const cancelledTask = completion.aborted;
        const ok = completion.completed && verify.passed && workspaceCwdMatches && !cancelledTask &&
          (metrics.turnReason === null || metrics.turnReason === "completed");
        const timeoutError = completion.timedOut
          ? `timeout after ${Math.round(timeoutMs / 1_000)}s`
          : undefined;
        const taskError = cancelledTask
          ? abort.signal.aborted
            ? `cancelled${cancelReason === null ? "" : ` by ${cancelReason}`}`
            : "cancelled by user"
          : timeoutError && cwdError
            ? `${timeoutError}; ${cwdError}`
            : (timeoutError ?? cwdError);
        const result: AttemptResult = {
          attempt,
          startedAt: startedAtIso,
          finishedAt: new Date(finishedAt).toISOString(),
          elapsedMs: finishedAt - taskStartedAt,
          completed: completion.completed,
          timedOut: completion.timedOut,
          cancelled: cancelledTask,
          workspaceCwdMatches,
          session: metrics,
          ui: uiEvidence,
          verify,
          ok,
          transcriptPath,
          ...(taskError === undefined ? {} : { error: taskError }),
        };
        fs.writeFileSync(path.join(attemptDir, "result.json"), JSON.stringify(result, null, 2));
        emit("turn_end", {
          taskId: entry.task.id,
          attempt,
          completed: completion.completed,
          timedOut: completion.timedOut,
          aborted: completion.aborted,
          reason: metrics.turnReason,
        });
        emit("verify", { taskId: entry.task.id, attempt, passed: verify.passed });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const isCancelled = message === "cancelled" || taskAbort.signal.aborted;
        const result = errorAttempt(attempt, startedAtIso, Date.now() - taskStartedAt, message);
        const finalResult = isCancelled ? { ...result, cancelled: true, ok: false } : result;
        fs.writeFileSync(path.join(attemptDir, "result.json"), JSON.stringify(finalResult, null, 2));
        emit("attempt_error", { taskId: entry.task.id, attempt, error: finalResult.error });
        return finalResult;
      } finally {
        abort.signal.removeEventListener("abort", onRunAbort);
      }
    }

    const resultsByIndex: Array<TaskRunResult | undefined> = new Array(prepared.length);
    let nextTaskIndex = 0;

    async function runWorkerLoop(worker: WorkerState): Promise<void> {
      while (!abort.signal.aborted) {
        const index = nextTaskIndex;
        if (index >= prepared.length) break;
        nextTaskIndex += 1;
        const entry = prepared[index];
        emit("task_start", {
          taskId: entry.task.id,
          workspace: entry.workspace.path,
          repeat: entry.task.repeat,
          worker: worker.index + 1,
        });
        const attempts: AttemptResult[] = [];
        const taskResultDir = path.join(sweepDir, "tasks", entry.task.id);
        for (let attempt = 1; attempt <= entry.task.repeat; attempt += 1) {
          if (abort.signal.aborted) break;
          let result: AttemptResult | null = null;
          for (let retry = 0; retry <= retries; retry += 1) {
            if (abort.signal.aborted) break;
            if (retry > 0) {
              emit("attempt_retry", {
                taskId: entry.task.id,
                attempt,
                retry,
                maxRetries: retries,
                timedOut: result?.timedOut ?? false,
                error: result?.error ?? (result?.timedOut ? "timeout" : "failed"),
              });
              resetPreparedWorkspace(entry);
            }
            result = await runAttempt(worker, entry, attempt);
            if (result.ok || result.cancelled || abort.signal.aborted) break;
          }
          if (result === null) break;
          attempts.push(result);
          emit("attempt_end", {
            taskId: entry.task.id,
            attempt,
            ok: result.ok,
            cancelled: result.cancelled,
            tokens: result.session.totalTokens,
          });
          printAttempt(result, entry.task.id);
          if (result.cancelled) break;
        }
        const aggregated = aggregateTask(entry, attempts, taskResultDir);
        writeAggregateTranscript(aggregated, taskResultDir);
        fs.writeFileSync(path.join(taskResultDir, "result.json"), JSON.stringify(aggregated, null, 2));
        resultsByIndex[index] = aggregated;
        emit("task_end", {
          taskId: entry.task.id,
          ok: aggregated.ok,
          cancelled: aggregated.cancelled,
          passed: aggregated.passedCount,
          attempts: attempts.length,
          tokens: aggregated.session.totalTokens,
        });
        printTask(aggregated);
      }
    }

    await Promise.all(workers.filter((w) => w.ui !== null).map((worker) => runWorkerLoop(worker)));
    for (const item of resultsByIndex) {
      if (item !== undefined) results.push(item);
    }
  } catch (error) {
    summaryError = error instanceof Error ? error.message : String(error);
    emit("error", { message: summaryError });
  } finally {
    for (const worker of workers) {
      worker.ui?.close();
      if (!values["no-stop"] && (worker.launched || fs.existsSync(worker.spikeMeta))) {
        const stopped = stopDesktop({ repoRoot, sweepDir, runName: worker.runName });
        worker.stopped = stopped.clean;
        if (!stopped.clean) console.error(`desktop stop (${worker.runName}) was not clean:\n${stopped.output}`);
      }
      if (!values["keep-credentials"]) removeSecrets(worker.isolated.home);
      if (!values["no-stop"] && worker.stopped) {
        removeProfileModules(worker.isolated.home);
        removeRunScratch(worker.isolated.home);
        fs.rmSync(worker.userData, { recursive: true, force: true });
      }
    }
  }

  if (values.transcript !== undefined) {
    mergeTranscripts(name, results, path.resolve(values.transcript));
  }

  const failed = results.filter((result) => !result.ok).length;
  const summary: SweepSummary = {
    name,
    startedAt,
    finishedAt: new Date().toISOString(),
    sourceHome,
    runHome: primary.isolated.home,
    artifacts: sweepDir,
    app: primary.ui === null
      ? {
          appVersion: null,
          dshBuildCommit: null,
          updateChannel: null,
          electronBrowser: null,
          userAgent: null,
          profilePatchSha256: hashShort(primary.isolated.profilePatchPath),
          profileCordisSha256: hashShort(primary.isolated.profileCordisPath),
        }
      : readAppIdentity(primary.isolated.home, primary.ui.version),
    tasks: results,
    passed: results.length - failed,
    failed,
    cancelled,
    ok: results.length > 0 && failed === 0 && summaryError === undefined && !cancelled,
    ...(summaryError === undefined ? {} : { error: summaryError }),
  };
  fs.writeFileSync(path.join(sweepDir, "summary.json"), JSON.stringify(summary, null, 2));
  emit("run_end", {
    ok: summary.ok,
    passed: summary.passed,
    failed: summary.failed,
    cancelled,
    error: summaryError ?? null,
  });

  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const model = results.find((result) => result.session.model !== null)?.session.model ?? null;
    const preset = results.find((result) => result.session.agentPreset !== null)?.session.agentPreset ?? null;
    console.log("");
    console.log(`model: ${model ?? "(unknown)"}${preset === null ? "" : `  preset: ${preset}`}`);
    console.log(`${summary.passed}/${summary.tasks.length} passed${cancelled ? " (cancelled)" : ""}`);
    console.log(`artifacts: ${sweepDir}`);
    if (summaryError !== undefined) console.error(`sweep error: ${summaryError}`);
  }

  return summary.ok ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(`bench desktop: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}