import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runTerminalAttempt } from "../agent-terminal.ts";
import type { TerminalBenchTask } from "../types.ts";
import { ARMS } from "../types.ts";

test("Terminal-Bench Docker driver starts the task, runs the agent, injects tests, and tears down", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-tb-run-"));
  try {
    const taskDir = path.join(root, "task");
    fs.mkdirSync(path.join(taskDir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(taskDir, "task.yaml"), "instruction: do it\n");
    fs.writeFileSync(path.join(taskDir, "docker-compose.yaml"), "services: {}\n");
    fs.writeFileSync(path.join(taskDir, "run-tests.sh"), "pytest /tests\n");
    fs.writeFileSync(path.join(taskDir, "tests", "test_outputs.py"), "def test_ok(): pass\n");
    const fake = path.join(root, "fake-docker.cjs");
    const logFile = path.join(root, "docker-calls.log");
    const promptFile = path.join(root, "prompt.txt");
    fs.writeFileSync(fake, [
      "const fs = require('fs');",
      "const args = process.argv.slice(2);",
      "fs.appendFileSync(process.env.FAKE_DOCKER_LOG, args.join(' ') + '\\n');",
      "if (args.includes('/tests/run-tests.sh')) { console.log('1 passed in 0.01s'); process.exit(0); }",
      "if (args.some((a) => a.startsWith('dsh '))) { fs.writeFileSync(process.env.FAKE_PROMPT_FILE, fs.readFileSync(0, 'utf8')); console.log('{\"type\":\"final\"}'); process.exit(0); }",
      "if (args[0] === 'inspect' && args.includes('{{.Id}}')) { console.log('fake-container'); process.exit(0); }",
      "if (args[0] === 'inspect') { console.log('/app'); process.exit(0); }",
      "if (args[0] === 'compose' && args.includes('ps')) { console.log('fake-container'); process.exit(0); }",
      "process.exit(0);",
    ].join("\n"));
    const task: TerminalBenchTask = {
      kind: "terminal-bench", id: "hello-task", dir: taskDir, instruction: "Do the terminal thing.",
      difficulty: "easy", parserName: "pytest", maxAgentTimeoutSec: 30, maxTestTimeoutSec: 10, runTestsInSameShell: false,
    };
    const attemptDir = path.join(root, "attempt");
    const previousLog = process.env.FAKE_DOCKER_LOG;
    const previousPrompt = process.env.FAKE_PROMPT_FILE;
    process.env.FAKE_DOCKER_LOG = logFile;
    process.env.FAKE_PROMPT_FILE = promptFile;
    try {
      const outcome = runTerminalAttempt({
        arm: ARMS["ops-ptc"], task, attempt: 1, attemptDir, timeoutMs: 10_000, testTimeoutMs: 5_000,
        dockerBinary: process.execPath, dockerPrefixArgs: [fake], containerAgentCmd: "dsh headless --json",
      });
      assert.equal(outcome.agent.completed, true);
      assert.equal(outcome.agent.timedOut, false);
      assert.equal(outcome.grade.resolved, true);
      assert.equal(outcome.grade.status, "resolved");
      assert.equal(fs.readFileSync(promptFile, "utf8"), "Do the terminal thing.");
      const calls = fs.readFileSync(logFile, "utf8");
      assert.match(calls, /compose .* up -d --build/);
      assert.match(calls, /exec .*bash -c dsh headless --json/);
      assert.match(calls, /cp .*run-tests\.sh.*:\/tests\/run-tests\.sh/);
      assert.match(calls, /exec .*bash \/tests\/run-tests\.sh/);
      assert.match(calls, /compose .* down --remove-orphans/);
      assert.ok(fs.existsSync(path.join(attemptDir, "agent.stdout.log")));
      assert.ok(fs.existsSync(path.join(attemptDir, "tests.log")));
    } finally {
      if (previousLog === undefined) delete process.env.FAKE_DOCKER_LOG; else process.env.FAKE_DOCKER_LOG = previousLog;
      if (previousPrompt === undefined) delete process.env.FAKE_PROMPT_FILE; else process.env.FAKE_PROMPT_FILE = previousPrompt;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
