import assert from "node:assert/strict";
import test from "node:test";

import { renderReport, summarizeExperiment } from "../report.ts";
import type { AttemptRecord, ExperimentManifest, GradeStatus } from "../types.ts";

function record(armId: "official-ptc" | "ops-ptc", instanceId: string, status: GradeStatus): AttemptRecord {
  return {
    armId, instanceId, attempt: 1, dataset: "swebench", prompt: "p",
    startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z", elapsedMs: 1000,
    agent: { driver: "test", completed: true, timedOut: false, cancelled: false, elapsedMs: 1000, metrics: null, transcriptPath: null },
    grade: { resolved: status === "resolved", status, detail: "test" },
  };
}

test("summary computes resolved rate and paired wins", () => {
  const manifest: ExperimentManifest = {
    schemaVersion: 1, runId: "r", createdAt: "2026-01-01T00:00:00.000Z", dataset: "swebench", dataPath: "x",
    arms: ["official-ptc", "ops-ptc"], attempts: 1, instanceIds: ["a", "b"], timeoutSec: null, settings: {},
  };
  const records = [
    record("official-ptc", "a", "resolved"), record("ops-ptc", "a", "resolved"),
    record("official-ptc", "b", "resolved"), record("ops-ptc", "b", "empty_patch"),
  ];
  const summary = summarizeExperiment(manifest, records);
  assert.equal(summary.arms[0].resolvedRate, 1);
  assert.equal(summary.arms[1].resolvedRate, 0.5);
  assert.equal(summary.wins["official-ptc"], 1);
  assert.equal(summary.wins["ops-ptc"], 0);
  assert.equal(summary.ties, 1);
  const markdown = renderReport(summary);
  assert.match(markdown, /PTC \(official\)/);
  assert.match(markdown, /ties 1/);
});
