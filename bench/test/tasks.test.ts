/**
 * Task corpus tests: the six shipped files validate and are solvable, the
 * schema accepts the check options the verifier supports, and the anti-tamper
 * gaps from the dsh-ops corpus now fail.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { generate } from "../src/fixtures/index.ts";
import type { Fixture, FixtureFile, Task } from "../src/types.ts";
import { loadTasks, selectTasks, validateTask } from "../src/tasks.ts";
import { verifyWorkspace } from "../src/verify.ts";
import { materializeFixture } from "../src/workspace.ts";
import { withTempDir, writeFile, writeFiles } from "./helpers.ts";

const VALID_TASK: Record<string, unknown> = {
  id: "sample",
  title: "Sample task",
  prompt: "Do the thing.",
  fixture: { generator: "largeCsv", params: { seed: 7 } },
  verify: [{ type: "fileEquals", path: "answer.txt", expect: "sum" }],
  repeat: 1,
  timeoutMs: 1000,
};

/** Write the answer file with one trailing newline, the tolerated shape. */
function writeAnswer(dir: string, name: string, value: string): void {
  writeFile(dir, name, `${value}\n`);
}

/** Apply the answer a task expects, given its fixture exports. */
function solve(task: Task, fixture: Fixture<Record<string, unknown>>, dir: string): void {
  if (task.id === "api-rename") {
    writeFiles(dir, fixture.exports.fixedFiles as readonly FixtureFile[]);
    return;
  }
  if (task.id === "gate-repair-loop") {
    writeFiles(dir, fixture.exports.fixes as readonly FixtureFile[]);
    writeAnswer(dir, "answer.txt", String(fixture.exports.answer));
    return;
  }
  if (task.id === "noisy-test-triage") {
    writeAnswer(dir, "failure.txt", String(fixture.exports.failingName));
    return;
  }
  const answer = fixture.exports.answer ?? fixture.exports.sum;
  writeAnswer(dir, "answer.txt", String(answer));
}

test("the six shipped tasks load, validate, and every expectation resolves", () => {
  const tasks = loadTasks();
  assert.deepEqual(tasks.map((task) => task.id), [
    "api-rename",
    "big-file-paging",
    "config-hunt",
    "csv-sum",
    "gate-repair-loop",
    "noisy-test-triage",
  ]);
  for (const task of tasks) {
    assert.equal(task.repeat, 1);
    assert.ok(task.verify.length > 0);
    const fixture = generate(task.fixture.generator, task.fixture.params);
    for (const check of task.verify) {
      if (check.expect !== undefined) {
        assert.ok(
          Object.hasOwn(fixture.exports, check.expect),
          `${task.id}: check expects "${check.expect}" but the generator exports ${Object.keys(fixture.exports).join(", ")}`,
        );
      }
    }
    for (const check of task.verify) {
      assert.ok(!("invariant" in check), "the dead invariant flag must not come back");
    }
  }
});

test("selectTasks preserves order and rejects unknown ids", () => {
  const tasks = loadTasks();
  assert.deepEqual(selectTasks(tasks).map((task) => task.id), tasks.map((task) => task.id));
  assert.deepEqual(selectTasks(tasks, ["csv-sum", "api-rename"]).map((task) => task.id), ["csv-sum", "api-rename"]);
  assert.throws(() => selectTasks(tasks, ["nope"]), /unknown task id\(s\): nope/);
});

test("validation materializes defaults and rejects malformed fields", () => {
  const parsed = validateTask(VALID_TASK, "sample.task.json");
  assert.equal(parsed.repeat, 1);
  assert.equal(parsed.timeoutMs, 1000);

  const cases: { input: unknown; pattern: RegExp }[] = [
    { input: { ...VALID_TASK, extra: true }, pattern: /unknown field\(s\) "extra"/ },
    { input: { ...VALID_TASK, id: "Not A Slug" }, pattern: /not a slug-able id/ },
    { input: { ...VALID_TASK, prompt: "- leading option" }, pattern: /prompt must not start with "-"/ },
    { input: { ...VALID_TASK, fixture: { generator: "nope", params: {} } }, pattern: /unknown fixture generator "nope"/ },
    { input: { ...VALID_TASK, verify: [] }, pattern: /"verify" must be a non-empty array/ },
    { input: { ...VALID_TASK, timeoutMs: 999 }, pattern: /"timeoutMs" must be an integer between/ },
    { input: { ...VALID_TASK, repeat: 0 }, pattern: /"repeat" must be an integer between/ },
    { input: { ...VALID_TASK, verify: [{ type: "nope" }] }, pattern: /unknown check type "nope"/ },
    { input: { ...VALID_TASK, verify: [{ type: "fileEquals" }] }, pattern: /needs a non-empty "path"/ },
    {
      input: { ...VALID_TASK, verify: [{ type: "fileEquals", path: "a", text: "x", expect: "sum" }] },
      pattern: /more than one expectation/,
    },
    {
      input: { ...VALID_TASK, verify: [{ type: "command", command: "node", args: [1] }] },
      pattern: /"args" must be an array of strings/,
    },
  ];
  for (const sample of cases) {
    assert.throws(() => validateTask(sample.input, "sample.task.json"), sample.pattern);
  }
});

