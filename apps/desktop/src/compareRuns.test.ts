import { describe, expect, test } from "vitest";
import type { BenchmarkRun, BenchmarkRunDetail, BenchmarkTask } from "@app/shared";
import { buildRunComparison, computeDelta, formatComparisonMarkdown } from "./compareRuns";

function makeRun(overrides: Partial<BenchmarkRun> = {}): BenchmarkRun {
  return {
    id: "run-1",
    status: "completed",
    taskIds: ["t1", "t2"],
    preset: "OPS (PTC)",
    sourceHome: null,
    model: "deepseek-chat",
    provider: "deepseek",
    appVersion: "1.0.0",
    dshBuild: "b1",
    profilePatchSha: "aaaa1111bbbb2222",
    profileCordisSha: "cccc3333dddd4444",
    startedAt: "2026-12-13T10:00:00Z",
    finishedAt: "2026-12-13T10:01:00Z",
    elapsedMs: 60_000,
    totalTasks: 2,
    passed: 1,
    failed: 1,
    cancelled: false,
    artifactDir: "/runs/1",
    artifactRoot: null,
    error: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<BenchmarkTask> = {}): BenchmarkTask {
  return {
    runId: "run-1",
    taskId: "t1",
    title: "Task 1",
    prompt: "prompt",
    workspace: "/ws",
    workspaceTitle: "ws",
    fixtureSha256: "sha-a",
    transcriptPath: "/t.json",
    startedAt: null,
    finishedAt: null,
    elapsedMs: 10_000,
    completed: true,
    timedOut: false,
    cancelled: false,
    workspaceCwdMatches: true,
    ok: true,
    turns: 2,
    steps: 4,
    toolCalls: 3,
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 500,
    totalTokens: 1200,
    model: "deepseek-chat",
    provider: "deepseek",
    preset: "OPS (PTC)",
    sessionPath: null,
    sessionCwd: null,
    verify: { passed: true, checks: [] },
    error: null,
    passedCount: 1,
    attempts: [],
    ...overrides,
  };
}

describe("computeDelta", () => {
  test("computes signed diff and ratio when baseline is positive", () => {
    expect(computeDelta(120, 100)).toEqual({ diff: 20, ratio: 0.2 });
    expect(computeDelta(75, 100)).toEqual({ diff: -25, ratio: -0.25 });
  });

  test("returns null ratio when baseline is 0", () => {
    expect(computeDelta(50, 0)).toEqual({ diff: 50, ratio: null });
  });
});

describe("buildRunComparison", () => {
  test("classifies regressions, fixes, and big shifts and sorts regressions first", () => {
    const base: BenchmarkRunDetail = {
      run: makeRun({ id: "base", preset: "PTC" }),
      tasks: [
        makeTask({ runId: "base", taskId: "a-pass", ok: true, elapsedMs: 10_000, totalTokens: 1000 }),
        makeTask({ runId: "base", taskId: "b-regress", ok: true, elapsedMs: 10_000, totalTokens: 1000 }),
        makeTask({ runId: "base", taskId: "c-fix", ok: false, elapsedMs: 10_000, totalTokens: 1000 }),
      ],
      events: [],
    };

    const cand: BenchmarkRunDetail = {
      run: makeRun({ id: "cand", preset: "OPS (PTC)", model: "deepseek-reasoner" }),
      tasks: [
        makeTask({ runId: "cand", taskId: "a-pass", ok: true, elapsedMs: 7_000, totalTokens: 1000 }),
        makeTask({ runId: "cand", taskId: "b-regress", ok: false, elapsedMs: 10_000, totalTokens: 1500 }),
        makeTask({ runId: "cand", taskId: "c-fix", ok: true, elapsedMs: 10_000, totalTokens: 1000 }),
      ],
      events: [],
    };

    const result = buildRunComparison([base, cand]);

    expect(result.rows.map((r) => r.taskId)).toEqual(["b-regress", "c-fix", "a-pass"]);
    expect(result.rows.map((r) => r.changeKind)).toEqual(["regression", "fixed", "same-pass"]);
    expect(result.counts).toMatchObject({
      total: 3,
      common: 3,
      regression: 1,
      fixed: 1,
      samePass: 1,
      sameFail: 0,
      bigShift: 2,
    });

    const modelConfig = result.configRows.find((r) => r.key === "model");
    expect(modelConfig?.differs).toBe(true);
    const providerConfig = result.configRows.find((r) => r.key === "provider");
    expect(providerConfig?.differs).toBe(false);

    expect(result.aggregates[1].deltas?.elapsedMs?.diff).toBe(-3000);
    expect(result.aggregates[1].deltas?.totalTokens?.diff).toBe(500);
  });

  test("handles mismatched task sets, onlyCommon intersection, and fixture sha diffs", () => {
    const base: BenchmarkRunDetail = {
      run: makeRun({ id: "base" }),
      tasks: [
        makeTask({ runId: "base", taskId: "t1", ok: true, fixtureSha256: "sha-1", elapsedMs: 10_000 }),
        makeTask({ runId: "base", taskId: "t2", ok: false, elapsedMs: 50_000 }),
      ],
      events: [],
    };
    const cand: BenchmarkRunDetail = {
      run: makeRun({ id: "cand" }),
      tasks: [
        makeTask({ runId: "cand", taskId: "t1", ok: true, fixtureSha256: "sha-2", elapsedMs: 12_000 }),
        makeTask({ runId: "cand", taskId: "t3", ok: true, elapsedMs: 4_000 }),
      ],
      events: [],
    };

    const unionView = buildRunComparison([base, cand], { onlyCommon: false });
    expect(unionView.commonTaskIds).toEqual(["t1"]);
    expect(unionView.allTaskIds).toEqual(["t1", "t2", "t3"]);
    expect(unionView.rows.find((r) => r.taskId === "t1")?.fixtureDiffers).toBe(true);
    expect(unionView.rows.find((r) => r.taskId === "t3")?.changeKind).toBe("partial");
    expect(unionView.aggregates[0].taskCount).toBe(2);

    const commonView = buildRunComparison([base, cand], { onlyCommon: true });
    expect(commonView.rows.map((r) => r.taskId)).toEqual(["t1"]);
    expect(commonView.aggregates[0].totalElapsedMs).toBe(10_000);
    expect(commonView.aggregates[1].totalElapsedMs).toBe(12_000);
    expect(commonView.aggregates[0].passRate).toBe(1);
  });

  test("formats Markdown report cleanly", () => {
    const base: BenchmarkRunDetail = {
      run: makeRun({ id: "base", preset: "PTC" }),
      tasks: [makeTask({ runId: "base", taskId: "t1", ok: true })],
      events: [],
    };
    const cand: BenchmarkRunDetail = {
      run: makeRun({ id: "cand", preset: "OPS" }),
      tasks: [makeTask({ runId: "cand", taskId: "t1", ok: false })],
      events: [],
    };
    const comparison = buildRunComparison([base, cand]);
    const md = formatComparisonMarkdown(comparison, false);
    expect(md).toContain("# Benchmark 对比报告");
    expect(md).toContain("回归 1");
    expect(md).toContain("| t1 | 回归 | PASS");
    expect(md).toContain("FAIL");
  });
});
