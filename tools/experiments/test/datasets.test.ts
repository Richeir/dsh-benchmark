import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadSwebench, loadTerminalBench } from "../datasets.ts";
import { selectItems } from "../selection.ts";

test("SWE-bench accepts JSONL with string-encoded test lists and rejects duplicates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-data-"));
  try {
    const file = path.join(dir, "instances.jsonl");
    const row = {
      instance_id: "django__django-11099",
      repo: "django/django",
      base_commit: "abcdef1234567890",
      problem_statement: "Fix the bug.",
      test_patch: "diff --git a/tests.py b/tests.py\n",
      FAIL_TO_PASS: JSON.stringify(["test_one"]),
      PASS_TO_PASS: ["test_two"],
    };
    fs.writeFileSync(file, JSON.stringify(row) + "\n");
    const loaded = loadSwebench(file);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, "django__django-11099");
    assert.deepEqual(loaded[0].failToPass, ["test_one"]);
    assert.deepEqual(loaded[0].passToPass, ["test_two"]);
    assert.equal(loaded[0].testPatch?.startsWith("diff --git"), true);

    fs.writeFileSync(file, JSON.stringify(row) + "\n" + JSON.stringify(row) + "\n");
    assert.throws(() => loadSwebench(file), /duplicate instance_id/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("selection supports one id, a list, a file, regex filter and limit", () => {
  const items = [{ id: "django__django-11099" }, { id: "sympy__sympy-20590" }, { id: "django__django-12113" }];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-sel-"));
  try {
    assert.deepEqual(selectItems(items, { ids: ["sympy__sympy-20590"] }).map((x) => x.id), ["sympy__sympy-20590"]);
    assert.deepEqual(selectItems(items, { ids: ["sympy__sympy-20590,django__django-11099"] }).map((x) => x.id), ["django__django-11099", "sympy__sympy-20590"]);
    const idsFile = path.join(dir, "ids.txt");
    fs.writeFileSync(idsFile, "# chosen\ndjango__django-12113\n");
    assert.deepEqual(selectItems(items, { idsFile }).map((x) => x.id), ["django__django-12113"]);
    assert.deepEqual(selectItems(items, { filter: "django", limit: 1 }).map((x) => x.id), ["django__django-11099"]);
    assert.throws(() => selectItems(items, {}), /no instances selected/);
    assert.throws(() => selectItems(items, { ids: ["missing"] }), /unknown instance/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Terminal-Bench task directories load task.yaml metadata", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-tb-"));
  try {
    const taskDir = path.join(root, "sample-task");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, "task.yaml"), [
      "instruction: |",
      "  Do the thing.",
      "difficulty: medium",
      "parser_name: pytest",
      "max_agent_timeout_sec: 120.0",
      "max_test_timeout_sec: 30.0",
      "",
    ].join("\n"));
    const tasks = loadTerminalBench(root);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, "sample-task");
    assert.equal(tasks[0].instruction.trim(), "Do the thing.");
    assert.equal(tasks[0].difficulty, "medium");
    assert.equal(tasks[0].parserName, "pytest");
    assert.equal(tasks[0].maxAgentTimeoutSec, 120);
    assert.equal(tasks[0].maxTestTimeoutSec, 30);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
