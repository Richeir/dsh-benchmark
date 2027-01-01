import type { BenchmarkRun, BenchmarkRunDetail, BenchmarkTask } from "@app/shared";
import { buildLinkedRunLabels, runSuiteTag } from "./presetHelpers";

export type CompareChangeKind = "regression" | "fixed" | "same-pass" | "same-fail" | "partial";

export interface MetricDelta {
  diff: number;
  ratio: number | null;
}

export interface ConfigDiffRow {
  key: string;
  label: string;
  values: string[];
  differs: boolean;
}

export interface RunAggregate {
  run: BenchmarkRun;
  label: string;
  isBaseline: boolean;
  taskCount: number;
  passed: number;
  failed: number;
  passRate: number | null;
  totalElapsedMs: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheHitRate: number | null;
  totalTurns: number;
  totalSteps: number;
  totalToolCalls: number;
  deltas: {
    passRate: MetricDelta | null;
    elapsedMs: MetricDelta | null;
    totalTokens: MetricDelta | null;
    steps: MetricDelta | null;
    toolCalls: MetricDelta | null;
  } | null;
}

export interface TaskCompareCell {
  task: BenchmarkTask;
  elapsedDelta: MetricDelta | null;
  tokensDelta: MetricDelta | null;
  stepsDelta: MetricDelta | null;
}

export interface TaskCompareRow {
  taskId: string;
  title: string;
  isCommon: boolean;
  fixtureDiffers: boolean;
  changeKind: CompareChangeKind;
  hasBigMetricShift: boolean;
  cells: Array<TaskCompareCell | null>;
}

export interface RunComparison {
  details: readonly BenchmarkRunDetail[];
  commonTaskIds: string[];
  allTaskIds: string[];
  configRows: ConfigDiffRow[];
  aggregates: RunAggregate[];
  rows: TaskCompareRow[];
  counts: {
    total: number;
    common: number;
    regression: number;
    fixed: number;
    samePass: number;
    sameFail: number;
    partial: number;
    bigShift: number;
  };
}

const BIG_SHIFT_THRESHOLD = 0.2;

const CHANGE_PRIORITY: Record<CompareChangeKind, number> = {
  regression: 0,
  fixed: 1,
  "same-fail": 2,
  partial: 3,
  "same-pass": 4,
};

const CONFIG_FIELDS: ReadonlyArray<{
  key: string;
  label: string;
  read: (run: BenchmarkRun) => string;
}> = [
  { key: "suite", label: "测试套件", read: (run) => runSuiteTag(run).label },
  { key: "model", label: "模型", read: (run) => run.model ?? "—" },
  { key: "provider", label: "Provider", read: (run) => run.provider ?? "—" },
  { key: "preset", label: "Agent 预设", read: (run) => run.preset ?? "默认（当前 seat）" },
  { key: "appVersion", label: "DSH 版本", read: (run) => run.appVersion ?? "—" },
  { key: "dshBuild", label: "DSH Build", read: (run) => run.dshBuild ?? "—" },
  {
    key: "profilePatchSha",
    label: "dsh-ops SHA",
    read: (run) => (run.profilePatchSha ? run.profilePatchSha.slice(0, 12) : "—"),
  },
  {
    key: "profileCordisSha",
    label: "dsh-live-compact SHA",
    read: (run) => (run.profileCordisSha ? run.profileCordisSha.slice(0, 12) : "—"),
  },
];

/**
 * Formats a concise human-readable label for a run column.
 */
export function makeRunLabel(run: BenchmarkRun, index: number): string {
  const role = index === 0 ? "基线" : `对比 #${index + 1}`;
  const tag = run.preset || run.model || run.id.slice(0, 8);
  return `${role} · ${tag}`;
}

/**
 * Computes numeric difference and relative ratio against a baseline value.
 * Returns `ratio: null` when `baseline <= 0`.
 */
export function computeDelta(value: number, baseline: number): MetricDelta {
  return {
    diff: value - baseline,
    ratio: baseline > 0 ? (value - baseline) / baseline : null,
  };
}

function classifyTaskRow(presentTasks: BenchmarkTask[], baselineTask: BenchmarkTask | null): CompareChangeKind {
  if (!baselineTask) return "partial";
  const candidates = presentTasks.filter((task) => task.runId !== baselineTask.runId);
  if (baselineTask.ok) {
    return candidates.some((task) => !task.ok) ? "regression" : "same-pass";
  }
  return candidates.some((task) => task.ok) ? "fixed" : "same-fail";
}

function sumTasks(tasks: readonly BenchmarkTask[]) {
  let passed = 0;
  let failed = 0;
  let totalElapsedMs = 0;
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let totalTurns = 0;
  let totalSteps = 0;
  let totalToolCalls = 0;

  for (const task of tasks) {
    if (task.ok) passed += 1;
    else failed += 1;
    totalElapsedMs += task.elapsedMs;
    totalTokens += task.totalTokens;
    inputTokens += task.inputTokens;
    outputTokens += task.outputTokens;
    cacheReadTokens += task.cacheReadTokens;
    totalTurns += task.turns;
    totalSteps += task.steps;
    totalToolCalls += task.toolCalls;
  }

  return {
    passed,
    failed,
    totalElapsedMs,
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTurns,
    totalSteps,
    totalToolCalls,
  };
}

/**
 * Aligns 2 or more benchmark run details against index 0 (baseline), computing
 * configuration differences, aggregate KPIs with deltas, and per-task rows.
 */