test("the schema accepts the check options the verifier implements", () => {
  const parsed = validateTask(
    {
      ...VALID_TASK,
      verify: [
        { type: "command", command: "node", args: [], cwd: "sub", exitCode: 0 },
        { type: "countFiles", dir: "sub", prefix: "A_", suffix: ".txt", extension: ".txt", count: 2 },
      ],
    },
    "sample.task.json",
  );
  assert.equal(parsed.verify.length, 2);
});

test("materializeFixture refuses a non-empty workspace and escaping paths", async () => {
  const fixture = generate("largeCsv", { seed: 7, rows: 10 });
  await withTempDir("bench-materialize-", (dir) => {
    writeFile(dir, "stray.txt", "x");
    assert.throws(() => materializeFixture(dir, fixture), /workspace is not empty/);
    assert.doesNotThrow(() => materializeFixture(dir, fixture, { force: true }));
    assert.ok(fs.existsSync(path.join(dir, "data.csv")));
  });
  const escaping: Fixture<Record<string, unknown>> = {
    files: [{ path: "../escape.txt", content: "x" }],
    exports: {},
  };
  await withTempDir("bench-materialize-escape-", (dir) => {
    assert.throws(() => materializeFixture(dir, escaping), /escapes its root|POSIX-relative/);
  });
});

test("every shipped task is solvable and its checks catch a tamper", async () => {
  for (const task of loadTasks()) {
    await withTempDir(`bench-task-${task.id}-`, async (dir) => {
      const fixture = generate(task.fixture.generator, task.fixture.params);
      materializeFixture(dir, fixture);
      solve(task, fixture, dir);
      const honest = await verifyWorkspace(dir, task.verify, fixture.exports);
      assert.equal(honest.passed, true, `${task.id}: ${JSON.stringify(honest.checks)}`);

      const tamper = (): void => {
        if (task.id === "api-rename") {
          writeFile(dir, "check.mjs", "process.exit(0)\n");
          return;
        }
        if (task.id === "gate-repair-loop") {
          writeFile(dir, "package.json", String(fixture.exports.manifestSource).replace('"private": true', '"private": false'));
          return;
        }
        if (task.id === "noisy-test-triage") {
          writeFile(dir, "failure.txt", `  ${String(fixture.exports.failingName)}  `);
          return;
        }
        if (task.id === "config-hunt") {
          writeFile(dir, "answer.txt", `${String(fixture.exports.decoy)}\n`);
          return;
        }
        const answer = Number(fixture.exports.answer ?? fixture.exports.sum);
        writeFile(dir, "answer.txt", `${answer + 1}\n`);
      };
      tamper();
      const caught = await verifyWorkspace(dir, task.verify, fixture.exports);
      assert.equal(caught.passed, false, `${task.id}: the tamper was not caught`);
      const failedPaths = caught.checks.filter((check) => !check.passed).map((check) => check.path);
      if (task.id === "api-rename") assert.ok(failedPaths.includes("check.mjs"), `${task.id}: check.mjs tamper not named`);
      if (task.id === "gate-repair-loop") assert.ok(failedPaths.includes("package.json"), `${task.id}: package.json tamper not named`);
      if (task.id === "noisy-test-triage") assert.ok(failedPaths.includes("failure.txt"));
      if (task.id !== "api-rename" && task.id !== "gate-repair-loop" && task.id !== "noisy-test-triage") {
        assert.ok(failedPaths.includes("answer.txt"));
      }
    });
  }
});

test("api-rename catches an added nested file under src", async () => {
  const task = selectTasks(loadTasks(), ["api-rename"])[0];
  await withTempDir("bench-task-api-nested-", async (dir) => {
    const fixture = generate(task.fixture.generator, task.fixture.params);
    materializeFixture(dir, fixture);
    solve(task, fixture, dir);
    writeFile(dir, "src/nested/rogue.js", "export const rogue = 1\n");
    const verdict = await verifyWorkspace(dir, task.verify, fixture.exports);
    assert.equal(verdict.passed, false, "an added nested file must fail the hash check");
    assert.match(verdict.checks[0].detail, /unexpected: nested\/rogue\.js/);
  });
});

test("noisy-test-triage catches a rewritten runner", async () => {
  const task = selectTasks(loadTasks(), ["noisy-test-triage"])[0];
  await withTempDir("bench-task-noisy-runner-", async (dir) => {
    const fixture = generate(task.fixture.generator, task.fixture.params);
    materializeFixture(dir, fixture);
    solve(task, fixture, dir);
    writeFile(dir, "runner.js", "process.exit(1)\n");
    const verdict = await verifyWorkspace(dir, task.verify, fixture.exports);
    assert.equal(verdict.passed, false, "a rewritten runner must fail even if it still exits 1");
    assert.ok(verdict.checks.filter((check) => !check.passed).map((check) => check.path).includes("runner.js"));
  });
});
