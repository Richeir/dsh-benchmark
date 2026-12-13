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