export function buildRunComparison(
  details: readonly BenchmarkRunDetail[],
  options?: { onlyCommon?: boolean },
): RunComparison {
  const onlyCommon = options?.onlyCommon ?? false;
  const taskMaps = details.map((detail) => {
    const map = new Map<string, BenchmarkTask>();
    for (const task of detail.tasks) {
      map.set(task.taskId, task);
    }
    return map;
  });

  const allTaskIdSet = new Set<string>();
  for (const map of taskMaps) {
    for (const taskId of map.keys()) {
      allTaskIdSet.add(taskId);
    }
  }
  const allTaskIds = Array.from(allTaskIdSet).sort();
  const commonTaskIds = details.length === 0
    ? []
    : allTaskIds.filter((taskId) => taskMaps.every((map) => map.has(taskId)));
  const commonSet = new Set(commonTaskIds);

  const configRows: ConfigDiffRow[] = CONFIG_FIELDS.map((field) => {
    const values = details.map((detail) => field.read(detail.run));
    const distinct = new Set(values);
    return {
      key: field.key,
      label: field.label,
      values,
      differs: distinct.size > 1,
    };
  });

  const scopeTaskIds = new Set(onlyCommon ? commonTaskIds : allTaskIds);
  const rawAggregates = details.map((detail, index) => {
    const scopedTasks = detail.tasks.filter((task) => scopeTaskIds.has(task.taskId));
    const sums = sumTasks(scopedTasks);
    const taskCount = scopedTasks.length;
    const passRate = taskCount > 0 ? sums.passed / taskCount : null;
    const cacheHitRate = sums.inputTokens > 0 ? sums.cacheReadTokens / sums.inputTokens : null;

    return {
      run: detail.run,
      label: makeRunLabel(detail.run, index),
      isBaseline: index === 0,
      taskCount,
      passed: sums.passed,
      failed: sums.failed,
      passRate,
      totalElapsedMs: sums.totalElapsedMs,
      totalTokens: sums.totalTokens,
      inputTokens: sums.inputTokens,
      outputTokens: sums.outputTokens,
      cacheReadTokens: sums.cacheReadTokens,
      cacheHitRate,
      totalTurns: sums.totalTurns,
      totalSteps: sums.totalSteps,
      totalToolCalls: sums.totalToolCalls,
    };
  });

  const baseAgg = rawAggregates[0] ?? null;
  const aggregates: RunAggregate[] = rawAggregates.map((item, index) => {
    if (index === 0 || !baseAgg) {
      return { ...item, deltas: null };
    }
    return {
      ...item,
      deltas: {
        passRate:
          item.passRate !== null && baseAgg.passRate !== null
            ? { diff: item.passRate - baseAgg.passRate, ratio: null }
            : null,
        elapsedMs: computeDelta(item.totalElapsedMs, baseAgg.totalElapsedMs),
        totalTokens: computeDelta(item.totalTokens, baseAgg.totalTokens),
        steps: computeDelta(item.totalSteps, baseAgg.totalSteps),
        toolCalls: computeDelta(item.totalToolCalls, baseAgg.totalToolCalls),
      },
    };
  });

  const rows: TaskCompareRow[] = [];
  for (const taskId of allTaskIds) {
    const isCommon = commonSet.has(taskId);
    if (onlyCommon && !isCommon) continue;

    const tasksAcrossRuns = taskMaps.map((map) => map.get(taskId) ?? null);
    const presentTasks = tasksAcrossRuns.filter((task): task is BenchmarkTask => task !== null);
    const baselineTask = tasksAcrossRuns[0] ?? null;

    const distinctFixtures = new Set(
      presentTasks.map((task) => task.fixtureSha256).filter((sha) => sha.trim() !== ""),
    );
    const fixtureDiffers = distinctFixtures.size > 1;
    const changeKind = classifyTaskRow(presentTasks, baselineTask);

    let hasBigMetricShift = false;
    const cells: Array<TaskCompareCell | null> = tasksAcrossRuns.map((task, index) => {
      if (!task) return null;
      if (index === 0 || !baselineTask) {
        return { task, elapsedDelta: null, tokensDelta: null, stepsDelta: null };
      }
      const elapsedDelta = computeDelta(task.elapsedMs, baselineTask.elapsedMs);
      const tokensDelta = computeDelta(task.totalTokens, baselineTask.totalTokens);
      const stepsDelta = computeDelta(task.steps, baselineTask.steps);

      if (
        (elapsedDelta.ratio !== null && Math.abs(elapsedDelta.ratio) >= BIG_SHIFT_THRESHOLD) ||
        (tokensDelta.ratio !== null && Math.abs(tokensDelta.ratio) >= BIG_SHIFT_THRESHOLD)
      ) {
        hasBigMetricShift = true;
      }

      return { task, elapsedDelta, tokensDelta, stepsDelta };
    });

    const title = presentTasks[0]?.title || taskId;
    rows.push({
      taskId,
      title,
      isCommon,
      fixtureDiffers,
      changeKind,
      hasBigMetricShift,
      cells,
    });
  }

  rows.sort((a, b) => {
    const priorityDiff = CHANGE_PRIORITY[a.changeKind] - CHANGE_PRIORITY[b.changeKind];
    if (priorityDiff !== 0) return priorityDiff;
    return a.taskId.localeCompare(b.taskId);
  });

  const counts = {
    total: rows.length,
    common: commonTaskIds.length,
    regression: rows.filter((r) => r.changeKind === "regression").length,
    fixed: rows.filter((r) => r.changeKind === "fixed").length,
    samePass: rows.filter((r) => r.changeKind === "same-pass").length,
    sameFail: rows.filter((r) => r.changeKind === "same-fail").length,
    partial: rows.filter((r) => r.changeKind === "partial").length,
    bigShift: rows.filter((r) => r.hasBigMetricShift).length,
  };

  return {
    details,
    commonTaskIds,
    allTaskIds,
    configRows,
    aggregates,
    rows,
    counts,
  };
}

