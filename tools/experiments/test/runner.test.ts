import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { emptyMetrics } from "../../bench/session.ts";
import { loadSwebench } from "../datasets.ts";
import { runExperiment } from "../runner.ts";
import type { AgentRunRecord, ArmId, GradeRecord, SwebenchInstance } from "../types.ts";

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

test("SWE-bench experiment runs both arms, writes predictions, grades, reports, and resumes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-runner-"));
  try {
    const origin = path.join(root, "origin");
    fs.mkdirSync(origin);
    git(origin, "init", "-q");
    fs.writeFileSync(path.join(origin, "app.txt"), "base\n");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "base");
    const base = git(origin, "rev-parse", "HEAD");
    const dataPath = path.join(root, "instances.jsonl");
    fs.writeFileSync(dataPath, JSON.stringify({
      instance_id: "local__repo-1", repo: origin, base_commit: base, problem_statement: "Change app.txt.",
      FAIL_TO_PASS: ["t1"], PASS_TO_PASS: [],
    }) + "\n");
    const instance = loadSwebench(dataPath)[0] as SwebenchInstance;
    const outDir = path.join(root, "out");
    const seen: ArmId[] = [];
    let desktopCalls = 0;
    const desktopRunner = async (options: Parameters<NonNullable<Parameters<typeof runExperiment>[0]["desktopRunner"]>>[0]): Promise<AgentRunRecord> => {
      desktopCalls += 1;
      seen.push(options.arm.id);
      fs.writeFileSync(path.join(options.workspacePath, "app.txt"), `changed by ${options.arm.id}\n`);
      fs.writeFileSync(path.join(options.workspacePath, "untracked.txt"), "new\n");
      return { driver: "fake-desktop", completed: true, timedOut: false, cancelled: false, elapsedMs: 5, metrics: emptyMetrics(), transcriptPath: null };
    };
    const grader = (options: Parameters<NonNullable<Parameters<typeof runExperiment>[0]["swebenchGrader"]>>[0]): GradeRecord => {
      assert.ok(fs.existsSync(options.predictionsPath));
      return { resolved: true, status: "resolved", detail: "fake", reportPath: path.join(options.graderDir, "report.json") };
    };
    const result = await runExperiment({
      dataset: "swebench", dataPath, instances: [instance], arms: ["official-ptc", "ops-ptc"], attempts: 1,
      outDir, runId: "test-run", timeoutSec: 30, sourceHome: path.join(root, "home"),
      swebench: { datasetName: "dummy", maxWorkers: 1, testTimeoutSec: 60 },
      desktopRunner, swebenchGrader: grader, log: () => {},
    });
    assert.equal(result.attempts.length, 2);
    assert.deepEqual(seen, ["official-ptc", "ops-ptc"]);
    assert.equal(result.attempts.every((attempt) => attempt.grade.resolved), true);
    for (const attempt of result.attempts) {
      assert.ok(attempt.patchPath !== undefined && fs.existsSync(attempt.patchPath));
      assert.match(fs.readFileSync(attempt.patchPath, "utf8"), /untracked\.txt/);
      assert.ok(attempt.predictionsPath !== undefined && fs.existsSync(attempt.predictionsPath));
      const prediction = JSON.parse(fs.readFileSync(attempt.predictionsPath, "utf8").trim()) as { instance_id: string; model_patch: string };
      assert.equal(prediction.instance_id, "local__repo-1");
      assert.match(prediction.model_patch, /changed by/);
    }
    const summary = JSON.parse(fs.readFileSync(path.join(outDir, "summary.json"), "utf8")) as { arms: { resolvedRate: number; resolved: number }[]; wins: Record<string, number>; ties: number };
    assert.deepEqual(summary.arms.map((arm) => arm.resolvedRate), [1, 1]);
    assert.equal(summary.ties, 1);
    assert.ok(fs.existsSync(path.join(outDir, "report.md")));

    const desktopCallsBeforeResume = desktopCalls;
    await runExperiment({
      dataset: "swebench", dataPath, instances: [instance], arms: ["official-ptc", "ops-ptc"], attempts: 1,
      outDir, runId: "test-run", timeoutSec: 30, sourceHome: path.join(root, "home"), resume: true,
      swebench: { datasetName: "dummy" }, desktopRunner, swebenchGrader: grader, log: () => {},
    });
    assert.equal(desktopCalls, desktopCallsBeforeResume);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("SWE-bench records an agent failure as error and does not grade an empty patch", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-runner-error-"));
  try {
    const origin = path.join(root, "origin");
    fs.mkdirSync(origin);
    git(origin, "init", "-q");
    fs.writeFileSync(path.join(origin, "app.txt"), "base\n");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "base");
    const base = git(origin, "rev-parse", "HEAD");
    const dataPath = path.join(root, "instances.jsonl");
    fs.writeFileSync(dataPath, JSON.stringify({
      instance_id: "local__repo-error", repo: origin, base_commit: base, problem_statement: "Do nothing.",
    }) + "\n");
    const instance = loadSwebench(dataPath)[0] as SwebenchInstance;
    let graded = 0;
    const result = await runExperiment({
      dataset: "swebench", dataPath, instances: [instance], arms: ["official-ptc"], attempts: 1,
      outDir: path.join(root, "out"), runId: "error-run", timeoutSec: 30, sourceHome: path.join(root, "home"),
      swebench: { datasetName: "dummy" },
      desktopRunner: async () => ({
        driver: "fake-desktop", completed: false, timedOut: false, cancelled: false, elapsedMs: 1,
        metrics: emptyMetrics(), transcriptPath: null, error: "desktop launch failed",
      }),
      swebenchGrader: () => {
        graded += 1;
        return { resolved: false, status: "unresolved", detail: "should not run" };
      },
      log: () => {},
    });
    assert.equal(graded, 0);
    assert.equal(result.attempts[0].grade.status, "error");
    assert.match(result.attempts[0].grade.detail, /desktop launch failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
