import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { parseTerminalTests } from "./grading.ts";
import type { AgentRunRecord, ArmId, ArmSpec, GradeRecord, TerminalBenchTask } from "./types.ts";

export interface TerminalDockerOptions {
  readonly arm: ArmSpec;
  readonly task: TerminalBenchTask;
  readonly attempt: number;
  readonly attemptDir: string;
  readonly timeoutMs: number;
  readonly testTimeoutMs: number;
  readonly dockerBinary?: string;
  readonly dockerPrefixArgs?: readonly string[];
  readonly containerAgentCmd?: string;
  readonly containerRuntimeDir?: string;
  readonly containerHomeDir?: string;
  readonly containerAgentCmds?: Partial<Record<ArmId, string>>;
  readonly containerRuntimeDirs?: Partial<Record<ArmId, string>>;
  readonly containerHomeDirs?: Partial<Record<ArmId, string>>;
  readonly containerEnv?: Readonly<Record<string, string>>;
  readonly keepContainers?: boolean;
  readonly skipGrade?: boolean;
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "task";
}

function commandOutcome(command: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {}) {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    input: options.input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    timeout: options.timeoutMs,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut: (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT",
    error: result.error,
  };
}

/**
 * Run one Terminal-Bench attempt in the task's own Docker environment.
 *
 * The task container is started with its official docker-compose/Dockerfile.
 * DSH itself must be runnable inside that container: either the image already
 * contains the configured dsh command, or a Linux runtime directory is copied
 * in with --container-runtime-dir (and an optional --container-home-dir for
 * the DSH profile/credentials). Tests are injected only after the agent ends.
 */
