import { useEffect, useMemo, useState } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchmarkArtifactReadRes,
  BenchmarkCheck,
  BenchmarkRun,
  BenchmarkRunDetail,
} from "@app/shared";
import {
  buildRunComparison,
  formatComparisonMarkdown,
  type CompareChangeKind,
  type MetricDelta,
  type TaskCompareRow,
} from "./compareRuns";

interface RunCompareViewProps {
  platform: Platform;
  runs: BenchmarkRun[];
  compareIds: string[];
  onSetBaseline: (runId: string) => void;
  onRemoveRun: (runId: string) => void;
  onQuickSelectRecent: () => void;
  onClearCompare: () => void;
}

type MatrixFilter = "all" | "regression" | "fixed" | "bigShift";

interface TranscriptEntry {
  loading: boolean;
  text: string | null;
  truncated: boolean;
  error: string | null;
}

const CHANGE_BADGES: Record<CompareChangeKind, { label: string; className: string }> = {
  regression: { label: "回归", className: "is-regression" },
  fixed: { label: "修复", className: "is-fixed" },
  "same-pass": { label: "均通过", className: "is-same-pass" },
  "same-fail": { label: "均失败", className: "is-same-fail" },
  partial: { label: "仅对比项", className: "is-partial" },
};

function formatDuration(ms: number | null): string {
  if (ms === null || ms <= 0) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function formatTokens(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
}

function formatPercent(value: number | null): string {
  if (value === null) return "—";
  return `${Math.round(value * 100)}%`;
}

function renderDeltaBadge(
  delta: MetricDelta | null,
  mode: "higher-better" | "lower-better",
  isPercentPoint = false,
) {
  if (!delta) return null;
  if (isPercentPoint) {
    const pp = Math.round(delta.diff * 100);
    if (pp === 0) return <span className="compare-delta is-neutral">0pp</span>;
    const better = mode === "higher-better" ? pp > 0 : pp < 0;
    return (
      <span className={`compare-delta ${better ? "is-better" : "is-worse"}`}>
        {pp > 0 ? "+" : ""}
        {pp}pp
      </span>
    );
  }
  if (delta.ratio === null) {
    if (delta.diff === 0) return null;
    return (
      <span className="compare-delta is-neutral">
        {delta.diff > 0 ? "+" : ""}
        {delta.diff}
      </span>
    );
  }
  const pct = Math.round(delta.ratio * 100);
  if (pct === 0) return <span className="compare-delta is-neutral">0%</span>;
  const better = mode === "higher-better" ? pct > 0 : pct < 0;
  return (
    <span className={`compare-delta ${better ? "is-better" : "is-worse"}`}>
      {pct > 0 ? "+" : ""}
      {pct}%
    </span>
  );
}

function checkKey(check: BenchmarkCheck): string {
  return check.path ? `${check.type} ${check.path}` : check.type;
}

export function RunCompareView({
  platform,
  runs,
  compareIds,
  onSetBaseline,
  onRemoveRun,
  onQuickSelectRecent,
  onClearCompare,
}: RunCompareViewProps) {
  const [detailCache, setDetailCache] = useState<Record<string, BenchmarkRunDetail>>({});
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [onlyCommon, setOnlyCommon] = useState(false);
  const [showAllConfig, setShowAllConfig] = useState(false);
  const [filter, setFilter] = useState<MatrixFilter>("all");
  const [drilldownTaskId, setDrilldownTaskId] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);
  const [transcripts, setTranscripts] = useState<Record<string, TranscriptEntry>>({});

  useEffect(() => {
    if (!copiedReport) return;
    const timer = setTimeout(() => setCopiedReport(false), 2000);
    return () => clearTimeout(timer);
  }, [copiedReport]);

  useEffect(() => {
    const runStatusMap = new Map(runs.map((run) => [run.id, run.status]));
    const missingIds = compareIds.filter((id) => {
      const cached = detailCache[id];
      if (!cached) return true;
      const latestStatus = runStatusMap.get(id);
      return latestStatus !== undefined && cached.run.status !== latestStatus;
    });

    if (missingIds.length === 0) return;

    let active = true;
    setLoadingDetails(true);
    setLoadError(null);

    Promise.all(
      missingIds.map((runId) =>
        platform.rpc<BenchmarkRunDetail>("benchmark_run_get", { runId }),
      ),
    )
      .then((fetched) => {
        if (!active) return;
        setDetailCache((prev) => {
          const next = { ...prev };
          for (const item of fetched) {
            next[item.run.id] = item;
          }
          return next;
        });
      })
      .catch((error) => {
        if (active) setLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (active) setLoadingDetails(false);
      });

    return () => {
      active = false;
    };
  }, [compareIds, detailCache, platform, runs]);

  const orderedDetails = useMemo(
    () =>
      compareIds
        .map((id) => detailCache[id])
        .filter((detail): detail is BenchmarkRunDetail => detail !== undefined),
    [compareIds, detailCache],
  );

  const comparison = useMemo(
    () => buildRunComparison(orderedDetails, { onlyCommon }),
    [orderedDetails, onlyCommon],
  );

  const visibleConfigRows = useMemo(
    () =>
      showAllConfig
        ? comparison.configRows
        : comparison.configRows.filter((row) => row.differs),
    [comparison.configRows, showAllConfig],
  );

  const filteredRows = useMemo(() => {
    switch (filter) {
      case "regression":
        return comparison.rows.filter((row) => row.changeKind === "regression");
      case "fixed":
        return comparison.rows.filter((row) => row.changeKind === "fixed");
      case "bigShift":
        return comparison.rows.filter((row) => row.hasBigMetricShift);
      default:
        return comparison.rows;
    }
  }, [comparison.rows, filter]);

  const drilldownRow: TaskCompareRow | null = useMemo(
    () => comparison.rows.find((row) => row.taskId === drilldownTaskId) ?? null,
    [comparison.rows, drilldownTaskId],
  );

  const alignedCheckKeys = useMemo(() => {
    if (!drilldownRow) return [];
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const cell of drilldownRow.cells) {
      if (!cell) continue;
      for (const check of cell.task.verify.checks) {
        const key = checkKey(check);
        if (!seen.has(key)) {
          seen.add(key);
          keys.push(key);
        }
      }
    }
    return keys;
  }, [drilldownRow]);

  useEffect(() => {
    setTranscripts({});
  }, [drilldownTaskId, compareIds]);

  async function copyMarkdownReport() {
    const markdown = formatComparisonMarkdown(comparison, onlyCommon);
    try {
      await navigator.clipboard.writeText(markdown);
      setCopiedReport(true);
    } catch {
      setLoadError("复制到剪贴板失败，请检查桌面剪贴板权限");
    }
  }

  async function loadAllTranscripts(row: TaskCompareRow) {
    const targets = row.cells
      .map((cell, index) => ({
        runId: comparison.details[index]?.run.id ?? "",
        task: cell?.task ?? null,
      }))
      .filter((item): item is { runId: string; task: NonNullable<typeof item.task> } =>
        item.runId !== "" && item.task !== null && item.task.transcriptPath !== "",
      );

    if (targets.length === 0) return;

    setTranscripts((prev) => {
      const next = { ...prev };
      for (const target of targets) {
        next[target.runId] = { loading: true, text: null, truncated: false, error: null };
      }
      return next;
    });

    await Promise.all(
      targets.map(async ({ runId, task }) => {
        try {
          const result = await platform.rpc<BenchmarkArtifactReadRes>("benchmark_artifact_read", {
            runId,
            taskId: task.taskId,
            kind: "transcript",
            path: null,
            maxBytes: null,
          });
          setTranscripts((prev) => ({
            ...prev,
            [runId]: {
              loading: false,
              text: result.text,
              truncated: result.truncated,
              error: null,
            },
          }));
        } catch (error) {
          setTranscripts((prev) => ({
            ...prev,
            [runId]: {
              loading: false,
              text: null,
              truncated: false,
              error: error instanceof Error ? error.message : String(error),
            },
          }));
        }
      }),
    );
  }

  if (compareIds.length < 2) {
    return (
      <div className="check-card bench-card compare-empty-card">
        <header className="check-card-header">
          <div>
            <h3>多运行结果对比</h3>
            <p className="check-card-subtitle">
              从左侧「运行历史」勾选 2～4 条记录，即可对比变量差异、通过率、耗时、Token 与回归明细
            </p>
          </div>
          {runs.length >= 2 ? (
            <button type="button" className="primary-button" onClick={onQuickSelectRecent}>
              对比最近 2 条
            </button>
          ) : null}
        </header>
        <p className="bench-empty">
          {runs.length < 2
            ? "至少需要 2 条运行记录才能开启对比。"
            : `当前已选 ${compareIds.length} 条；请再从左侧选择至少 ${2 - compareIds.length} 条记录。`}
        </p>
      </div>
    );
  }

  return (
    <div className="compare-panel">
      <div className="check-card bench-card compare-toolbar">
        <div className="compare-toolbar-left">
          <strong>已选 {orderedDetails.length} / 4 条对比</strong>
          <label className="bench-checkbox">
            <input
              type="checkbox"
              checked={onlyCommon}
              onChange={(event) => setOnlyCommon(event.target.checked)}
            />
            <span>
              仅看共同任务交集（{comparison.counts.common}/{comparison.allTaskIds.length}）
            </span>
          </label>
        </div>
        <div className="bench-inline-actions">
          <button
            type="button"
            className="ghost-button"
            onClick={() => void copyMarkdownReport()}
            disabled={orderedDetails.length < 2}
          >
            {copiedReport ? "已复制 Markdown" : "复制 Markdown 报告"}
          </button>
          <button type="button" className="ghost-button" onClick={onClearCompare}>
            清空选择
          </button>
        </div>
      </div>

      {loadingDetails ? <p className="bench-empty">正在加载选中运行的任务明细…</p> : null}
      {loadError ? <p className="bench-error">{loadError}</p> : null}

      {orderedDetails.length >= 2 ? (
        <>
          <section className="check-card bench-card" aria-label="配置与变量差异">
            <header className="check-card-header">
              <div>
                <h3>变量与配置差异</h3>
                <p className="check-card-subtitle">第 1 列为 Baseline 基线，其余为对比项；可一键切换基线</p>
              </div>
              <button
                type="button"
                className="ghost-button"
                onClick={() => setShowAllConfig((prev) => !prev)}
              >
                {showAllConfig ? "仅看差异项" : "显示全部配置"}
              </button>
            </header>

            <div className="compare-table-wrap">
              <table className="compare-config-table">
                <thead>
                  <tr>
                    <th>维度</th>
                    {comparison.aggregates.map((agg, index) => (
                      <th key={agg.run.id}>
                        <div className="compare-col-head">
                          <span>{agg.label}</span>
                          <div className="compare-col-actions">
                            {index === 0 ? (
                              <span className="compare-baseline-pill">基线</span>
                            ) : (
                              <button
                                type="button"
                                className="ghost-button compare-mini-btn"
                                onClick={() => onSetBaseline(agg.run.id)}
                              >
                                设为基线
                              </button>
                            )}
                            <button
                              type="button"
                              className="ghost-button compare-mini-btn"
                              onClick={() => onRemoveRun(agg.run.id)}
                            >
                              移除
                            </button>
                          </div>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleConfigRows.map((row) => (
                    <tr key={row.key} className={row.differs ? "is-diff" : ""}>
                      <th>{row.label}</th>
                      {row.values.map((val, idx) => (
                        <td key={`${row.key}-${idx}`}>
                          <code>{val}</code>
                        </td>
                      ))}
                    </tr>
                  ))}
                  {visibleConfigRows.length === 0 ? (
                    <tr>
                      <td colSpan={comparison.aggregates.length + 1} className="compare-empty-cell">
                        所选记录的 Model / Preset / DSH 版本 / 插件 SHA 完全一致
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>

          <section className="compare-kpi-grid" aria-label="总体指标对比">
            {comparison.aggregates.map((agg) => (
              <article
                key={agg.run.id}
                className={agg.isBaseline ? "check-card compare-kpi-card is-baseline" : "check-card compare-kpi-card"}
              >
                <header className="compare-kpi-head">
                  <strong>{agg.label}</strong>
                  <code>{agg.run.id.slice(0, 8)}</code>
                </header>
                <div className="compare-kpi-rows">
                  <div className="compare-kpi-row">
                    <span>通过率</span>
                    <div className="compare-kpi-val">
                      <strong>
                        {agg.passed}/{agg.taskCount} ({formatPercent(agg.passRate)})
                      </strong>
                      {renderDeltaBadge(agg.deltas?.passRate ?? null, "higher-better", true)}
                    </div>
                  </div>
                  <div className="compare-kpi-row">
                    <span>总耗时</span>
                    <div className="compare-kpi-val">
                      <strong>{formatDuration(agg.totalElapsedMs)}</strong>
                      {renderDeltaBadge(agg.deltas?.elapsedMs ?? null, "lower-better")}
                    </div>
                  </div>
                  <div className="compare-kpi-row">
                    <span>总 Token（缓存命中 {formatPercent(agg.cacheHitRate)}）</span>
                    <div className="compare-kpi-val">
                      <strong>{formatTokens(agg.totalTokens)}</strong>
                      {renderDeltaBadge(agg.deltas?.totalTokens ?? null, "lower-better")}
                    </div>
                  </div>
                  <div className="compare-kpi-row">
                    <span>步数 / 工具调用</span>
                    <div className="compare-kpi-val">
                      <strong>
                        {agg.totalSteps} / {agg.totalToolCalls}
                      </strong>
                      {renderDeltaBadge(agg.deltas?.steps ?? null, "lower-better")}
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </section>

          <section className="check-card bench-card" aria-label="任务对齐矩阵">
            <header className="check-card-header">
              <div>
                <h3>任务对齐矩阵</h3>
                <p className="check-card-subtitle">点击任意任务行可展开 Verify 检查项与 Transcript 并排下钻</p>
              </div>
              <div className="compare-filters" role="group" aria-label="任务变化筛选">
                <button
                  type="button"
                  className={filter === "all" ? "compare-filter-btn is-active" : "compare-filter-btn"}
                  onClick={() => setFilter("all")}
                >
                  全部 ({comparison.counts.total})
                </button>
                <button
                  type="button"
                  className={filter === "regression" ? "compare-filter-btn is-active" : "compare-filter-btn"}
                  onClick={() => setFilter("regression")}
                >
                  回归 ({comparison.counts.regression})
                </button>
                <button
                  type="button"
                  className={filter === "fixed" ? "compare-filter-btn is-active" : "compare-filter-btn"}
                  onClick={() => setFilter("fixed")}
                >
                  修复 ({comparison.counts.fixed})
                </button>
                <button
                  type="button"
                  className={filter === "bigShift" ? "compare-filter-btn is-active" : "compare-filter-btn"}
                  onClick={() => setFilter("bigShift")}
                >
                  波动 ≥20% ({comparison.counts.bigShift})
                </button>
              </div>
            </header>

            <div className="compare-table-wrap">
              <table className="compare-matrix">
                <thead>
                  <tr>
                    <th>任务</th>
                    {comparison.aggregates.map((agg) => (
                      <th key={agg.run.id}>{agg.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => {
                    const badge = CHANGE_BADGES[row.changeKind];
                    const isSelected = drilldownTaskId === row.taskId;
                    return (
                      <tr
                        key={row.taskId}
                        className={[
                          "compare-row",
                          row.changeKind === "regression" ? "is-regression" : "",
                          row.changeKind === "fixed" ? "is-fixed" : "",
                          isSelected ? "is-selected" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() =>
                          setDrilldownTaskId((prev) => (prev === row.taskId ? null : row.taskId))
                        }
                      >
                        <td className="compare-task-cell">
                          <div className="compare-task-title-line">
                            <code>{row.taskId}</code>
                            <span className={`compare-change-pill ${badge.className}`}>{badge.label}</span>
                            {row.fixtureDiffers ? (
                              <span className="compare-warn-pill" title="该任务在不同运行中的 fixtureSha256 不一致">
                                Fixture 变更
                              </span>
                            ) : null}
                            {!row.isCommon ? (
                              <span className="compare-muted-pill">非交集</span>
                            ) : null}
                          </div>
                          <span className="compare-task-subtitle" title={row.title}>
                            {row.title}
                          </span>
                        </td>
                        {row.cells.map((cell, idx) => (
                          <td key={`${row.taskId}-${idx}`} className="compare-metric-cell">
                            {cell ? (
                              <div className="compare-cell-stack">
                                <div className="compare-cell-top">
                                  <span
                                    className={`bench-status ${cell.task.cancelled ? "is-cancelled" : cell.task.ok ? "is-completed" : "is-failed"}`}
                                  >
                                    {cell.task.cancelled ? "CANCEL" : cell.task.ok ? "PASS" : "FAIL"}
                                  </span>
                                  {cell.task.attempts.length > 1 ? (
                                    <span className="compare-attempt-tag">
                                      {cell.task.passedCount}/{cell.task.attempts.length}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="compare-cell-stats">
                                  <span>
                                    {formatDuration(cell.task.elapsedMs)}
                                    {renderDeltaBadge(cell.elapsedDelta, "lower-better")}
                                  </span>
                                  <span>
                                    {formatTokens(cell.task.totalTokens)} tok
                                    {renderDeltaBadge(cell.tokensDelta, "lower-better")}
                                  </span>
                                  <span>{cell.task.steps} 步 / {cell.task.toolCalls} 调用</span>
                                </div>
                              </div>
                            ) : (
                              <span className="settings-muted">未包含</span>
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={comparison.aggregates.length + 1} className="compare-empty-cell">
                        当前筛选条件下没有匹配的任务
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>

          {drilldownRow ? (
            <section className="check-card bench-card compare-drilldown" aria-label="单任务下钻对比">
              <header className="check-card-header">
                <div>
                  <h3>
                    任务下钻 · <code>{drilldownRow.taskId}</code>
                  </h3>
                  <p className="check-card-subtitle">{drilldownRow.title}</p>
                </div>
                <div className="bench-inline-actions">
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => void loadAllTranscripts(drilldownRow)}
                  >
                    并排预览 Transcript
                  </button>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => setDrilldownTaskId(null)}
                  >
                    收起
                  </button>
                </div>
              </header>

              <div className="compare-table-wrap">
                <table className="compare-config-table">
                  <thead>
                    <tr>
                      <th>明细指标 / 检查项</th>
                      {comparison.aggregates.map((agg) => (
                        <th key={agg.run.id}>{agg.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th>轮次 / 步数 / 工具调用</th>
                      {drilldownRow.cells.map((cell, idx) => (
                        <td key={`res-${idx}`}>
                          {cell
                            ? `${cell.task.turns} 轮 / ${cell.task.steps} 步 / ${cell.task.toolCalls} 次`
                            : "—"}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th>Input / Output / Cache</th>
                      {drilldownRow.cells.map((cell, idx) => (
                        <td key={`tok-${idx}`}>
                          {cell
                            ? `${formatTokens(cell.task.inputTokens)} / ${formatTokens(cell.task.outputTokens)} / ${formatTokens(cell.task.cacheReadTokens)}`
                            : "—"}
                        </td>
                      ))}
                    </tr>
                    {alignedCheckKeys.map((key) => (
                      <tr key={key}>
                        <th>
                          <code>{key}</code>
                        </th>
                        {drilldownRow.cells.map((cell, idx) => {
                          if (!cell) return <td key={`${key}-${idx}`}>—</td>;
                          const matched = cell.task.verify.checks.find((c) => checkKey(c) === key);
                          if (!matched) return <td key={`${key}-${idx}`}>—</td>;
                          return (
                            <td key={`${key}-${idx}`}>
                              <span className={matched.passed ? "compare-check-ok" : "compare-check-fail"}>
                                {matched.passed ? "✓" : "✗"} {matched.detail}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {Object.keys(transcripts).length > 0 ? (
                <div className="compare-transcript-grid">
                  {comparison.aggregates.map((agg) => {
                    const entry = transcripts[agg.run.id];
                    if (!entry) return null;
                    return (
                      <div key={agg.run.id} className="compare-transcript-pane">
                        <header>
                          <strong>{agg.label}</strong>
                        </header>
                        {entry.loading ? <p className="bench-empty">加载中…</p> : null}
                        {entry.error ? <p className="bench-error">{entry.error}</p> : null}
                        {entry.text !== null ? (
                          <pre>
                            {entry.text}
                            {entry.truncated ? "\n…（已截断）" : ""}
                          </pre>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