function formatDurationCompact(ms: number): string {
  if (ms <= 0) return "0s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

function formatTokensCompact(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}K` : String(tokens);
}

function formatPercentDelta(delta: MetricDelta | null): string {
  if (!delta || delta.ratio === null) return "";
  const pct = Math.round(delta.ratio * 100);
  return pct === 0 ? " (0%)" : ` (${pct > 0 ? "+" : ""}${pct}%)`;
}

/**
 * Formats a Markdown report suitable for pasting into PRs or issue comments.
 */
export function formatComparisonMarkdown(comparison: RunComparison, onlyCommon: boolean): string {
  const lines: string[] = [];
  lines.push("# Benchmark 对比报告");
  lines.push("");
  lines.push(
    `范围：${onlyCommon ? `共同任务交集 (${comparison.counts.common} 项)` : `全部任务 (${comparison.counts.total} 项)`}` +
      ` · 回归 ${comparison.counts.regression} · 修复 ${comparison.counts.fixed}`,
  );
  lines.push("");

  const headers = comparison.aggregates.map((agg) => agg.label);
  lines.push(`| 指标 | ${headers.join(" | ")} |`);
  lines.push(`| --- | ${headers.map(() => "---").join(" | ")} |`);

  for (const row of comparison.configRows.filter((item) => item.differs)) {
    lines.push(`| ${row.label} | ${row.values.join(" | ")} |`);
  }

  lines.push(
    `| 通过率 | ${comparison.aggregates
      .map((agg) =>
        agg.passRate === null
          ? "—"
          : `${agg.passed}/${agg.taskCount} (${Math.round(agg.passRate * 100)}%)`,
      )
      .join(" | ")} |`,
  );
  lines.push(
    `| 总耗时 | ${comparison.aggregates
      .map((agg) => `${formatDurationCompact(agg.totalElapsedMs)}${formatPercentDelta(agg.deltas?.elapsedMs ?? null)}`)
      .join(" | ")} |`,
  );
  lines.push(
    `| 总 Token | ${comparison.aggregates
      .map((agg) => `${formatTokensCompact(agg.totalTokens)}${formatPercentDelta(agg.deltas?.totalTokens ?? null)}`)
      .join(" | ")} |`,
  );
  lines.push(
    `| 总步数 / 工具调用 | ${comparison.aggregates
      .map((agg) => `${agg.totalSteps} / ${agg.totalToolCalls}`)
      .join(" | ")} |`,
  );

  lines.push("");
  lines.push("## 任务明细");
  lines.push("");
  lines.push(`| 任务 | 状态变化 | ${headers.join(" | ")} |`);
  lines.push(`| --- | --- | ${headers.map(() => "---").join(" | ")} |`);

  const changeLabels: Record<CompareChangeKind, string> = {
    regression: "回归",
    fixed: "修复",
    "same-pass": "均通过",
    "same-fail": "均失败",
    partial: "部分缺失",
  };

  for (const row of comparison.rows) {
    const cellText = row.cells.map((cell) => {
      if (!cell) return "—";
      const verdict = cell.task.cancelled ? "CANCEL" : cell.task.ok ? "PASS" : "FAIL";
      return `${verdict} (${formatDurationCompact(cell.task.elapsedMs)}, ${formatTokensCompact(cell.task.totalTokens)} tok)`;
    });
    lines.push(`| ${row.taskId} | ${changeLabels[row.changeKind]} | ${cellText.join(" | ")} |`);
  }

  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* dsh-ops style paired benchmark report                                      */
/* -------------------------------------------------------------------------- */

export interface PairedBucket {
  base: number | null;
  cand: number | null;
  pct: number | null;
}

export interface PairedPassCount {
  passed: number;
  attempts: number;
}

export interface PairedTaskRow {
  taskId: string;
  title: string;
  inBase: boolean;
  inCand: boolean;
  fixtureDiffers: boolean;
  changeKind: CompareChangeKind;
  baseTask: BenchmarkTask | null;
  candTask: BenchmarkTask | null;
  baseTokens: number | null;
  candTokens: number | null;
  tokensPct: number | null;
  baseSteps: number | null;
  candSteps: number | null;
  stepsPct: number | null;
  baseToolCalls: number | null;
  candToolCalls: number | null;
  toolCallsPct: number | null;
  baseDurationMs: number | null;
  candDurationMs: number | null;
  durationPct: number | null;
  basePass: PairedPassCount | null;
  candPass: PairedPassCount | null;
  buckets: {
    input: PairedBucket;
    output: PairedBucket;
    cacheRead: PairedBucket;
  };
}

export interface PairedTotals {
  pairedCount: number;
  baseTokens: number;
  candTokens: number;
  tokensPct: number | null;
  baseSteps: number;
  candSteps: number;
  stepsPct: number | null;
  baseToolCalls: number;
  candToolCalls: number;
  toolCallsPct: number | null;
  baseDurationMs: number;
  candDurationMs: number;
  durationPct: number | null;
  basePasses: number;
  baseRuns: number;
  candPasses: number;
  candRuns: number;
  buckets: {
    input: { base: number; cand: number; pct: number | null };
    output: { base: number; cand: number; pct: number | null };
    cacheRead: { base: number; cand: number; pct: number | null };
  };
}

export interface PairedReport {
  base: BenchmarkRunDetail;
  cand: BenchmarkRunDetail;
  onlyCommon: boolean;
  commonCount: number;
  totalUnionCount: number;
  configRows: ConfigDiffRow[];
  rows: PairedTaskRow[];
  totals: PairedTotals;
  counts: {
    regression: number;
    fixed: number;
    samePass: number;
    sameFail: number;
    partial: number;
  };
}

const REPORT_GREEN = "#3fb950";
const REPORT_RED = "#f85149";
const MINUS_SIGN = "\u2212";

function pctChange(baseValue: number | null, candValue: number | null): number | null {
  if (baseValue === null || candValue === null || !Number.isFinite(baseValue) || !Number.isFinite(candValue)) {
    return null;
  }
  if (baseValue <= 0) return null;
  return ((candValue - baseValue) / baseValue) * 100;
}

function taskPassCount(task: BenchmarkTask | null): PairedPassCount | null {
  if (!task) return null;
  if (task.attempts.length > 0) {
    return { passed: task.passedCount, attempts: task.attempts.length };
  }
  return { passed: task.ok ? 1 : 0, attempts: 1 };
}

function makePairedBucket(baseValue: number | null, candValue: number | null): PairedBucket {
  return {
    base: baseValue,
    cand: candValue,
    pct: pctChange(baseValue, candValue),
  };
}

/**
 * Builds a paired baseline-vs-candidate benchmark report modeled on
 * `dsh-ops/bench/compare.mjs`.
 */
export function buildPairedReport(
  base: BenchmarkRunDetail,
  cand: BenchmarkRunDetail,
  options?: { onlyCommon?: boolean },
): PairedReport {
  const onlyCommon = options?.onlyCommon ?? false;
  const baseMap = new Map<string, BenchmarkTask>();
  for (const task of base.tasks) baseMap.set(task.taskId, task);
  const candMap = new Map<string, BenchmarkTask>();
  for (const task of cand.tasks) candMap.set(task.taskId, task);

  const allIdSet = new Set<string>([...baseMap.keys(), ...candMap.keys()]);
  const allTaskIds = Array.from(allIdSet).sort();
  const commonTaskIds = allTaskIds.filter((id) => baseMap.has(id) && candMap.has(id));

  const configRows: ConfigDiffRow[] = CONFIG_FIELDS.map((field) => {
    const baseVal = field.read(base.run);
    const candVal = field.read(cand.run);
    return {
      key: field.key,
      label: field.label,
      values: [baseVal, candVal],
      differs: baseVal !== candVal,
    };
  });

  const rows: PairedTaskRow[] = [];
  for (const taskId of allTaskIds) {
    const baseTask = baseMap.get(taskId) ?? null;
    const candTask = candMap.get(taskId) ?? null;
    const inBase = baseTask !== null;
    const inCand = candTask !== null;
    if (onlyCommon && (!inBase || !inCand)) continue;

    const fixtureDiffers =
      baseTask !== null &&
      candTask !== null &&
      baseTask.fixtureSha256.trim() !== "" &&
      candTask.fixtureSha256.trim() !== "" &&
      baseTask.fixtureSha256 !== candTask.fixtureSha256;

    const presentTasks = [baseTask, candTask].filter((t): t is BenchmarkTask => t !== null);
    const changeKind = classifyTaskRow(presentTasks, baseTask);

    const baseTokens = baseTask ? baseTask.totalTokens : null;
    const candTokens = candTask ? candTask.totalTokens : null;
    const baseSteps = baseTask ? baseTask.steps : null;
    const candSteps = candTask ? candTask.steps : null;
    const baseToolCalls = baseTask ? baseTask.toolCalls : null;
    const candToolCalls = candTask ? candTask.toolCalls : null;
    const baseDurationMs = baseTask ? baseTask.elapsedMs : null;
    const candDurationMs = candTask ? candTask.elapsedMs : null;

    rows.push({
      taskId,
      title: baseTask?.title || candTask?.title || taskId,
      inBase,
      inCand,
      fixtureDiffers,
      changeKind,
      baseTask,
      candTask,
      baseTokens,
      candTokens,
      tokensPct: pctChange(baseTokens, candTokens),
      baseSteps,
      candSteps,
      stepsPct: pctChange(baseSteps, candSteps),
      baseToolCalls,
      candToolCalls,
      toolCallsPct: pctChange(baseToolCalls, candToolCalls),
      baseDurationMs,
      candDurationMs,
      durationPct: pctChange(baseDurationMs, candDurationMs),
      basePass: taskPassCount(baseTask),
      candPass: taskPassCount(candTask),
      buckets: {
        input: makePairedBucket(baseTask?.inputTokens ?? null, candTask?.inputTokens ?? null),
        output: makePairedBucket(baseTask?.outputTokens ?? null, candTask?.outputTokens ?? null),
        cacheRead: makePairedBucket(baseTask?.cacheReadTokens ?? null, candTask?.cacheReadTokens ?? null),
      },
    });
  }

  let pairedCount = 0;
  let baseTokens = 0;
  let candTokens = 0;
  let baseSteps = 0;
  let candSteps = 0;
  let baseToolCalls = 0;
  let candToolCalls = 0;
  let baseDurationMs = 0;
  let candDurationMs = 0;
  let basePasses = 0;
  let baseRuns = 0;
  let candPasses = 0;
  let candRuns = 0;
  let inputBase = 0;
  let inputCand = 0;
  let outputBase = 0;
  let outputCand = 0;
  let cacheBase = 0;
  let cacheCand = 0;

  for (const row of rows) {
    if (row.basePass) {
      basePasses += row.basePass.passed;
      baseRuns += row.basePass.attempts;
    }
    if (row.candPass) {
      candPasses += row.candPass.passed;
      candRuns += row.candPass.attempts;
    }
    if (row.baseTask && row.candTask) {
      pairedCount += 1;
      baseTokens += row.baseTask.totalTokens;
      candTokens += row.candTask.totalTokens;
      baseSteps += row.baseTask.steps;
      candSteps += row.candTask.steps;
      baseToolCalls += row.baseTask.toolCalls;
      candToolCalls += row.candTask.toolCalls;
      baseDurationMs += row.baseTask.elapsedMs;
      candDurationMs += row.candTask.elapsedMs;
      inputBase += row.baseTask.inputTokens;
      inputCand += row.candTask.inputTokens;
      outputBase += row.baseTask.outputTokens;
      outputCand += row.candTask.outputTokens;
      cacheBase += row.baseTask.cacheReadTokens;
      cacheCand += row.candTask.cacheReadTokens;
    }
  }

  const counts = {
    regression: rows.filter((r) => r.changeKind === "regression").length,
    fixed: rows.filter((r) => r.changeKind === "fixed").length,
    samePass: rows.filter((r) => r.changeKind === "same-pass").length,
    sameFail: rows.filter((r) => r.changeKind === "same-fail").length,
    partial: rows.filter((r) => r.changeKind === "partial").length,
  };

  return {
    base,
    cand,
    onlyCommon,
    commonCount: commonTaskIds.length,
    totalUnionCount: allTaskIds.length,
    configRows,
    rows,
    totals: {
      pairedCount,
      baseTokens,
      candTokens,
      tokensPct: pctChange(baseTokens, candTokens),
      baseSteps,
      candSteps,
      stepsPct: pctChange(baseSteps, candSteps),
      baseToolCalls,
      candToolCalls,
      toolCallsPct: pctChange(baseToolCalls, candToolCalls),
      baseDurationMs,
      candDurationMs,
      durationPct: pctChange(baseDurationMs, candDurationMs),
      basePasses,
      baseRuns,
      candPasses,
      candRuns,
      buckets: {
        input: { base: inputBase, cand: inputCand, pct: pctChange(inputBase, inputCand) },
        output: { base: outputBase, cand: outputCand, pct: pctChange(outputBase, outputCand) },
        cacheRead: { base: cacheBase, cand: cacheCand, pct: pctChange(cacheBase, cacheCand) },
      },
    },
    counts,
  };
}

function formatGroupedNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return Math.round(value).toLocaleString("en-US");
}

function formatSecondsOneDecimal(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  return `${(ms / 1000).toFixed(1)}s`;
}

function colorSpan(text: string, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return text;
  const color = value > 0 ? REPORT_RED : REPORT_GREEN;
  return `<span style="color:${color}">${text}</span>`;
}

function formatSignedPctHtml(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const sign = value > 0 ? "+" : value < 0 ? MINUS_SIGN : "";
  return colorSpan(`${sign}${Math.abs(value).toFixed(1)}%`, value);
}

function describeRunShort(run: BenchmarkRun): string {
  const parts = [
    run.id.slice(0, 8),
    run.preset ?? "默认预设",
    run.model ?? "model-unknown",
  ];
  if (run.appVersion) parts.push(`dsh ${run.appVersion}`);
  return parts.join(" · ");
}

/**
 * Formats a paired report in the `dsh-ops/bench/compare.mjs` Markdown format.
 */
export function formatDshOpsReportMarkdown(report: PairedReport): string {
  const { base, cand, totals } = report;
  const lines: string[] = [
    "# DSH-OPS Benchmark Report",
    "",
    `Baseline: ${describeRunShort(base.run)}`,
    `Candidate: ${describeRunShort(cand.run)}`,
    `Scope: ${report.onlyCommon ? `common tasks only (${report.commonCount}/${report.totalUnionCount})` : `all tasks (${report.rows.length}, paired ${report.commonCount})`}`,
    "",
  ];

  const envDiffs = report.configRows.filter((row) => row.differs);
  if (envDiffs.length > 0) {
    lines.push("## Environment diff", "");
    lines.push("| field | base | cand |");
    lines.push("| --- | --- | --- |");
    for (const row of envDiffs) {
      lines.push(`| ${row.label} | ${row.values[0]} | ${row.values[1]} |`);
    }
    lines.push("");
  }

  const candCell = (value: number | null, pct: number | null) =>
    `${formatGroupedNumber(value)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;
  const arrowCell = (baseValue: number | null, candValue: number | null, pct: number | null) =>
    `${formatGroupedNumber(baseValue)} → ${formatGroupedNumber(candValue)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;
  const timeCell = (baseMs: number | null, candMs: number | null, pct: number | null) =>
    `${formatSecondsOneDecimal(baseMs)} → ${formatSecondsOneDecimal(candMs)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;
  const passCell = (basePass: PairedPassCount | null, candPass: PairedPassCount | null) => {
    const left = basePass ? `${basePass.passed}/${basePass.attempts}` : "—";
    const right = candPass ? `${candPass.passed}/${candPass.attempts}` : "—";
    return `${left}→${right}`;
  };

  lines.push(
    "## Per-task pairs",
    "",
    "| task | base | cand (Δ%) | steps: base→cand (Δ%) | tool calls: base→cand (Δ%) | time: base→cand (Δ%) | pass |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const row of report.rows) {
    const name =
      row.inBase && row.inCand
        ? row.taskId
        : `${row.taskId} ${row.inBase ? "(仅基准)" : "(仅对比)"}`;
    lines.push(
      `| ${name} | ${formatGroupedNumber(row.baseTokens)} | ${candCell(row.candTokens, row.tokensPct)} | ${arrowCell(row.baseSteps, row.candSteps, row.stepsPct)} | ${arrowCell(row.baseToolCalls, row.candToolCalls, row.toolCallsPct)} | ${timeCell(row.baseDurationMs, row.candDurationMs, row.durationPct)} | ${passCell(row.basePass, row.candPass)} |`,
    );
  }

  lines.push(
    `| **TOTAL** | ${formatGroupedNumber(totals.baseTokens)} | ${candCell(totals.candTokens, totals.tokensPct)} | ${arrowCell(totals.baseSteps, totals.candSteps, totals.stepsPct)} | ${arrowCell(totals.baseToolCalls, totals.candToolCalls, totals.toolCallsPct)} | ${timeCell(totals.baseDurationMs, totals.candDurationMs, totals.durationPct)} | ${totals.basePasses}/${totals.baseRuns}→${totals.candPasses}/${totals.candRuns} |`,
  );

  lines.push(
    "",
    "## Per-task bucket detail",
    "",
    "| task | input: base→cand (Δ%) | output: base→cand (Δ%) | cache read: base→cand (Δ%) |",
    "| --- | --- | --- | --- |",
  );

  for (const row of report.rows) {
    lines.push(
      `| ${row.taskId} | ${arrowCell(row.buckets.input.base, row.buckets.input.cand, row.buckets.input.pct)} | ${arrowCell(row.buckets.output.base, row.buckets.output.cand, row.buckets.output.pct)} | ${arrowCell(row.buckets.cacheRead.base, row.buckets.cacheRead.cand, row.buckets.cacheRead.pct)} |`,
    );
  }

  lines.push(
    `| **TOTAL** | ${arrowCell(totals.buckets.input.base, totals.buckets.input.cand, totals.buckets.input.pct)} | ${arrowCell(totals.buckets.output.base, totals.buckets.output.cand, totals.buckets.output.pct)} | ${arrowCell(totals.buckets.cacheRead.base, totals.buckets.cacheRead.cand, totals.buckets.cacheRead.pct)} |`,
  );

  return lines.join("\n");
}

/**
 * Generates a timestamped Markdown report filename.
 */
export function reportFileName(now: number = Date.now()): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-").slice(0, 19) + "Z";
  return `DSH-Benchmark-Report-${stamp}.md`;
}

/* -------------------------------------------------------------------------- */
/* Multi-candidate paired report with linked preset labels                    */
/* -------------------------------------------------------------------------- */

/** DeepSeek-Flash off-peak pricing (CNY / RMB per 1M tokens). */
export const DEEPSEEK_FLASH_OFF_PEAK_CNY_PER_M = {
  inputMiss: 1.0,
  inputCacheHit: 0.02,
  output: 4.0,
} as const;

/**
 * Estimates CNY (RMB) credits from token counts using DeepSeek-Flash off-peak rates.
 * DSH session usage reports disjoint buckets: `inputTokens` is cache-miss input and
 * `cacheReadTokens` is cache-hit input, so both are billed independently.
 */
export function estimateCreditsCny(
  inputMissTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
): number {
  const safeMiss = Math.max(0, Number.isFinite(inputMissTokens) ? inputMissTokens : 0);
  const safeOutput = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0);
  const safeCacheHit = Math.max(0, Number.isFinite(cacheReadTokens) ? cacheReadTokens : 0);
  return (
    (safeMiss * DEEPSEEK_FLASH_OFF_PEAK_CNY_PER_M.inputMiss +
      safeCacheHit * DEEPSEEK_FLASH_OFF_PEAK_CNY_PER_M.inputCacheHit +
      safeOutput * DEEPSEEK_FLASH_OFF_PEAK_CNY_PER_M.output) /
    1_000_000
  );
}