export function runTerminalAttempt(options: TerminalDockerOptions): { agent: AgentRunRecord; grade: GradeRecord } {
  const docker = options.dockerBinary ?? "docker";
  const dockerPrefix = [...(options.dockerPrefixArgs ?? [])];
  const task = options.task;
  const arm = options.arm;
  const startedAt = Date.now();
  const runDir = options.attemptDir;
  fs.mkdirSync(runDir, { recursive: true });
  const dockerLog = path.join(runDir, "docker.log");
  fs.writeFileSync(dockerLog, "");
  const log = (text: string): void => {
    fs.appendFileSync(dockerLog, text.endsWith("\n") ? text : `${text}\n`);
  };
  const project = `dshbench-${slug(task.id)}-${arm.id.replace(/[^a-z0-9]/g, "")}-${options.attempt}-${process.pid}`.slice(0, 63);
  const image = `${project}__client`;
  const prefix = `tb__${slug(task.id)}`;
  const composeFile = path.join(task.dir, "docker-compose.yaml");
  const hasCompose = fs.existsSync(composeFile);
  const containerEnv: NodeJS.ProcessEnv = {
    ...process.env,
    TASK_DOCKER_CLIENT_CONTAINER_NAME: project,
    TASK_DOCKER_CLIENT_IMAGE_NAME: image,
    TASK_DOCKER_NAME_PREFIX: prefix,
    TASK_DOCKER_CLIENT_BUILD_CONTEXT: task.dir,
    TASK_DOCKER_TEST_DIR: "/tests",
    TASK_LOGS_PATH: path.join(runDir, "logs"),
    TASK_AGENT_LOGS_PATH: path.join(runDir, "agent-logs"),
    CONTAINER_LOGS_PATH: "/logs",
    CONTAINER_AGENT_LOGS_PATH: "/agent-logs",
  };
  let containerId: string | null = null;
  let started = false;
  type MutableAgent = { -readonly [K in keyof AgentRunRecord]: AgentRunRecord[K] };
  const agent: MutableAgent = {
    driver: "docker-headless",
    completed: false,
    timedOut: false,
    cancelled: false,
    elapsedMs: 0,
    metrics: null,
    transcriptPath: null,
  };
  let grade: GradeRecord = { resolved: false, status: "error", detail: "not graded" };
  const runDocker = (args: readonly string[], extra: { input?: string; timeoutMs?: number } = {}) => {
    log(`$ ${docker} ${args.join(" ")}\n`);
    const result = commandOutcome(docker, [...dockerPrefix, ...args], { env: containerEnv, ...extra });
    if (result.stdout) log(result.stdout);
    if (result.stderr) log(`[stderr] ${result.stderr}`);
    return result;
  };

  try {
    if (hasCompose) {
      const compose = ["compose", "-p", project, "-f", composeFile];
      const up = runDocker([...compose, "up", "-d", "--build"]);
      if (up.status !== 0) {
        grade = { resolved: false, status: "error", detail: `docker compose up failed: ${(up.stderr || up.stdout || up.error?.message || "").trim().slice(0, 800)}` };
        return { agent, grade };
      }
      started = true;
      const byName = runDocker(["inspect", "--format", "{{.Id}}", project]);
      if (byName.status === 0 && byName.stdout.trim() !== "") {
        containerId = byName.stdout.trim().split(/\r?\n/).at(-1) ?? null;
      } else {
        const ps = runDocker([...compose, "ps", "-q"]);
        containerId = ps.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
      }
    } else {
      const build = runDocker(["build", "-t", image, task.dir]);
      if (build.status !== 0) {
        grade = { resolved: false, status: "error", detail: `docker build failed: ${(build.stderr || build.stdout || "").trim().slice(0, 800)}` };
        return { agent, grade };
      }
      const run = runDocker(["run", "-d", "--name", project, image, "sleep", "infinity"]);
      if (run.status !== 0) {
        grade = { resolved: false, status: "error", detail: `docker run failed: ${(run.stderr || run.stdout || "").trim().slice(0, 800)}` };
        return { agent, grade };
      }
      started = true;
      containerId = run.stdout.trim().split(/\r?\n/).at(-1) ?? project;
    }
    if (containerId === null || containerId === "") {
      grade = { resolved: false, status: "error", detail: "docker did not report a task container id" };
      return { agent, grade };
    }

    const runtimeDir = options.containerRuntimeDirs?.[arm.id] ?? options.containerRuntimeDir;
    const homeDir = options.containerHomeDirs?.[arm.id] ?? options.containerHomeDir;
    if (runtimeDir !== undefined) {
      const copy = runDocker(["cp", `${path.resolve(runtimeDir)}/.`, `${containerId}:/opt/dsh-runtime`]);
      if (copy.status !== 0) {
        grade = { resolved: false, status: "error", detail: "failed to copy DSH runtime into task container" };
        return { agent, grade };
      }
    }
    if (homeDir !== undefined) {
      runDocker(["exec", "-u", "0", containerId, "mkdir", "-p", "/root/.dsh"]);
      const copy = runDocker(["cp", `${path.resolve(homeDir)}/.`, `${containerId}:/root/.dsh`]);
      if (copy.status !== 0) {
        grade = { resolved: false, status: "error", detail: "failed to copy DSH home into task container" };
        return { agent, grade };
      }
    }

    const inspect = runDocker(["inspect", "--format", "{{.Config.WorkingDir}}", containerId]);
    const workdir = inspect.status === 0 && inspect.stdout.trim() !== "" ? inspect.stdout.trim() : "/";
    const agentCmd = options.containerAgentCmds?.[arm.id] ?? options.containerAgentCmd ?? "dsh headless --json --approval-policy never";
    const runtimePath = "/opt/dsh-runtime/bin:/opt/dsh-runtime/node/bin:/opt/dsh-runtime/node_modules/.bin";
    const execArgs = [
      "exec", "-i", "-u", "0", "-w", workdir,
      "-e", "HOME=/root",
      "-e", "DSH_HOME=/root/.dsh",
      "-e", `DSH_BENCH_ARM=${arm.id}`,
      "-e", `DSH_BENCH_PRESET=${arm.selectedDefault}`,
      "-e", `PATH=${runtimePath}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
    ];
    for (const [key, value] of Object.entries(options.containerEnv ?? {})) {
      execArgs.push("-e", `${key}=${value}`);
    }
    execArgs.push(containerId, "bash", "-c", agentCmd);
    log(`$ ${docker} ${execArgs.join(" ")}\n<agent prompt via stdin>\n`);
    const agentStarted = Date.now();
    const run = commandOutcome(docker, [...dockerPrefix, ...execArgs], { env: containerEnv, input: task.instruction, timeoutMs: options.timeoutMs });
    agent.elapsedMs = Date.now() - agentStarted;
    const stdoutPath = path.join(runDir, "agent.stdout.log");
    const stderrPath = path.join(runDir, "agent.stderr.log");
    fs.writeFileSync(stdoutPath, run.stdout);
    fs.writeFileSync(stderrPath, run.stderr);
    agent.completed = run.status === 0 && !run.timedOut;
    agent.timedOut = run.timedOut;
    if (run.error && !run.timedOut) agent.error = run.error.message;
    else if (!agent.completed && !run.timedOut) agent.error = `agent command exited ${String(run.status)}: ${(run.stderr || run.stdout).trim().slice(0, 800)}`;
    if (run.timedOut) {
      grade = { resolved: false, status: "unresolved", detail: `agent timed out after ${options.timeoutMs} ms` };
      return { agent, grade };
    }
    if (!agent.completed) {
      grade = { resolved: false, status: "error", detail: agent.error ?? "agent command failed before grading" };
      return { agent, grade };
    }

    if (options.skipGrade === true) {
      grade = { resolved: false, status: "not_graded", detail: "grading skipped" };
      return { agent, grade };
    }

    // Tests and run-tests.sh are injected only now, after the agent is gone.
    const runTests = path.join(task.dir, "run-tests.sh");
    if (!fs.existsSync(runTests)) {
      grade = { resolved: false, status: "error", detail: "task has no run-tests.sh to grade with" };
      return { agent, grade };
    }
    runDocker(["exec", "-u", "0", containerId, "mkdir", "-p", "/tests"]);
    runDocker(["cp", runTests, `${containerId}:/tests/run-tests.sh`]);
    const testsDir = path.join(task.dir, "tests");
    if (fs.existsSync(testsDir)) runDocker(["cp", `${testsDir}/.`, `${containerId}:/tests/`]);
    log("running tests...\n");
    const testRun = runDocker(["exec", "-u", "0", "-w", workdir, containerId, "bash", "/tests/run-tests.sh"], { timeoutMs: options.testTimeoutMs });
    const output = `${testRun.stdout}\n${testRun.stderr}`;
    fs.writeFileSync(path.join(runDir, "tests.log"), output);
    if (testRun.timedOut) {
      grade = { resolved: false, status: "unresolved", detail: `tests timed out after ${options.testTimeoutMs} ms`, testExitCode: null };
      return { agent, grade };
    }
    const parsed = parseTerminalTests(task.parserName, output, testRun.status);
    grade = {
      resolved: parsed.resolved,
      status: parsed.resolved ? "resolved" : "unresolved",
      detail: parsed.detail,
      testExitCode: parsed.exitCode,
      tests: parsed.tests,
    };
    return { agent, grade };
  } catch (error) {
    agent.error = error instanceof Error ? error.message : String(error);
    grade = { resolved: false, status: "error", detail: `terminal attempt failed: ${agent.error}` };
    return { agent, grade };
  } finally {
    agent.elapsedMs = agent.elapsedMs || Date.now() - startedAt;
    if (started && options.keepContainers !== true) {
      if (hasCompose) {
        const down = commandOutcome(docker, [...dockerPrefix, "compose", "-p", project, "-f", composeFile, "down", "--remove-orphans"], { env: containerEnv });
        if (down.status !== 0 && containerId !== null) commandOutcome(docker, [...dockerPrefix, "rm", "-f", containerId], { env: containerEnv });
      } else if (containerId !== null) {
        commandOutcome(docker, [...dockerPrefix, "rm", "-f", containerId], { env: containerEnv });
      }
    }
  }
}
