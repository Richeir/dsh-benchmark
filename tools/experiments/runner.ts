import fs from "node:fs";
import path from "node:path";

import { runDesktopAttempt } from "./agent-desktop.ts";
import { runTerminalAttempt } from "./agent-terminal.ts";
import { capturePatch, ensureMirror, prepareGitWorkspace } from "./git.ts";
import { gradeSwebenchAttempt, predictionModelName, writePredictions } from "./grading.ts";
import { writeReports } from "./report.ts";
import type { ArmId, AttemptRecord, BenchmarkInstance, DatasetKind, ExperimentManifest, GradeRecord, SwebenchInstance, TerminalBenchTask } from "./types.ts";
import { ARMS } from "./types.ts";

export interface SwebenchRunOptions {
  readonly datasetName: string;
  readonly split?: string;
  readonly pythonCommand?: string;
  readonly pythonPrefixArgs?: readonly string[];
  readonly maxWorkers?: number;
  readonly testTimeoutSec?: number;
}

export interface TerminalRunOptions {
  readonly dockerBinary?: string;
  readonly containerAgentCmd?: string;
  readonly containerRuntimeDir?: string;
  readonly containerHomeDir?: string;
  readonly containerAgentCmds?: Partial<Record<ArmId, string>>;
  readonly containerRuntimeDirs?: Partial<Record<ArmId, string>>;
  readonly containerHomeDirs?: Partial<Record<ArmId, string>>;
  readonly containerEnv?: Readonly<Record<string, string>>;
  readonly keepContainers?: boolean;
}

export interface ExperimentRunOptions {
  readonly dataset: DatasetKind;
  readonly dataPath: string;
  readonly instances: readonly BenchmarkInstance[];
  readonly arms: readonly ArmId[];
  readonly attempts: number;
  readonly outDir: string;
  readonly runId?: string;
  readonly timeoutSec?: number | null;
  readonly dryRun?: boolean;
  readonly resume?: boolean;
  readonly noGrade?: boolean;
  readonly sourceHome: string;
  readonly exe?: string;
  readonly port?: number;
  readonly minimize?: boolean;
  readonly repoCacheDir?: string;
  readonly repoBaseUrl?: string;
  readonly swebench?: SwebenchRunOptions;
  readonly terminal?: TerminalRunOptions;
  readonly log?: (message: string) => void;
  /** Test seams; the CLI always uses the real implementations. */
  readonly desktopRunner?: typeof runDesktopAttempt;
  readonly swebenchGrader?: typeof gradeSwebenchAttempt;
  readonly terminalRunner?: typeof runTerminalAttempt;
}

function safeFile(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "item";
}

