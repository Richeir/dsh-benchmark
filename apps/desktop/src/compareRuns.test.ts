import { describe, expect, test } from "vitest";
import type { BenchmarkRun, BenchmarkRunDetail, BenchmarkTask } from "@app/shared";
import {
  buildMultiPairedReport,
  buildPairedReport,
  buildRunComparison,
  computeDelta,
  estimateCreditsCny,
  formatComparisonMarkdown,
  formatCreditsCny,
  formatDshOpsReportMarkdown,
  formatMultiReportMarkdown,
  reportFileName,
} from "./compareRuns";
import { runSuiteTag } from "./presetHelpers";

function makeRun(overrides: Partial<BenchmarkRun> = {}): BenchmarkRun {
  return {
    id: "run-1",
    status: "completed",
    suite: null,
    datasetPath: null,
    swebenchDataset: null,
    swebenchPython: null,
    noGrade: false,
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
    toolCallsByName: {},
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

describe("buildPairedReport & formatDshOpsReportMarkdown", () => {
  test("computes paired task metrics, token buckets, and TOTAL row", () => {
    const base: BenchmarkRunDetail = {
      run: makeRun({ id: "base-1111", preset: "默认预设", model: "deepseek-chat" }),
      tasks: [
        makeTask({
          runId: "base-1111",
          taskId: "t1",
          ok: true,
          elapsedMs: 10_000,
          steps: 4,
          toolCalls: 4,
          inputTokens: 1000,
          outputTokens: 200,
          cacheReadTokens: 500,
          totalTokens: 1200,
        }),
        makeTask({
          runId: "base-1111",
          taskId: "t-only-base",
          ok: false,
          elapsedMs: 5_000,
          steps: 2,
          toolCalls: 2,
          inputTokens: 500,
          outputTokens: 100,
          cacheReadTokens: 0,
          totalTokens: 600,
        }),
      ],
      events: [],
    };

    const cand: BenchmarkRunDetail = {
      run: makeRun({ id: "cand-2222", preset: "DSH-OPS (PTC)", model: "deepseek-chat" }),
      tasks: [
        makeTask({
          runId: "cand-2222",
          taskId: "t1",
          ok: true,
          elapsedMs: 8_000,
          steps: 2,
          toolCalls: 3,
          inputTokens: 800,
          outputTokens: 150,
          cacheReadTokens: 600,
          totalTokens: 950,
        }),
      ],
      events: [],
    };

    const report = buildPairedReport(base, cand);
    expect(report.commonCount).toBe(1);
    expect(report.totalUnionCount).toBe(2);
    expect(report.totals.pairedCount).toBe(1);
    expect(report.totals.baseTokens).toBe(1200);
    expect(report.totals.candTokens).toBe(950);
    expect(report.totals.buckets.input).toMatchObject({ base: 1000, cand: 800 });

    const md = formatDshOpsReportMarkdown(report);
    expect(md).toContain("# DSH-OPS Benchmark Report");
    expect(md).toContain("## Per-task pairs");
    expect(md).toContain("## Per-task bucket detail");
    expect(md).toContain("**TOTAL**");
    expect(md).toContain("#3fb950");
    expect(md).toContain("#f85149");
    expect(md).toContain("(仅基准)");

    const commonOnly = buildPairedReport(base, cand, { onlyCommon: true });
    expect(commonOnly.rows.map((r) => r.taskId)).toEqual(["t1"]);

    expect(reportFileName(Date.UTC(2026, 11, 19, 6, 30, 0))).toBe(
      "DSH-Benchmark-Report-2026-12-19T06-30-00Z.md",
    );
  });
});

describe("buildMultiPairedReport & formatMultiReportMarkdown", () => {
  test("links real preset names across multiple candidates and exports Markdown", () => {
    const base: BenchmarkRunDetail = {
      run: makeRun({ id: "base-0001", preset: "默认预设", model: "deepseek-chat" }),
      tasks: [makeTask({ runId: "base-0001", taskId: "t1", ok: true, totalTokens: 1000, steps: 4, toolCalls: 4 })],
      events: [],
    };
    const opsDefault: BenchmarkRunDetail = {
      run: makeRun({ id: "cand-0002", preset: "DSH-OPS 默认", model: "deepseek-chat" }),
      tasks: [
        makeTask({
          runId: "cand-0002",
          taskId: "t1",
          ok: true,
          totalTokens: 800,
          steps: 3,
          toolCalls: 3,
          toolCallsByName: { ops_read: 2, bash: 1 },
        }),
      ],
      events: [],
    };
    const opsPtc: BenchmarkRunDetail = {
      run: makeRun({ id: "cand-0003", preset: "DSH-OPS (PTC)", model: "deepseek-chat" }),
      tasks: [
        makeTask({
          runId: "cand-0003",
          taskId: "t1",
          ok: false,
          totalTokens: 700,
          steps: 2,
          toolCalls: 2,
          toolCallsByName: { ops_read: 1, bash: 1 },
        }),
      ],
      events: [],
    };

    const report = buildMultiPairedReport(base, [opsDefault, opsPtc]);
    expect(report.baseLabel).toBe("默认预设 (Base)");
    expect(report.candidates.map((c) => c.label)).toEqual(["DSH-OPS 默认", "DSH-OPS (PTC)"]);
    expect(report.candidateTotals[0].candTokens).toBe(800);
    expect(report.candidateTotals[1].candTokens).toBe(700);
    expect(report.candidateTotals[1].regressions).toBe(1);
    expect(report.toolRows[0]).toMatchObject({ tool: "ops_read", isOps: true, baseTotal: 0 });
    expect(report.toolRows[1]).toMatchObject({ tool: "bash", isOps: false });

    const md = formatMultiReportMarkdown(report);
    expect(md).toContain("默认预设 (Base)");
    expect(md).toContain("DSH-OPS 默认");
    expect(md).toContain("DSH-OPS (PTC)");
    expect(md).toContain("## Per-task pairs · 默认预设 (Base) vs DSH-OPS 默认");
    expect(md).toContain("## Per-task pairs · 默认预设 (Base) vs DSH-OPS (PTC)");
    expect(md).toContain("## Tool calls");
    expect(md).toContain("| ops_read |");
    expect(md).toContain("credits (DeepSeek-Flash 闲时 ¥)");
  });

  test("estimates DeepSeek-Flash off-peak CNY credits from disjoint cache-miss and cache-hit tokens", () => {
    // 1M cache-miss input * ¥1.00 + 400K cache hit * ¥0.02 + 100K output * ¥4.00
    const cny = estimateCreditsCny(1_000_000, 100_000, 400_000);
    expect(cny).toBeCloseTo(1.0 + 0.008 + 0.4, 8);
    expect(formatCreditsCny(cny)).toBe("¥1.41");
    expect(formatCreditsCny(0.0042)).toBe("¥0.0042");
    expect(formatCreditsCny(null)).toBe("—");

    // Cache reads are disjoint from inputTokens; a large hit must be billed, not clipped away.
    const hitHeavy = estimateCreditsCny(4_747, 2_139, 79_872);
    expect(hitHeavy).toBeCloseTo(0.01490044, 8);

    // Non-finite and negative counts collapse to zero defensively.
    expect(estimateCreditsCny(-1, -1, -1)).toBe(0);
    expect(Number.isFinite(estimateCreditsCny(Number.NaN, Number.NaN, Number.NaN))).toBe(true);
  });

  test("tags runs and markdown reports with SWE-bench, Terminal-Bench, and builtin suites", () => {
    expect(runSuiteTag(makeRun({ suite: null })).label).toBe("内置任务");
    expect(runSuiteTag(makeRun({ suite: "swebench" })).label).toBe("SWE-bench");
    expect(runSuiteTag(makeRun({ suite: "terminal-bench" })).label).toBe("Terminal-Bench");

    const base: BenchmarkRunDetail = {
      run: makeRun({ id: "swe-base", suite: "swebench", preset: "DSH 默认" }),
      tasks: [makeTask({ runId: "swe-base", taskId: "astropy__astropy-12907" })],
      events: [],
    };
    const cand: BenchmarkRunDetail = {
      run: makeRun({ id: "swe-cand", suite: "swebench", preset: "OPS (PTC)" }),
      tasks: [makeTask({ runId: "swe-cand", taskId: "astropy__astropy-12907" })],
      events: [],
    };
    const report = buildMultiPairedReport(base, [cand], { onlyCommon: false });
    const md = formatMultiReportMarkdown(report);
    expect(md).toContain("[SWE-bench]");
  });
});
