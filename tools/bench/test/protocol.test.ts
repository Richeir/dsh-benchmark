/**
 * Runner protocol contract tests: event lines, control file shape, and the
 * merged transcript written for `--transcript`. These are the shapes the
 * Rust supervisor (`crates/bench-runner`) reads.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createEventWriter, mergeTranscripts, writeControlFile } from "../protocol.ts";
import { aggregateTask, emptyUi } from "../run.ts";
import { emptyMetrics } from "../session.ts";
import type { AttemptResult } from "../types.ts";
import type { Task } from "../../../bench/src/types.ts";

function withTempDir(run: (dir: string) => void | Promise<void>): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-protocol-test-"));
  run(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

test("event writer emits complete JSON lines with monotonic seq", () => {
  withTempDir((dir) => {
    const eventsPath = path.join(dir, "events.ndjson");
    fs.writeFileSync(eventsPath, "");
    const emit = createEventWriter(eventsPath, "run-abc");
    emit("run_start", { taskIds: ["csv-sum"] });
    emit("task_start", { taskId: "csv-sum" });

    const lines = fs
      .readFileSync(eventsPath, "utf8")
      .split("\n")
      .filter((line) => line !== "");
    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    const second = JSON.parse(lines[1]!) as Record<string, unknown>;
    assert.equal(first["seq"], 1);
    assert.equal(second["seq"], 2);
    assert.equal(first["kind"], "run_start");
    assert.equal(second["kind"], "task_start");
    assert.equal(first["runId"], "run-abc");
    assert.deepEqual(first["taskIds"], ["csv-sum"]);
    assert.equal(typeof first["at"], "string");
    assert.match(String(first["at"]), /^\d{4}-\d{2}-\d{2}T.*Z$/);
  });
});

test("control file carries the run paths the cancel fallback needs", () => {
  withTempDir((dir) => {
    const controlPath = path.join(dir, "control.json");
    writeControlFile(controlPath, {
      runId: "run-abc",
      runHome: path.join(dir, "home"),
      userData: path.join(dir, "userdata"),
      cdpPort: 9240,
      eventsPath: path.join(dir, "events.ndjson"),
      spikeMeta: path.join(dir, "spike", "desktop", "meta.json"),
      dshPid: 4242,
    });

    const control = JSON.parse(fs.readFileSync(controlPath, "utf8")) as Record<string, unknown>;
    assert.equal(control["runId"], "run-abc");
    assert.equal(control["runHome"], path.join(dir, "home"));
    assert.equal(control["userData"], path.join(dir, "userdata"));
    assert.equal(control["cdpPort"], 9240);
    assert.equal(control["spikeMeta"], path.join(dir, "spike", "desktop", "meta.json"));
    assert.equal(control["dshPid"], 4242);
  });
});

test("merged transcript collects written per-task files and skips gaps", () => {
  withTempDir((dir) => {
    const first = path.join(dir, "tasks", "csv-sum", "transcript.json");
    fs.mkdirSync(path.dirname(first), { recursive: true });
    fs.writeFileSync(
      first,
      JSON.stringify({ taskId: "csv-sum", entries: [{ type: "user", text: "aggregate" }] }),
    );

    const merged = mergeTranscripts(
      "run-abc",
      [
        { taskId: "csv-sum", transcriptPath: first },
        { taskId: "config-hunt", transcriptPath: "" },
        { taskId: "api-rename", transcriptPath: path.join(dir, "tasks", "api-rename", "transcript.json") },
      ],
      path.join(dir, "transcript.json"),
    );

    assert.equal(merged.runId, "run-abc");
    assert.equal(merged.tasks.length, 1);
    assert.equal(merged.tasks[0]!.taskId, "csv-sum");
    assert.deepEqual(
      (merged.tasks[0]!.entries as { type: string }[])[0],
      { type: "user", text: "aggregate" },
    );

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8")) as MergedShape;
    assert.equal(onDisk.runId, "run-abc");
    assert.equal(onDisk.tasks.length, 1);
  });
});

interface MergedShape {
  runId: string;
  tasks: { taskId: string }[];
}

test("aggregateTask reports the strict verdict and the pass@N fraction", () => {
  const task: Task = {
    id: "csv-sum",
    title: "CSV sum",
    prompt: "sum",
    fixture: { generator: "largeCsv", params: {} },
    verify: [{ type: "fileEquals", path: "answer.txt", expect: "sum" }],
    repeat: 2,
    timeoutMs: 1500,
  };
  const prepared = {
    task,
    fixture: { files: [], exports: {} },
    fixtureSha256: "fixture-sha",
    workspace: { id: "csv-sum", path: "C:/ws", title: "bench-csv-sum" },
  };
  const attempt = (overrides: Partial<AttemptResult> & { attempt: number; ok: boolean }): AttemptResult => ({
    startedAt: "2026-12-13T00:00:00.000Z",
    finishedAt: "2026-12-13T00:00:01.000Z",
    elapsedMs: 1000,
    completed: true,
    timedOut: false,
    cancelled: false,
    workspaceCwdMatches: true,
    session: { ...emptyMetrics(), totalTokens: 100 },
    ui: emptyUi(),
    verify: { passed: overrides.ok, checks: [] },
    transcriptPath: "",
    ...overrides,
  });

  withTempDir((dir) => {
    const taskResultDir = path.join(dir, "tasks", "csv-sum");

    const allPass = aggregateTask(prepared, [attempt({ attempt: 1, ok: true }), attempt({ attempt: 2, ok: true })], taskResultDir);
    assert.equal(allPass.ok, true);
    assert.equal(allPass.passedCount, 2);
    assert.equal(allPass.passRate, 1);
    assert.equal(allPass.elapsedMs, 2000);
    assert.equal(allPass.verify.passed, true);
    assert.equal(allPass.error, undefined);

    const mixed = aggregateTask(prepared, [
      attempt({ attempt: 1, ok: true }),
      attempt({ attempt: 2, ok: false, error: "verify failed", verify: { passed: false, checks: [] } }),
    ], taskResultDir);
    assert.equal(mixed.ok, false);
    assert.equal(mixed.passedCount, 1);
    assert.equal(mixed.passRate, 0.5);
    assert.equal(mixed.error, "verify failed");
    assert.equal(mixed.verify.passed, false);

    const partial = aggregateTask(prepared, [attempt({ attempt: 1, ok: true })], taskResultDir);
    assert.equal(partial.ok, false);
    assert.equal(partial.passRate, 0.5);
    assert.equal(partial.attempts.length, 1);
  });
});
