#!/usr/bin/env node
/**
 * The corpus CLI: list tasks, materialize one into a workspace, verify a
 * finished workspace. No model, no host: this is the case machinery only.
 */
import path from "node:path";
import { parseArgs } from "node:util";

import { generate } from "./fixtures/index.ts";
import { fingerprintFiles } from "./hash.ts";
import { loadTasks, selectTasks } from "./tasks.ts";
import { verifyWorkspace } from "./verify.ts";
import { createTempWorkspace, materializeFixture } from "./workspace.ts";

const USAGE = `dsh-benchmark cases

Usage:
  bench list [--json]
  bench prepare <task-id> [--out <dir>] [--force] [--json]
  bench verify <task-id> --workspace <dir> [--json]

prepare creates a fresh temporary workspace unless --out is given.
verify exits 0 when every check passes, 1 when any check fails.
`;

function usageError(message: string): number {
  console.error(`bench: ${message}\n`);
  console.error(USAGE);
  return 2;
}

async function main(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      out: { type: "string" },
      workspace: { type: "string" },
      force: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (values.help || command === undefined || command === "help") {
    console.log(USAGE.trimEnd());
    return 0;
  }

  if (command === "list") {
    const tasks = loadTasks();
    if (values.json) {
      console.log(JSON.stringify(tasks, null, 2));
      return 0;
    }
    for (const task of tasks) {
      console.log(
        `${task.id}\t${task.fixture.generator}\t${task.verify.length} check(s)\t${task.timeoutMs} ms\t${task.title}`,
      );
    }
    return 0;
  }

  if (command === "prepare") {
    const taskId = positionals[1];
    if (taskId === undefined) return usageError("prepare needs a task id");
    const task = selectTasks(loadTasks(), [taskId])[0];
    const fixture = generate(task.fixture.generator, task.fixture.params);
    const workspace = values.out === undefined ? createTempWorkspace(task.id) : path.resolve(values.out);
    const files = materializeFixture(workspace, fixture, { force: values.force });
    if (values.json) {
      console.log(
        JSON.stringify(
          {
            task: task.id,
            title: task.title,
            prompt: task.prompt,
            workspace,
            fixture: { generator: task.fixture.generator, params: task.fixture.params },
            files,
            sha256: fingerprintFiles(fixture.files),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    console.log(`${task.id} — ${task.title}`);
    console.log(`workspace: ${workspace}`);
    console.log(`files: ${files.length}`);
    console.log("");
    console.log(task.prompt);
    return 0;
  }

  if (command === "verify") {
    const taskId = positionals[1];
    if (taskId === undefined) return usageError("verify needs a task id");
    if (values.workspace === undefined) return usageError("verify needs --workspace <dir>");
    const task = selectTasks(loadTasks(), [taskId])[0];
    const workspace = path.resolve(values.workspace);
    const fixture = generate(task.fixture.generator, task.fixture.params);
    const verdict = await verifyWorkspace(workspace, task.verify, fixture.exports);
    if (values.json) {
      console.log(JSON.stringify({ task: task.id, workspace, ...verdict }, null, 2));
    } else {
      for (const check of verdict.checks) {
        const label = check.passed ? "ok  " : "FAIL";
        console.log(`${label} ${check.type}${check.path === undefined ? "" : ` ${check.path}`}: ${check.detail}`);
      }
      console.log(verdict.passed ? "passed" : "failed");
    }
    return verdict.passed ? 0 : 1;
  }

  return usageError(`unknown command "${command}"`);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`bench: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
