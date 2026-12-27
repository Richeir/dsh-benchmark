import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { gradeSwebenchAttempt, parseTerminalTests, predictionModelName, writePredictions } from "../grading.ts";

test("Terminal-Bench pytest summary parser distinguishes pass and fail", () => {
  const pass = parseTerminalTests("pytest", "collected 2 items\n2 passed in 0.12s\n", 0);
  assert.equal(pass.resolved, true);
  assert.equal(pass.tests.passed, "2");
  const fail = parseTerminalTests("pytest", "collected 2 items\n=== 1 failed, 1 passed in 0.20s ===\n", 1);
  assert.equal(fail.resolved, false);
  assert.equal(fail.tests.failed, "1");
  const other = parseTerminalTests("swebench", "whatever\n", 0);
  assert.equal(other.resolved, true);
  assert.equal(parseTerminalTests("swebench", "whatever\n", 1).resolved, false);
});

test("SWE-bench grader invocation reads the official report.json layout", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-grade-"));
  try {
    const fake = path.join(root, "fake-grader.cjs");
    fs.writeFileSync(fake, [
      "const fs = require('fs'); const path = require('path');",
      "const args = process.argv.slice(2);",
      "function val(name) { return args[args.indexOf(name) + 1]; }",
      "const predictions = JSON.parse(fs.readFileSync(val('--predictions_path'), 'utf8').trim());",
      "const runId = val('--run_id'); const instance = val('--instance_ids');",
      "const dir = path.join(process.cwd(), 'logs', 'run_evaluation', runId, predictions.model_name_or_path, instance);",
      "fs.mkdirSync(dir, { recursive: true });",
      "fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ [instance]: { resolved: true, tests_status: { FAIL_TO_PASS: { success: ['t'] } } } }));",
      "process.exit(0);",
    ].join("\n"));
    const predictions = path.join(root, "pred.jsonl");
    writePredictions(predictions, [{ instance_id: "org__repo-1", model_name_or_path: predictionModelName("ops-ptc", 1), model_patch: "diff --git a/a b/a\n" }]);
    const grade = gradeSwebenchAttempt({
      instanceId: "org__repo-1",
      armId: "ops-ptc",
      attempt: 1,
      predictionsPath: predictions,
      modelName: predictionModelName("ops-ptc", 1),
      datasetName: "SWE-bench/SWE-bench_Lite",
      graderDir: path.join(root, "grader"),
      pythonCommand: process.execPath,
      pythonPrefixArgs: [fake],
    });
    assert.equal(grade.resolved, true);
    assert.equal(grade.status, "resolved");
    assert.ok(grade.reportPath?.endsWith("report.json"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("predictions JSONL stays ASCII so the Windows harness can read non-ASCII patches", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-pred-"));
  try {
    const file = path.join(root, "pred.jsonl");
    writePredictions(file, [{ instance_id: "org__repo-1", model_name_or_path: "model", model_patch: "diff --git a/a b/a\n+中文 café\n" }]);
    const raw = fs.readFileSync(file);
    assert.equal(raw.every((byte) => byte < 0x80), true);
    const parsed = JSON.parse(raw.toString("utf8").trim()) as { model_patch: string };
    assert.match(parsed.model_patch, /中文 café/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