function nowRunId(): string {
  return `exp-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

function readAttempt(file: string): AttemptRecord | null {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as AttemptRecord;
  } catch {
    return null;
  }
}

/**
 * Run an arm x instance x attempt experiment. CLI-only: no benchmark GUI,
 * database, or RPC state is touched.
 */
export async function runExperiment(options: ExperimentRunOptions): Promise<{ manifest: ExperimentManifest; attempts: AttemptRecord[]; outDir: string; report?: string }> {
  const log = options.log ?? ((message: string) => console.log(message));
  const desktopRunner = options.desktopRunner ?? runDesktopAttempt;
  const swebenchGrader = options.swebenchGrader ?? gradeSwebenchAttempt;
  const terminalRunner = options.terminalRunner ?? runTerminalAttempt;
  const outDir = path.resolve(options.outDir);
  const runId = options.runId ?? nowRunId();
  const manifestPath = path.join(outDir, "manifest.json");
  if (fs.existsSync(manifestPath) && options.resume !== true) {
    throw new Error(`experiment directory already has a manifest: ${outDir} (pass --resume to continue, or choose a new --out)`);
  }
  if (!Number.isInteger(options.attempts) || options.attempts < 1) throw new Error("--attempts must be a positive integer");
  if (options.arms.length === 0) throw new Error("at least one arm is required");

  const manifest: ExperimentManifest = {
    schemaVersion: 1,
    runId,
    createdAt: new Date().toISOString(),
    dataset: options.dataset,
    dataPath: path.resolve(options.dataPath),
    arms: options.arms,
    attempts: options.attempts,
    instanceIds: options.instances.map((instance) => instance.id),
    timeoutSec: options.timeoutSec ?? null,
    settings: {
      repoCacheDir: options.repoCacheDir === undefined ? null : path.resolve(options.repoCacheDir),
      repoBaseUrl: options.repoBaseUrl ?? "https://github.com",
      swebench: options.swebench === undefined ? null : {
        datasetName: options.swebench.datasetName,
        split: options.swebench.split ?? "test",
        maxWorkers: options.swebench.maxWorkers ?? 4,
        testTimeoutSec: options.swebench.testTimeoutSec ?? 1800,
      },
      terminal: options.terminal === undefined ? null : {
        containerAgentCmd: options.terminal.containerAgentCmd ?? "dsh headless --json --approval-policy never",
        containerAgentCmds: options.terminal.containerAgentCmds ?? null,
        containerRuntimeDir: options.terminal.containerRuntimeDir === undefined ? null : path.resolve(options.terminal.containerRuntimeDir),
        containerRuntimeDirs: options.terminal.containerRuntimeDirs ?? null,
        containerHomeDir: options.terminal.containerHomeDir === undefined ? null : path.resolve(options.terminal.containerHomeDir),
        containerHomeDirs: options.terminal.containerHomeDirs ?? null,
        containerEnvKeys: Object.keys(options.terminal.containerEnv ?? {}).sort(),
      },
      noGrade: options.noGrade === true,
    },
  };
  if (!fs.existsSync(manifestPath)) writeJson(manifestPath, manifest);
  const attempts: AttemptRecord[] = [];

  if (options.dryRun === true) {
    for (const armId of options.arms) {
      for (const instance of options.instances) {
        log(`[dry-run] arm=${armId} instance=${instance.id} attempts=${options.attempts}`);
      }
    }
    return { manifest, attempts, outDir };
  }

  const repoCacheDir = path.resolve(options.repoCacheDir ?? path.join(path.dirname(outDir), "_cache", "repos"));
  const swebenchOption = options.swebench;
  if (options.dataset === "swebench" && swebenchOption === undefined && options.noGrade !== true) {
    throw new Error("SWE-bench grading needs swebench options (dataset name and Python command)");
  }
  const mirrors = new Map<string, string>();

  for (const armId of options.arms) {
    const arm = ARMS[armId];
    for (const instance of options.instances) {
      const safeId = safeFile(instance.id);
      for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
        const runDir = path.join(outDir, "runs", armId, safeId, `attempt-${attempt}`);
        const resultPath = path.join(runDir, "attempt.json");
        if (options.resume === true) {
          const previous = readAttempt(resultPath);
          if (previous !== null) {
            attempts.push(previous);
            log(`[resume] ${armId} ${instance.id} attempt ${attempt}: already recorded`);
            continue;
          }
        }
        fs.mkdirSync(runDir, { recursive: true });
        const startedAt = new Date().toISOString();
        const startedMs = Date.now();
        log(`[run] ${armId} ${instance.id} attempt ${attempt}/${options.attempts}`);

        if (options.dataset === "swebench" && instance.kind === "swebench") {
          const sweep = instance as SwebenchInstance;
          const promptPath = path.join(runDir, "prompt.txt");
          fs.writeFileSync(promptPath, sweep.problemStatement);
          let mirror = mirrors.get(sweep.repo);
          if (mirror === undefined) {
            mirror = ensureMirror(sweep.repo, repoCacheDir, options.repoBaseUrl ?? "https://github.com");
            mirrors.set(sweep.repo, mirror);
          }
          const workspace = path.join(runDir, "workspace");
          prepareGitWorkspace(mirror, sweep.baseCommit, workspace);
          const agent = await desktopRunner({
            arm,
            instanceId: sweep.id,
            attempt,
            workspacePath: workspace,
            prompt: sweep.problemStatement,
            timeoutMs: (options.timeoutSec ?? 1800) * 1000,
            attemptDir: runDir,
            sourceHome: options.sourceHome,
            exe: options.exe,
            port: options.port,
            minimize: options.minimize,
          });
          let grade: GradeRecord = { resolved: false, status: "not_graded", detail: "grading skipped" };
          let patchPath: string | undefined;
          let patchBytes: number | undefined;
          let predictionsPath: string | undefined;
          try {
            const patch = capturePatch(workspace, sweep.baseCommit);
            patchPath = path.join(runDir, "patch.diff");
            fs.writeFileSync(patchPath, patch);
            patchBytes = Buffer.byteLength(patch, "utf8");
            const modelName = predictionModelName(armId, attempt);
            predictionsPath = path.join(outDir, "predictions", armId, `attempt-${attempt}`, `${safeId}.jsonl`);
            writePredictions(predictionsPath, [{ instance_id: sweep.id, model_name_or_path: modelName, model_patch: patch }]);
            if (options.noGrade === true || swebenchOption === undefined) {
              grade = { resolved: false, status: "not_graded", detail: "grading skipped" };
            } else if (agent.error !== undefined || !agent.completed) {
              grade = {
                resolved: false,
                status: "error",
                detail: agent.error ?? (agent.timedOut ? "agent timed out" : "agent did not complete"),
              };
            } else if (patch.trim() === "") {
              grade = { resolved: false, status: "empty_patch", detail: "model produced an empty patch" };
            } else {
              grade = swebenchGrader({
                instanceId: sweep.id,
                armId,
                attempt,
                predictionsPath,
                modelName,
                datasetName: swebenchOption.datasetName,
                split: swebenchOption.split,
                graderDir: path.join(outDir, "graders", "swebench", armId, safeId, `attempt-${attempt}`),
                pythonCommand: swebenchOption.pythonCommand,
                pythonPrefixArgs: swebenchOption.pythonPrefixArgs,
                maxWorkers: swebenchOption.maxWorkers,
                testTimeoutSec: swebenchOption.testTimeoutSec,
              });
            }
          } catch (error) {
            grade = { resolved: false, status: "error", detail: error instanceof Error ? error.message : String(error) };
          }
          const record: AttemptRecord = {
            armId, instanceId: sweep.id, attempt, dataset: "swebench", prompt: sweep.problemStatement,
            startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - startedMs,
            workspace, agent, ...(patchPath === undefined ? {} : { patchPath }),
            ...(patchBytes === undefined ? {} : { patchBytes }),
            ...(predictionsPath === undefined ? {} : { predictionsPath }),
            grade,
          };
          writeJson(resultPath, record);
          attempts.push(record);
          log(`  -> ${record.grade.status}: ${record.grade.detail.slice(0, 120)}`);
        } else {
          const task = instance as TerminalBenchTask;
          fs.writeFileSync(path.join(runDir, "prompt.txt"), task.instruction);
          const timeoutMs = options.timeoutSec === undefined || options.timeoutSec === null ? task.maxAgentTimeoutSec * 1000 : options.timeoutSec * 1000;
          const outcome = terminalRunner({
            arm,
            task,
            attempt,
            attemptDir: runDir,
            timeoutMs,
            testTimeoutMs: task.maxTestTimeoutSec * 1000,
            dockerBinary: options.terminal?.dockerBinary,
            containerAgentCmd: options.terminal?.containerAgentCmd,
            containerAgentCmds: options.terminal?.containerAgentCmds,
            containerRuntimeDir: options.terminal?.containerRuntimeDir,
            containerRuntimeDirs: options.terminal?.containerRuntimeDirs,
            containerHomeDir: options.terminal?.containerHomeDir,
            containerHomeDirs: options.terminal?.containerHomeDirs,
            containerEnv: options.terminal?.containerEnv,
            keepContainers: options.terminal?.keepContainers,
            skipGrade: options.noGrade === true,
          });
          const record: AttemptRecord = {
            armId, instanceId: task.id, attempt, dataset: "terminal-bench", prompt: task.instruction,
            startedAt, finishedAt: new Date().toISOString(), elapsedMs: Date.now() - startedMs,
            agent: outcome.agent, grade: outcome.grade,
          };
          writeJson(resultPath, record);
          attempts.push(record);
          log(`  -> ${record.grade.status}: ${record.grade.detail.slice(0, 120)}`);
        }
      }
    }
  }

  const report = writeReports(manifest, attempts, outDir);
  log(report.markdown);
  log(`artifacts: ${outDir}`);
  return { manifest, attempts, outDir, report: report.markdown };
}