/** Formats a CNY (RMB) credit estimate cleanly for tables and reports. */
export function formatCreditsCny(cny: number | null): string {
  if (cny === null || !Number.isFinite(cny)) return "—";
  if (cny === 0) return "¥0.0000";
  if (Math.abs(cny) < 0.1) return `¥${cny.toFixed(4)}`;
  if (Math.abs(cny) < 1) return `¥${cny.toFixed(3)}`;
  return `¥${cny.toFixed(2)}`;
}

export interface MultiReportCandidate {
  detail: BenchmarkRunDetail;
  label: string;
}

export interface MultiCandidateCell {
  task: BenchmarkTask | null;
  changeKind: CompareChangeKind;
  fixtureDiffers: boolean;
  tokens: number | null;
  tokensPct: number | null;
  steps: number | null;
  stepsPct: number | null;
  toolCalls: number | null;
  toolCallsPct: number | null;
  durationMs: number | null;
  durationPct: number | null;
  pass: PairedPassCount | null;
  creditsCny: number | null;
  creditsPct: number | null;
  creditsSavedCny: number | null;
  buckets: {
    input: PairedBucket;
    output: PairedBucket;
    cacheRead: PairedBucket;
  };
}

export interface MultiPairedTaskRow {
  taskId: string;
  title: string;
  isCommon: boolean;
  baseTask: BenchmarkTask | null;
  baseTokens: number | null;
  baseSteps: number | null;
  baseToolCalls: number | null;
  baseDurationMs: number | null;
  basePass: PairedPassCount | null;
  baseCreditsCny: number | null;
  baseBuckets: {
    input: number | null;
    output: number | null;
    cacheRead: number | null;
  };
  candCells: MultiCandidateCell[];
}

