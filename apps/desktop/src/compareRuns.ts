import type { BenchmarkRun, BenchmarkRunDetail, BenchmarkTask } from "@app/shared";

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