export interface MultiCandidateTotals {
  label: string;
  pairedCount: number;
  baseTokens: number;
  candTokens: number;
  tokensPct: number | null;
  baseSteps: number;
  candSteps: number;
  stepsPct: number | null;
  baseToolCalls: number;
  candToolCalls: number;
  toolCallsPct: number | null;
  baseDurationMs: number;
  candDurationMs: number;
  durationPct: number | null;
  passes: number;
  runs: number;
  regressions: number;
  fixes: number;
  baseCreditsCny: number;
  candCreditsCny: number;
  creditsPct: number | null;
  creditsSavedCny: number;
  buckets: {
    input: { base: number; cand: number; pct: number | null };
    output: { base: number; cand: number; pct: number | null };
    cacheRead: { base: number; cand: number; pct: number | null };
  };
}

export interface MultiToolRow {
  tool: string;
  isOps: boolean;
  baseTotal: number;
  candTotals: number[];
  perTask: Array<{
    taskId: string;
    base: number;
    cands: number[];
  }>;
}

export interface MultiPairedReport {
  base: BenchmarkRunDetail;
  baseLabel: string;
  candidates: MultiReportCandidate[];
  onlyCommon: boolean;
  commonCount: number;
  totalUnionCount: number;
  configRows: ConfigDiffRow[];
  rows: MultiPairedTaskRow[];
  toolRows: MultiToolRow[];
  baseTotals: {
    tokens: number;
    steps: number;
    toolCalls: number;
    durationMs: number;
    passes: number;
    runs: number;
    creditsCny: number;
    buckets: {
      input: number;
      output: number;
      cacheRead: number;
    };
  };
  candidateTotals: MultiCandidateTotals[];
}

/**
 * Builds a paired report comparing one baseline run against one or more candidate runs,
 * using linked real preset names across every table, card, and export.
 */
export function buildMultiPairedReport(
  base: BenchmarkRunDetail,
  candidates: readonly BenchmarkRunDetail[],
  options?: { onlyCommon?: boolean },
): MultiPairedReport {
  const onlyCommon = options?.onlyCommon ?? false;
  const { baseLabel, candidateLabels } = buildLinkedRunLabels(
    base.run,
    candidates.map((c) => c.run),
  );
  const labeledCandidates: MultiReportCandidate[] = candidates.map((detail, idx) => ({
    detail,
    label: candidateLabels[idx],
  }));

  const baseMap = new Map<string, BenchmarkTask>();
  for (const task of base.tasks) baseMap.set(task.taskId, task);
  const candMaps = labeledCandidates.map((cand) => {
    const map = new Map<string, BenchmarkTask>();
    for (const task of cand.detail.tasks) map.set(task.taskId, task);
    return map;
  });

  const allIdSet = new Set<string>(baseMap.keys());
  for (const map of candMaps) {
    for (const id of map.keys()) allIdSet.add(id);
  }
  const allTaskIds = Array.from(allIdSet).sort();
  const commonTaskIds = allTaskIds.filter(
    (id) => baseMap.has(id) && candMaps.every((map) => map.has(id)),
  );
  const commonSet = new Set(commonTaskIds);

  const configRows: ConfigDiffRow[] = CONFIG_FIELDS.map((field) => {
    const values = [field.read(base.run), ...labeledCandidates.map((c) => field.read(c.detail.run))];
    return {
      key: field.key,
      label: field.label,
      values,
      differs: new Set(values).size > 1,
    };
  });

  const rows: MultiPairedTaskRow[] = [];
  for (const taskId of allTaskIds) {
    const isCommon = commonSet.has(taskId);
    if (onlyCommon && !isCommon) continue;

    const baseTask = baseMap.get(taskId) ?? null;
    const baseCreditsCny = baseTask
      ? estimateCreditsCny(baseTask.inputTokens, baseTask.outputTokens, baseTask.cacheReadTokens)
      : null;
    const candTasks = candMaps.map((map) => map.get(taskId) ?? null);
    const title = baseTask?.title || candTasks.find((t) => t !== null)?.title || taskId;

    const candCells: MultiCandidateCell[] = candTasks.map((task) => {
      const fixtureDiffers =
        baseTask !== null &&
        task !== null &&
        baseTask.fixtureSha256.trim() !== "" &&
        task.fixtureSha256.trim() !== "" &&
        baseTask.fixtureSha256 !== task.fixtureSha256;

      let changeKind: CompareChangeKind = "partial";
      if (baseTask && task) {
        if (baseTask.ok) changeKind = task.ok ? "same-pass" : "regression";
        else changeKind = task.ok ? "fixed" : "same-fail";
      }

      const creditsCny = task
        ? estimateCreditsCny(task.inputTokens, task.outputTokens, task.cacheReadTokens)
        : null;

      return {
        task,
        changeKind,
        fixtureDiffers,
        tokens: task ? task.totalTokens : null,
        tokensPct: pctChange(baseTask?.totalTokens ?? null, task?.totalTokens ?? null),
        steps: task ? task.steps : null,
        stepsPct: pctChange(baseTask?.steps ?? null, task?.steps ?? null),
        toolCalls: task ? task.toolCalls : null,
        toolCallsPct: pctChange(baseTask?.toolCalls ?? null, task?.toolCalls ?? null),
        durationMs: task ? task.elapsedMs : null,
        durationPct: pctChange(baseTask?.elapsedMs ?? null, task?.elapsedMs ?? null),
        pass: taskPassCount(task),
        creditsCny,
        creditsPct: pctChange(baseCreditsCny, creditsCny),
        creditsSavedCny:
          baseCreditsCny !== null && creditsCny !== null ? baseCreditsCny - creditsCny : null,
        buckets: {
          input: makePairedBucket(baseTask?.inputTokens ?? null, task?.inputTokens ?? null),
          output: makePairedBucket(baseTask?.outputTokens ?? null, task?.outputTokens ?? null),
          cacheRead: makePairedBucket(baseTask?.cacheReadTokens ?? null, task?.cacheReadTokens ?? null),
        },
      };
    });

    rows.push({
      taskId,
      title,
      isCommon,
      baseTask,
      baseTokens: baseTask ? baseTask.totalTokens : null,
      baseSteps: baseTask ? baseTask.steps : null,
      baseToolCalls: baseTask ? baseTask.toolCalls : null,
      baseDurationMs: baseTask ? baseTask.elapsedMs : null,
      basePass: taskPassCount(baseTask),
      baseCreditsCny,
      baseBuckets: {
        input: baseTask ? baseTask.inputTokens : null,
        output: baseTask ? baseTask.outputTokens : null,
        cacheRead: baseTask ? baseTask.cacheReadTokens : null,
      },
      candCells,
    });
  }

  let baseTokens = 0;
  let baseSteps = 0;
  let baseToolCalls = 0;
  let baseDurationMs = 0;
  let basePasses = 0;
  let baseRuns = 0;
  let baseInput = 0;
  let baseOutput = 0;
  let baseCache = 0;
  let baseCreditsCny = 0;

  for (const row of rows) {
    if (row.baseTask) {
      baseTokens += row.baseTask.totalTokens;
      baseSteps += row.baseTask.steps;
      baseToolCalls += row.baseTask.toolCalls;
      baseDurationMs += row.baseTask.elapsedMs;
      baseInput += row.baseTask.inputTokens;
      baseOutput += row.baseTask.outputTokens;
      baseCache += row.baseTask.cacheReadTokens;
      baseCreditsCny += row.baseCreditsCny ?? 0;
    }
    if (row.basePass) {
      basePasses += row.basePass.passed;
      baseRuns += row.basePass.attempts;
    }
  }

  const candidateTotals: MultiCandidateTotals[] = labeledCandidates.map((cand, idx) => {
    let pairedCount = 0;
    let pBaseTokens = 0;
    let pCandTokens = 0;
    let pBaseSteps = 0;
    let pCandSteps = 0;
    let pBaseTools = 0;
    let pCandTools = 0;
    let pBaseDur = 0;
    let pCandDur = 0;
    let pBaseIn = 0;
    let pCandIn = 0;
    let pBaseOut = 0;
    let pCandOut = 0;
    let pBaseCache = 0;
    let pCandCache = 0;
    let pBaseCredits = 0;
    let pCandCredits = 0;
    let passes = 0;
    let runs = 0;
    let regressions = 0;
    let fixes = 0;

    for (const row of rows) {
      const cell = row.candCells[idx];
      if (cell.pass) {
        passes += cell.pass.passed;
        runs += cell.pass.attempts;
      }
      if (cell.changeKind === "regression") regressions += 1;
      if (cell.changeKind === "fixed") fixes += 1;
      if (row.baseTask && cell.task) {
        pairedCount += 1;
        pBaseTokens += row.baseTask.totalTokens;
        pCandTokens += cell.task.totalTokens;
        pBaseSteps += row.baseTask.steps;
        pCandSteps += cell.task.steps;
        pBaseTools += row.baseTask.toolCalls;
        pCandTools += cell.task.toolCalls;
        pBaseDur += row.baseTask.elapsedMs;
        pCandDur += cell.task.elapsedMs;
        pBaseIn += row.baseTask.inputTokens;
        pCandIn += cell.task.inputTokens;
        pBaseOut += row.baseTask.outputTokens;
        pCandOut += cell.task.outputTokens;
        pBaseCache += row.baseTask.cacheReadTokens;
        pCandCache += cell.task.cacheReadTokens;
        pBaseCredits += row.baseCreditsCny ?? 0;
        pCandCredits += cell.creditsCny ?? 0;
      }
    }

    return {
      label: cand.label,
      pairedCount,
      baseTokens: pBaseTokens,
      candTokens: pCandTokens,
      tokensPct: pctChange(pBaseTokens, pCandTokens),
      baseSteps: pBaseSteps,
      candSteps: pCandSteps,
      stepsPct: pctChange(pBaseSteps, pCandSteps),
      baseToolCalls: pBaseTools,
      candToolCalls: pCandTools,
      toolCallsPct: pctChange(pBaseTools, pCandTools),
      baseDurationMs: pBaseDur,
      candDurationMs: pCandDur,
      durationPct: pctChange(pBaseDur, pCandDur),
      passes,
      runs,
      regressions,
      fixes,
      baseCreditsCny: pBaseCredits,
      candCreditsCny: pCandCredits,
      creditsPct: pctChange(pBaseCredits, pCandCredits),
      creditsSavedCny: pBaseCredits - pCandCredits,
      buckets: {
        input: { base: pBaseIn, cand: pCandIn, pct: pctChange(pBaseIn, pCandIn) },
        output: { base: pBaseOut, cand: pCandOut, pct: pctChange(pBaseOut, pCandOut) },
        cacheRead: { base: pBaseCache, cand: pCandCache, pct: pctChange(pBaseCache, pCandCache) },
      },
    };
  });

  // Aggregate per-tool call counts across scoped tasks (matching dsh-ops/bench/compare.mjs).
  const toolTotals = new Map<string, { base: number; cands: number[] }>();
  for (const row of rows) {
    const baseCounts = row.baseTask?.toolCallsByName ?? {};
    for (const [name, value] of Object.entries(baseCounts)) {
      if (!value) continue;
      const entry = toolTotals.get(name) ?? {
        base: 0,
        cands: labeledCandidates.map(() => 0),
      };
      entry.base += value;
      toolTotals.set(name, entry);
    }
    row.candCells.forEach((cell, idx) => {
      const candCounts = cell.task?.toolCallsByName ?? {};
      for (const [name, value] of Object.entries(candCounts)) {
        if (!value) continue;
        const entry = toolTotals.get(name) ?? {
          base: 0,
          cands: labeledCandidates.map(() => 0),
        };
        entry.cands[idx] += value;
        toolTotals.set(name, entry);
      }
    });
  }

  const toolRows: MultiToolRow[] = Array.from(toolTotals.entries())
    .map(([tool, totals]) => ({
      tool,
      isOps: tool.startsWith("ops"),
      baseTotal: totals.base,
      candTotals: totals.cands,
      perTask: rows.map((row) => ({
        taskId: row.taskId,
        base: row.baseTask?.toolCallsByName?.[tool] ?? 0,
        cands: row.candCells.map((cell) => cell.task?.toolCallsByName?.[tool] ?? 0),
      })),
    }))
    .sort((left, right) => {
      const opsDiff = Number(right.isOps) - Number(left.isOps);
      if (opsDiff !== 0) return opsDiff;
      const rightMax = Math.max(0, ...right.candTotals);
      const leftMax = Math.max(0, ...left.candTotals);
      if (rightMax !== leftMax) return rightMax - leftMax;
      return left.tool.localeCompare(right.tool);
    });

  return {
    base,
    baseLabel,
    candidates: labeledCandidates,
    onlyCommon,
    commonCount: commonTaskIds.length,
    totalUnionCount: allTaskIds.length,
    configRows,
    rows,
    toolRows,
    baseTotals: {
      tokens: baseTokens,
      steps: baseSteps,
      toolCalls: baseToolCalls,
      durationMs: baseDurationMs,
      passes: basePasses,
      runs: baseRuns,
      creditsCny: baseCreditsCny,
      buckets: {
        input: baseInput,
        output: baseOutput,
        cacheRead: baseCache,
      },
    },
    candidateTotals,
  };
}

/**
 * Formats a single- or multi-candidate paired report in the `dsh-ops` Markdown structure,
 * using actual linked preset names as headers.
 */
export function formatMultiReportMarkdown(report: MultiPairedReport): string {
  const lines: string[] = [
    "# DSH-OPS Benchmark Report",
    "",
    `Baseline: ${report.baseLabel} [${runSuiteTag(report.base.run).label}] (${report.base.run.id.slice(0, 8)} · ${report.base.run.model ?? "model-unknown"})`,
    ...report.candidates.map(
      (cand) =>
        `Candidate: ${cand.label} [${runSuiteTag(cand.detail.run).label}] (${cand.detail.run.id.slice(0, 8)} · ${cand.detail.run.model ?? "model-unknown"})`,
    ),
    `Scope: ${report.onlyCommon ? `common tasks only (${report.commonCount}/${report.totalUnionCount})` : `all tasks (${report.rows.length}, paired ${report.commonCount})`}`,
    "",
  ];

  const envDiffs = report.configRows.filter((row) => row.differs);
  if (envDiffs.length > 0) {
    const headers = [report.baseLabel, ...report.candidates.map((c) => c.label)];
    lines.push("## Environment diff", "");
    lines.push(`| field | ${headers.join(" | ")} |`);
    lines.push(`| --- | ${headers.map(() => "---").join(" | ")} |`);
    for (const row of envDiffs) {
      lines.push(`| ${row.label} | ${row.values.join(" | ")} |`);
    }
    lines.push("");
  }

  const candCell = (value: number | null, pct: number | null) =>
    `${formatGroupedNumber(value)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;
  const arrowCell = (baseValue: number | null, candValue: number | null, pct: number | null) =>
    `${formatGroupedNumber(baseValue)} → ${formatGroupedNumber(candValue)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;
  const timeCell = (baseMs: number | null, candMs: number | null, pct: number | null) =>
    `${formatSecondsOneDecimal(baseMs)} → ${formatSecondsOneDecimal(candMs)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;
  const passCell = (basePass: PairedPassCount | null, candPass: PairedPassCount | null) => {
    const left = basePass ? `${basePass.passed}/${basePass.attempts}` : "—";
    const right = candPass ? `${candPass.passed}/${candPass.attempts}` : "—";
    return `${left}→${right}`;
  };

  report.candidates.forEach((cand, idx) => {
    const totals = report.candidateTotals[idx];
    const sectionSuffix = report.candidates.length > 1 ? ` · ${report.baseLabel} vs ${cand.label}` : "";
    lines.push(
      `## Per-task pairs${sectionSuffix}`,
      "",
      `| task | ${report.baseLabel} | ${cand.label} (Δ%) | steps: base→cand (Δ%) | tool calls: base→cand (Δ%) | time: base→cand (Δ%) | pass |`,
      "| --- | --- | --- | --- | --- | --- | --- |",
    );

    for (const row of report.rows) {
      const cell = row.candCells[idx];
      const inBase = row.baseTask !== null;
      const inCand = cell.task !== null;
      if (!inBase && !inCand) continue;
      const name = inBase && inCand ? row.taskId : `${row.taskId} ${inBase ? "(仅基准)" : `(仅 ${cand.label})`}`;
      lines.push(
        `| ${name} | ${formatGroupedNumber(row.baseTokens)} | ${candCell(cell.tokens, cell.tokensPct)} | ${arrowCell(row.baseSteps, cell.steps, cell.stepsPct)} | ${arrowCell(row.baseToolCalls, cell.toolCalls, cell.toolCallsPct)} | ${timeCell(row.baseDurationMs, cell.durationMs, cell.durationPct)} | ${passCell(row.basePass, cell.pass)} |`,
      );
    }

    lines.push(
      `| **TOTAL** | ${formatGroupedNumber(totals.baseTokens)} | ${candCell(totals.candTokens, totals.tokensPct)} | ${arrowCell(totals.baseSteps, totals.candSteps, totals.stepsPct)} | ${arrowCell(totals.baseToolCalls, totals.candToolCalls, totals.toolCallsPct)} | ${timeCell(totals.baseDurationMs, totals.candDurationMs, totals.durationPct)} | ${report.baseTotals.passes}/${report.baseTotals.runs}→${totals.passes}/${totals.runs} |`,
      "",
    );

    if (report.toolRows.length > 0) {
      const taskHeaders = report.rows
        .filter((row) => row.baseTask !== null || row.candCells[idx].task !== null)
        .map((row) => row.taskId);
      const colorTool = (isOps: boolean, baseCount: number, candCount: number) => {
        if (candCount === baseCount) return formatGroupedNumber(candCount);
        const good = isOps ? candCount > baseCount : candCount < baseCount;
        return `<span style="color:${good ? REPORT_GREEN : REPORT_RED}">${formatGroupedNumber(candCount)}</span>`;
      };
      lines.push(
        `## Tool calls${sectionSuffix}`,
        "",
        `| tool | ${report.baseLabel} | ${cand.label} | ${taskHeaders.join(" | ")} |`,
        `| --- | --- | --- | ${taskHeaders.map(() => "---").join(" | ")} |`,
      );
      for (const toolRow of report.toolRows) {
        const candTotal = toolRow.candTotals[idx] ?? 0;
        const perTaskCells = report.rows
          .map((row, rowIdx) => ({ row, taskCell: toolRow.perTask[rowIdx] }))
          .filter(({ row }) => row.baseTask !== null || row.candCells[idx].task !== null)
          .map(({ taskCell }) => {
            const cVal = taskCell.cands[idx] ?? 0;
            if (taskCell.base === 0 && cVal === 0) return "—";
            return `${formatGroupedNumber(taskCell.base)} → ${colorTool(toolRow.isOps, taskCell.base, cVal)}`;
          });
        lines.push(
          `| ${toolRow.tool} | ${formatGroupedNumber(toolRow.baseTotal)} | ${colorTool(toolRow.isOps, toolRow.baseTotal, candTotal)} | ${perTaskCells.join(" | ")} |`,
        );
      }
      lines.push("");
    }

    lines.push(
      `## Per-task bucket detail${sectionSuffix}`,
      "",
      `| task | input: ${report.baseLabel}→${cand.label} (Δ%) | output: ${report.baseLabel}→${cand.label} (Δ%) | cache read: ${report.baseLabel}→${cand.label} (Δ%) | credits (DeepSeek-Flash 闲时 ¥) |`,
      "| --- | --- | --- | --- | --- |",
    );

    const creditsCell = (baseCny: number | null, candCny: number | null, pct: number | null) =>
      `${formatCreditsCny(baseCny)} → ${formatCreditsCny(candCny)}${pct !== null ? ` (${formatSignedPctHtml(pct)})` : ""}`;

    for (const row of report.rows) {
      const cell = row.candCells[idx];
      if (!row.baseTask && !cell.task) continue;
      lines.push(
        `| ${row.taskId} | ${arrowCell(cell.buckets.input.base, cell.buckets.input.cand, cell.buckets.input.pct)} | ${arrowCell(cell.buckets.output.base, cell.buckets.output.cand, cell.buckets.output.pct)} | ${arrowCell(cell.buckets.cacheRead.base, cell.buckets.cacheRead.cand, cell.buckets.cacheRead.pct)} | ${creditsCell(row.baseCreditsCny, cell.creditsCny, cell.creditsPct)} |`,
      );
    }

    lines.push(
      `| **TOTAL** | ${arrowCell(totals.buckets.input.base, totals.buckets.input.cand, totals.buckets.input.pct)} | ${arrowCell(totals.buckets.output.base, totals.buckets.output.cand, totals.buckets.output.pct)} | ${arrowCell(totals.buckets.cacheRead.base, totals.buckets.cacheRead.cand, totals.buckets.cacheRead.pct)} | ${creditsCell(totals.baseCreditsCny, totals.candCreditsCny, totals.creditsPct)} |`,
      "",
    );
  });

  return lines.join("\n").trimEnd();
}
