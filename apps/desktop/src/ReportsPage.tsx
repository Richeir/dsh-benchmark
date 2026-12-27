import { useCallback, useEffect, useMemo, useState } from "react";
import { RpcError, type Platform } from "@app/platform";
import type {
  BenchmarkRun,
  BenchmarkRunDetail,
  TestPreset,
} from "@app/shared";
import {
  buildMultiPairedReport,
  formatCreditsCny,
  formatMultiReportMarkdown,
  reportFileName,
  type CompareChangeKind,
  type PairedPassCount,
} from "./compareRuns";
import {
  collectBaselineNames,
  isBaselineRun,
  runPluginTags,
  runPresetDisplayName,
  runSuiteTag,
  type RunSuiteId,
} from "./presetHelpers";

interface ReportsPageProps {
  platform: Platform;
  active?: boolean;
}

type PickerMode = null | "base" | "cand";

const MINUS_SIGN = "\u2212";

const CHANGE_BADGES: Record<CompareChangeKind, { label: string; className: string }> = {
  regression: { label: "回归", className: "is-regression" },
  fixed: { label: "修复", className: "is-fixed" },
  "same-pass": { label: "均通过", className: "is-same-pass" },
  "same-fail": { label: "均失败", className: "is-same-fail" },
  partial: { label: "未配对", className: "is-partial" },
};

function formatGrouped(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return Math.round(value).toLocaleString("en-US");
}

function formatSeconds(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTimeShort(value: string | null): string {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleString();
}

function formatPassSingle(pass: PairedPassCount | null): string {
  if (!pass) return "—";
  return `${pass.passed}/${pass.attempts}`;
}

function formatPassPair(basePass: PairedPassCount | null, candPass: PairedPassCount | null): string {
  return `${formatPassSingle(basePass)} → ${formatPassSingle(candPass)}`;
}

function renderSignedPct(pct: number | null) {
  if (pct === null || !Number.isFinite(pct)) return null;
  const sign = pct > 0 ? "+" : pct < 0 ? MINUS_SIGN : "";
  const className = pct > 0 ? "report-delta is-bad" : "report-delta is-good";
  return (
    <span className={className}>
      ({sign}
      {Math.abs(pct).toFixed(1)}%)
    </span>
  );
}

function renderToolAdoptionCount(isOps: boolean, baseCount: number, candCount: number) {
  if (candCount === baseCount) return <span>{formatGrouped(candCount)}</span>;
  const good = isOps ? candCount > baseCount : candCount < baseCount;
  return (
    <span className={good ? "report-delta is-good" : "report-delta is-bad"}>
      {formatGrouped(candCount)}
    </span>
  );
}

export function ReportsPage({ platform, active = true }: ReportsPageProps) {
  const enabled = platform.capabilities.benchmark;

  const [runs, setRuns] = useState<BenchmarkRun[]>([]);
  const [presets, setPresets] = useState<TestPreset[]>([]);
  const [baseId, setBaseId] = useState<string>("");
  const [candIds, setCandIds] = useState<string[]>([]);
  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [suiteFilter, setSuiteFilter] = useState<"all" | RunSuiteId>("all");
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [detailCache, setDetailCache] = useState<Record<string, BenchmarkRunDetail>>({});
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const baselineNames = useMemo(() => collectBaselineNames(presets), [presets]);
  const baselineRuns = useMemo(
    () =>
      runs.filter(
        (run) =>
          isBaselineRun(run, baselineNames) &&
          (suiteFilter === "all" || runSuiteTag(run).id === suiteFilter),
      ),
    [runs, baselineNames, suiteFilter],
  );
  const candidatePoolRuns = useMemo(
    () =>
      runs
        .filter(
          (run) =>
            run.id !== baseId &&
            (suiteFilter === "all" || runSuiteTag(run).id === suiteFilter),
        )
        .sort((a, b) => {
          const aBase = isBaselineRun(a, baselineNames) ? 1 : 0;
          const bBase = isBaselineRun(b, baselineNames) ? 1 : 0;
          return aBase - bBase;
        }),
    [runs, baseId, baselineNames, suiteFilter],
  );

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!exportNotice) return;
    const timer = setTimeout(() => setExportNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [exportNotice]);

  useEffect(() => {
    if (!pickerMode) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setPickerMode(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pickerMode]);

  const loadRunsAndPresets = useCallback(async () => {
    if (!enabled) return;
    setLoadingList(true);
    setListError(null);
    try {
      const [runList, presetList] = await Promise.all([
        platform.rpc<BenchmarkRun[]>("benchmark_run_list"),
        platform.rpc<TestPreset[]>("test_preset_list").catch(() => [] as TestPreset[]),
      ]);
      setRuns(runList);
      setPresets(presetList);

      const baseNames = collectBaselineNames(presetList);
      const validIds = new Set(runList.map((r) => r.id));
      const basePool = runList.filter((r) => isBaselineRun(r, baseNames));

      let resolvedBase = "";
      setBaseId((prev) => {
        if (prev && validIds.has(prev) && basePool.some((r) => r.id === prev)) {
          resolvedBase = prev;
          return prev;
        }
        resolvedBase = basePool[0]?.id ?? "";
        return resolvedBase;
      });

      setCandIds((prev) => {
        const kept = prev.filter((id) => validIds.has(id) && id !== resolvedBase);
        if (kept.length > 0) return kept;
        const nonBaseline = runList.filter(
          (r) => !isBaselineRun(r, baseNames) && r.id !== resolvedBase,
        );
        if (nonBaseline.length > 0) {
          return nonBaseline.slice(0, 2).map((r) => r.id);
        }
        return runList
          .filter((r) => r.id !== resolvedBase)
          .slice(0, 2)
          .map((r) => r.id);
      });
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingList(false);
    }
  }, [enabled, platform]);

  useEffect(() => {
    if (!enabled || !active) return;
    void loadRunsAndPresets();
  }, [enabled, active, loadRunsAndPresets]);

  useEffect(() => {
    if (!enabled || !baseId || candIds.length === 0) return;
    const statusById = new Map(runs.map((r) => [r.id, r.status]));
    const wanted = [baseId, ...candIds].filter((id) => {
      const cached = detailCache[id];
      if (!cached) return true;
      const latestStatus = statusById.get(id);
      return latestStatus !== undefined && cached.run.status !== latestStatus;
    });
    if (wanted.length === 0) return;

    let cancelled = false;
    setLoadingDetails(true);
    setDetailError(null);
    Promise.all(
      wanted.map((runId) => platform.rpc<BenchmarkRunDetail>("benchmark_run_get", { runId })),
    )
      .then((fetched) => {
        if (cancelled) return;
        setDetailCache((prev) => {
          const next = { ...prev };
          for (const item of fetched) next[item.run.id] = item;
          return next;
        });
      })
      .catch((error) => {
        if (!cancelled) setDetailError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setLoadingDetails(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, baseId, candIds, runs, detailCache, platform]);

  const baseRun = runs.find((r) => r.id === baseId) ?? null;
  const candRuns = useMemo(
    () =>
      candIds
        .map((id) => runs.find((r) => r.id === id))
        .filter((run): run is BenchmarkRun => run !== undefined),
    [candIds, runs],
  );

  const baseDetail = baseId ? (detailCache[baseId] ?? null) : null;
  const candDetails = useMemo(
    () =>
      candIds
        .map((id) => detailCache[id])
        .filter((detail): detail is BenchmarkRunDetail => detail !== undefined),
    [candIds, detailCache],
  );

  const canBuildReport = baseDetail !== null && candDetails.length > 0;
  const report = useMemo(() => {
    if (!canBuildReport || !baseDetail) return null;
    return buildMultiPairedReport(baseDetail, candDetails, { onlyCommon: false });
  }, [canBuildReport, baseDetail, candDetails]);

  function selectBaseRun(id: string) {
    setBaseId(id);
    setCandIds((prev) => prev.filter((item) => item !== id));
    setPickerMode(null);
  }

  function toggleCandidateRun(id: string) {
    if (id === baseId) return;
    setCandIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function removeCandidate(id: string) {
    setCandIds((prev) => prev.filter((item) => item !== id));
  }

  async function copyMarkdown() {
    if (!report) return;
    const md = formatMultiReportMarkdown(report);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
    } catch {
      setDetailError("复制到剪贴板失败，请检查桌面剪贴板权限");
    }
  }

  async function exportMarkdown() {
    if (!report || exporting) return;
    const md = formatMultiReportMarkdown(report);
    const defaultName = reportFileName();
    setExporting(true);
    setDetailError(null);
    setExportNotice(null);
    try {
      const savedPath = await platform.rpc<string | null>("save_text_file", {
        title: "导出测试报告 Markdown",
        defaultName,
        content: `${md}\n`,
      });
      if (savedPath) {
        setExportNotice(`已导出至：${savedPath}`);
      }
    } catch (error) {
      if (error instanceof RpcError && error.code === "unsupported") {
        const url = URL.createObjectURL(
          new Blob([md + "\n"], { type: "text/markdown;charset=utf-8" }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = defaultName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setExportNotice("已触发浏览器下载 Markdown 报告");
      } else {
        setDetailError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setExporting(false);
    }
  }

  if (!enabled) {
    return (
      <div className="settings-page">
        <header className="settings-header">
          <h2>测试报告</h2>
          <p>选择基准运行与多个对比预设，生成结构化配对报告并支持导出 Markdown。</p>
        </header>
        <section className="check-card">
          <p className="check-meta">
            浏览器预览不读取运行历史；请使用 Tauri 桌面宿主（<code>npm run tauri:dev</code>）。
          </p>
        </section>
      </div>
    );
  }

  return (
    <section className="bench-workbench">
      <header className="bench-header">
        <div className="settings-header">
          <h2>测试报告</h2>
          <p>通过弹窗选择「基准测试」作为 Base，再添加一个或多个预设运行作为对比维度，生成结构化报告与 Markdown。</p>
        </div>
        <div className="bench-inline-actions">
          <button
            type="button"
            className="ghost-button"
            onClick={() => void loadRunsAndPresets()}
            disabled={loadingList}
          >
            {loadingList ? "刷新中…" : "刷新"}
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={() => void copyMarkdown()}
            disabled={!report}
          >
            {copied ? "已复制 Markdown" : "复制 Markdown"}
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => void exportMarkdown()}
            disabled={!report || exporting}
          >
            {exporting ? "导出中…" : "导出 Markdown"}
          </button>
        </div>
      </header>

      <section className="check-card bench-card report-selector-bar" aria-label="选择报告对比对象">
        <div className="report-slots">
          <div className="report-slot">
            <span className="report-slot-label">基准运行（仅限基准测试）</span>
            <button
              type="button"
              className="report-slot-card is-baseline"
              onClick={() => setPickerMode("base")}
            >
              {baseRun ? (
                <div className="report-slot-body">
                  <div className="report-slot-head">
                    <span className={`suite-tag ${runSuiteTag(baseRun).className}`}>
                      {runSuiteTag(baseRun).label}
                    </span>
                    <span className="baseline-tag">基准测试</span>
                    <strong>{runPresetDisplayName(baseRun)}</strong>
                    <span className="report-slot-action">更换</span>
                  </div>
                  <div className="report-slot-meta">
                    <span>{baseRun.passed}/{baseRun.totalTasks} 通过</span>
                    <span>·</span>
                    <span>{baseRun.model ?? "模型未知"}</span>
                    <span>·</span>
                    <span className="mono">{baseRun.id.slice(0, 8)}</span>
                  </div>
                </div>
              ) : (
                <div className="report-slot-body">
                  <div className="report-slot-head">
                    <span className="baseline-tag">基准测试</span>
                    <strong>{baselineRuns.length > 0 ? "点击选择基准运行" : "暂无基准测试记录"}</strong>
                  </div>
                  <div className="report-slot-meta">
                    <span>仅显示使用「默认预设」或「默认 PTC」运行的记录</span>
                  </div>
                </div>
              )}
            </button>
          </div>

          <div className="report-slot report-slot-cands">
            <span className="report-slot-label">对比运行（已选 {candRuns.length} 项，支持多选）</span>
            <div className="report-cand-list">
              {candRuns.map((run) => (
                <div key={run.id} className="report-cand-chip">
                  <div className="report-cand-chip-text">
                    <div className="report-cand-chip-title">
                      <span className={`suite-tag ${runSuiteTag(run).className}`}>
                        {runSuiteTag(run).label}
                      </span>
                      {isBaselineRun(run, baselineNames) ? (
                        <span className="baseline-tag">基准测试</span>
                      ) : null}
                      {runPluginTags(run, presets).map((plugin) => (
                        <span key={plugin} className="plugin-tag">
                          {plugin}
                        </span>
                      ))}
                      <strong>{runPresetDisplayName(run)}</strong>
                    </div>
                    <span className="report-cand-chip-meta">
                      {run.passed}/{run.totalTasks} · {run.id.slice(0, 6)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="report-cand-remove"
                    onClick={() => removeCandidate(run.id)}
                    aria-label={`移除对比 ${runPresetDisplayName(run)}`}
                    title="移除"
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="report-add-btn"
                onClick={() => setPickerMode("cand")}
                disabled={candidatePoolRuns.length === 0}
              >
                <span aria-hidden="true">+</span>
                <span>添加对比</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {listError ? <p className="bench-error">{listError}</p> : null}
      {detailError ? <p className="bench-error">{detailError}</p> : null}
      {exportNotice ? (
        <div className="bench-notice" role="status">
          <span>{exportNotice}</span>
          <button
            type="button"
            className="bench-notice-dismiss"
            onClick={() => setExportNotice(null)}
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      ) : null}

      {baselineRuns.length === 0 ? (
        <section className="check-card bench-card">
          <p className="bench-empty">
            还没有「基准测试」运行记录。请先前往「性能测试」，选择带绿色「基准」标识的「默认预设」或「默认 PTC」运行一次。
          </p>
        </section>
      ) : !baseRun ? (
        <section className="check-card bench-card">
          <p className="bench-empty">请先点击上方「基准运行」选择一条基准测试记录。</p>
        </section>
      ) : candRuns.length === 0 ? (
        <section className="check-card bench-card">
          <p className="bench-empty">请点击上方「+ 添加对比」选择至少一条对比运行记录。</p>
        </section>
      ) : loadingDetails && !report ? (
        <section className="check-card bench-card">
          <p className="bench-empty">正在加载运行明细并生成报告…</p>
        </section>
      ) : report ? (
        <>
          <section className="report-summary-grid" aria-label="报告汇总指标">
            <article className="check-card report-summary-card is-baseline">
              <div className="report-summary-head">
                <span className="baseline-tag">基准测试</span>
                <strong className="report-summary-title">{report.baseLabel}</strong>
              </div>
              <div className="report-summary-stats">
                <div><span>通过</span><strong>{report.baseTotals.passes}/{report.baseTotals.runs}</strong></div>
                <div><span>总 Token</span><strong className="mono">{formatGrouped(report.baseTotals.tokens)}</strong></div>
                <div><span>总耗时</span><strong className="mono">{formatSeconds(report.baseTotals.durationMs)}</strong></div>
                <div><span>步数 / 调用</span><strong className="mono">{report.baseTotals.steps} / {report.baseTotals.toolCalls}</strong></div>
                <div><span>估算 Credits</span><strong className="mono">{formatCreditsCny(report.baseTotals.creditsCny)}</strong></div>
              </div>
            </article>

            {report.candidateTotals.map((totals) => (
              <article key={totals.label} className="check-card report-summary-card">
                <div className="report-summary-head">
                  <strong className="report-summary-title">{totals.label}</strong>
                  <span className="report-summary-sub">配对 {totals.pairedCount}</span>
                </div>
                <div className="report-summary-stats">
                  <div>
                    <span>通过</span>
                    <strong>
                      {totals.passes}/{totals.runs}
                      {totals.regressions > 0 ? <span className="report-mini-regress"> 回归{totals.regressions}</span> : null}
                      {totals.fixes > 0 ? <span className="report-mini-fix"> 修复{totals.fixes}</span> : null}
                    </strong>
                  </div>
                  <div>
                    <span>总 Token</span>
                    <strong className="mono">
                      {formatGrouped(totals.candTokens)} {renderSignedPct(totals.tokensPct)}
                    </strong>
                  </div>
                  <div>
                    <span>总耗时</span>
                    <strong className="mono">
                      {formatSeconds(totals.candDurationMs)} {renderSignedPct(totals.durationPct)}
                    </strong>
                  </div>
                  <div>
                    <span>步数 / 调用</span>
                    <strong className="mono">
                      {totals.candSteps} / {totals.candToolCalls} {renderSignedPct(totals.stepsPct)}
                    </strong>
                  </div>
                  <div>
                    <span>估算 Credits（闲时）</span>
                    <strong className="mono">
                      {formatCreditsCny(totals.candCreditsCny)} {renderSignedPct(totals.creditsPct)}
                      {totals.creditsSavedCny > 0 ? (
                        <span className="report-mini-fix"> 省 {formatCreditsCny(totals.creditsSavedCny)}</span>
                      ) : null}
                    </strong>
                  </div>
                </div>
              </article>
            ))}
          </section>

          <section className="check-card bench-card" aria-label="每任务配对">
            <header className="check-card-header">
              <div>
                <h3>Per-task pairs · 每任务配对</h3>
                <p className="check-card-subtitle">
                  展示基准与对比预设在各任务上的 Token、步数、工具调用、耗时与通过率
                </p>
              </div>
            </header>
            <div className="compare-table-wrap">
              {report.candidates.length === 1 ? (
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>task</th>
                      <th className="is-num">{report.baseLabel}</th>
                      <th className="is-num">{report.candidates[0].label} (Δ%)</th>
                      <th>steps: base→cand (Δ%)</th>
                      <th>tool calls: base→cand (Δ%)</th>
                      <th>time: base→cand (Δ%)</th>
                      <th>pass</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => {
                      const cell = row.candCells[0];
                      const badge = CHANGE_BADGES[cell.changeKind];
                      return (
                        <tr
                          key={row.taskId}
                          className={[
                            cell.changeKind === "regression" ? "is-regression" : "",
                            cell.changeKind === "fixed" ? "is-fixed" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          <td>
                            <div className="compare-task-title-line">
                              <span className="report-task-id">{row.taskId}</span>
                              <span className={`compare-change-pill ${badge.className}`}>{badge.label}</span>
                              {cell.fixtureDiffers ? (
                                <span className="compare-warn-pill" title="fixtureSha256 不一致">
                                  Fixture 变更
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="is-num mono">{formatGrouped(row.baseTokens)}</td>
                          <td className="is-num mono">
                            {formatGrouped(cell.tokens)} {renderSignedPct(cell.tokensPct)}
                          </td>
                          <td className="mono">
                            {formatGrouped(row.baseSteps)} → {formatGrouped(cell.steps)}{" "}
                            {renderSignedPct(cell.stepsPct)}
                          </td>
                          <td className="mono">
                            {formatGrouped(row.baseToolCalls)} → {formatGrouped(cell.toolCalls)}{" "}
                            {renderSignedPct(cell.toolCallsPct)}
                          </td>
                          <td className="mono">
                            {formatSeconds(row.baseDurationMs)} → {formatSeconds(cell.durationMs)}{" "}
                            {renderSignedPct(cell.durationPct)}
                          </td>
                          <td className="mono">{formatPassPair(row.basePass, cell.pass)}</td>
                        </tr>
                      );
                    })}
                    <tr className="report-total-row">
                      <td><strong>TOTAL</strong></td>
                      <td className="is-num mono"><strong>{formatGrouped(report.candidateTotals[0].baseTokens)}</strong></td>
                      <td className="is-num mono">
                        <strong>{formatGrouped(report.candidateTotals[0].candTokens)}</strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].tokensPct)}
                      </td>
                      <td className="mono">
                        <strong>
                          {formatGrouped(report.candidateTotals[0].baseSteps)} → {formatGrouped(report.candidateTotals[0].candSteps)}
                        </strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].stepsPct)}
                      </td>
                      <td className="mono">
                        <strong>
                          {formatGrouped(report.candidateTotals[0].baseToolCalls)} → {formatGrouped(report.candidateTotals[0].candToolCalls)}
                        </strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].toolCallsPct)}
                      </td>
                      <td className="mono">
                        <strong>
                          {formatSeconds(report.candidateTotals[0].baseDurationMs)} → {formatSeconds(report.candidateTotals[0].candDurationMs)}
                        </strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].durationPct)}
                      </td>
                      <td className="mono">
                        <strong>
                          {report.baseTotals.passes}/{report.baseTotals.runs} → {report.candidateTotals[0].passes}/{report.candidateTotals[0].runs}
                        </strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
              ) : (
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>task</th>
                      <th>{report.baseLabel}</th>
                      {report.candidates.map((cand) => (
                        <th key={cand.detail.run.id}>{cand.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => {
                      return (
                        <tr key={row.taskId}>
                          <td>
                            <div className="compare-task-title-line">
                              <span className="report-task-id">{row.taskId}</span>
                              {!row.isCommon ? <span className="compare-muted-pill">非交集</span> : null}
                            </div>
                          </td>
                          <td>
                            {row.baseTask ? (
                              <div className="report-multi-cell mono">
                                <span>{formatPassSingle(row.basePass)} · {formatGrouped(row.baseTokens)} tok</span>
                                <span className="dim-text">
                                  {formatSeconds(row.baseDurationMs)} · {row.baseSteps}步 / {row.baseToolCalls}调
                                </span>
                              </div>
                            ) : (
                              <span className="dim-text">未包含</span>
                            )}
                          </td>
                          {row.candCells.map((cell, idx) => {
                            const badge = CHANGE_BADGES[cell.changeKind];
                            return (
                              <td key={`${row.taskId}-${idx}`}>
                                {cell.task ? (
                                  <div className="report-multi-cell mono">
                                    <span className="report-multi-top">
                                      <span className={`compare-change-pill ${badge.className}`}>{badge.label}</span>
                                      <span>{formatGrouped(cell.tokens)} tok {renderSignedPct(cell.tokensPct)}</span>
                                    </span>
                                    <span className="dim-text">
                                      {formatSeconds(cell.durationMs)} {renderSignedPct(cell.durationPct)} · {cell.steps}步 / {cell.toolCalls}调
                                    </span>
                                  </div>
                                ) : (
                                  <span className="dim-text">未包含</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    <tr className="report-total-row">
                      <td><strong>TOTAL</strong></td>
                      <td>
                        <div className="report-multi-cell mono">
                          <strong>{report.baseTotals.passes}/{report.baseTotals.runs} · {formatGrouped(report.baseTotals.tokens)} tok</strong>
                          <span className="dim-text">
                            {formatSeconds(report.baseTotals.durationMs)} · {report.baseTotals.steps}步 / {report.baseTotals.toolCalls}调
                          </span>
                        </div>
                      </td>
                      {report.candidateTotals.map((totals) => (
                        <td key={totals.label}>
                          <div className="report-multi-cell mono">
                            <strong>
                              {totals.passes}/{totals.runs} · {formatGrouped(totals.candTokens)} tok {renderSignedPct(totals.tokensPct)}
                            </strong>
                            <span className="dim-text">
                              {formatSeconds(totals.candDurationMs)} {renderSignedPct(totals.durationPct)} · {totals.candSteps}步 / {totals.candToolCalls}调
                            </span>
                          </div>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              )}
            </div>
          </section>

          <section className="check-card bench-card" aria-label="工具调用明细">
            <header className="check-card-header">
              <div>
                <h3>Tool calls · 工具调用</h3>
                <p className="check-card-subtitle">
                  按工具名称统计调用次数；ops* 工具增长为绿，内置工具减少为绿
                </p>
              </div>
            </header>
            {report.toolRows.length > 0 ? (
              <div className="compare-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>tool</th>
                      <th className="is-num">{report.baseLabel}</th>
                      {report.candidates.map((cand) => (
                        <th key={`th-tool-${cand.detail.run.id}`} className="is-num">
                          {cand.label}
                        </th>
                      ))}
                      {report.candidates.length === 1
                        ? report.rows.map((row) => (
                            <th key={`th-tool-task-${row.taskId}`}>{row.taskId}</th>
                          ))
                        : null}
                    </tr>
                  </thead>
                  <tbody>
                    {report.toolRows.map((toolRow) => (
                      <tr key={toolRow.tool}>
                        <td>
                          <span className="report-task-id">{toolRow.tool}</span>
                        </td>
                        <td className="is-num mono">{formatGrouped(toolRow.baseTotal)}</td>
                        {toolRow.candTotals.map((candTotal, idx) => (
                          <td key={`${toolRow.tool}-c-${idx}`} className="is-num mono">
                            {renderToolAdoptionCount(toolRow.isOps, toolRow.baseTotal, candTotal)}
                          </td>
                        ))}
                        {report.candidates.length === 1
                          ? toolRow.perTask.map((cell) => {
                              const cVal = cell.cands[0] ?? 0;
                              return (
                                <td key={`${toolRow.tool}-${cell.taskId}`} className="mono">
                                  {cell.base === 0 && cVal === 0 ? (
                                    <span className="dim-text">—</span>
                                  ) : (
                                    <>
                                      {formatGrouped(cell.base)} →{" "}
                                      {renderToolAdoptionCount(toolRow.isOps, cell.base, cVal)}
                                    </>
                                  )}
                                </td>
                              );
                            })
                          : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="bench-empty">
                当前对比的运行记录暂未包含工具调用名称明细（新运行的任务会自动采集；历史记录若存在 transcript.json 也会自动解析）。
              </p>
            )}
          </section>

          <section className="check-card bench-card" aria-label="Token 桶明细">
            <header className="check-card-header">
              <div>
                <h3>Per-task bucket detail · Token 桶明细</h3>
                <p className="check-card-subtitle">
                  按 input / output / cache read 拆分对比，并按 DeepSeek-Flash 闲时价（未命中 ¥1.00/M · 缓存命中 ¥0.02/M · 输出 ¥4.00/M）估算 Credits
                </p>
              </div>
            </header>
            <div className="compare-table-wrap">
              {report.candidates.length === 1 ? (
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>task</th>
                      <th>{report.baseLabel} (in / out / cache)</th>
                      <th>{report.candidates[0].label} (in / out / cache)</th>
                      <th>Credits (base→cand · 节省)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => {
                      const cell = row.candCells[0];
                      return (
                        <tr key={row.taskId}>
                          <td><span className="report-task-id">{row.taskId}</span></td>
                          <td className="mono">
                            {row.baseTask
                              ? `${formatGrouped(row.baseBuckets.input)} / ${formatGrouped(row.baseBuckets.output)} / ${formatGrouped(row.baseBuckets.cacheRead)}`
                              : "—"}
                          </td>
                          <td className="mono">
                            {cell.task ? (
                              <>
                                {formatGrouped(cell.buckets.input.cand)} {renderSignedPct(cell.buckets.input.pct)}
                                {" / "}
                                {formatGrouped(cell.buckets.output.cand)} {renderSignedPct(cell.buckets.output.pct)}
                                {" / "}
                                {formatGrouped(cell.buckets.cacheRead.cand)} {renderSignedPct(cell.buckets.cacheRead.pct)}
                              </>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="mono">
                            {formatCreditsCny(row.baseCreditsCny)} → {formatCreditsCny(cell.creditsCny)}{" "}
                            {renderSignedPct(cell.creditsPct)}
                            {cell.creditsSavedCny !== null && cell.creditsSavedCny > 0 ? (
                              <span className="report-mini-fix"> · 省 {formatCreditsCny(cell.creditsSavedCny)}</span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                    <tr className="report-total-row">
                      <td><strong>TOTAL</strong></td>
                      <td className="mono">
                        <strong>
                          {formatGrouped(report.baseTotals.buckets.input)} / {formatGrouped(report.baseTotals.buckets.output)} / {formatGrouped(report.baseTotals.buckets.cacheRead)}
                        </strong>
                      </td>
                      <td className="mono">
                        <strong>{formatGrouped(report.candidateTotals[0].buckets.input.cand)}</strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].buckets.input.pct)}
                        {" / "}
                        <strong>{formatGrouped(report.candidateTotals[0].buckets.output.cand)}</strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].buckets.output.pct)}
                        {" / "}
                        <strong>{formatGrouped(report.candidateTotals[0].buckets.cacheRead.cand)}</strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].buckets.cacheRead.pct)}
                      </td>
                      <td className="mono">
                        <strong>
                          {formatCreditsCny(report.candidateTotals[0].baseCreditsCny)} → {formatCreditsCny(report.candidateTotals[0].candCreditsCny)}
                        </strong>{" "}
                        {renderSignedPct(report.candidateTotals[0].creditsPct)}
                        {report.candidateTotals[0].creditsSavedCny > 0 ? (
                          <span className="report-mini-fix"> · 省 {formatCreditsCny(report.candidateTotals[0].creditsSavedCny)}</span>
                        ) : null}
                      </td>
                    </tr>
                  </tbody>
                </table>
              ) : (
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>task</th>
                      <th>{report.baseLabel} (in / out / cache)</th>
                      {report.candidates.map((cand) => (
                        <th key={cand.detail.run.id}>{cand.label} (in / out / cache)</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => (
                      <tr key={row.taskId}>
                        <td><span className="report-task-id">{row.taskId}</span></td>
                        <td className="mono">
                          {row.baseTask ? (
                            <div className="report-multi-cell">
                              <span>
                                {formatGrouped(row.baseBuckets.input)} / {formatGrouped(row.baseBuckets.output)} / {formatGrouped(row.baseBuckets.cacheRead)}
                              </span>
                              <span className="dim-text">Credits: {formatCreditsCny(row.baseCreditsCny)}</span>
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                        {row.candCells.map((cell, idx) => (
                          <td key={`${row.taskId}-b-${idx}`} className="mono">
                            {cell.task ? (
                              <div className="report-multi-cell">
                                <span>
                                  {formatGrouped(cell.buckets.input.cand)} {renderSignedPct(cell.buckets.input.pct)}
                                  {" / "}
                                  {formatGrouped(cell.buckets.output.cand)} {renderSignedPct(cell.buckets.output.pct)}
                                  {" / "}
                                  {formatGrouped(cell.buckets.cacheRead.cand)} {renderSignedPct(cell.buckets.cacheRead.pct)}
                                </span>
                                <span className="dim-text">
                                  Credits: {formatCreditsCny(cell.creditsCny)} {renderSignedPct(cell.creditsPct)}
                                  {cell.creditsSavedCny !== null && cell.creditsSavedCny > 0 ? (
                                    <span className="report-mini-fix"> · 省 {formatCreditsCny(cell.creditsSavedCny)}</span>
                                  ) : null}
                                </span>
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr className="report-total-row">
                      <td><strong>TOTAL</strong></td>
                      <td className="mono">
                        <div className="report-multi-cell">
                          <strong>
                            {formatGrouped(report.baseTotals.buckets.input)} / {formatGrouped(report.baseTotals.buckets.output)} / {formatGrouped(report.baseTotals.buckets.cacheRead)}
                          </strong>
                          <span className="dim-text">Credits: {formatCreditsCny(report.baseTotals.creditsCny)}</span>
                        </div>
                      </td>
                      {report.candidateTotals.map((totals) => (
                        <td key={`total-${totals.label}`} className="mono">
                          <div className="report-multi-cell">
                            <span>
                              <strong>{formatGrouped(totals.buckets.input.cand)}</strong> {renderSignedPct(totals.buckets.input.pct)}
                              {" / "}
                              <strong>{formatGrouped(totals.buckets.output.cand)}</strong> {renderSignedPct(totals.buckets.output.pct)}
                              {" / "}
                              <strong>{formatGrouped(totals.buckets.cacheRead.cand)}</strong> {renderSignedPct(totals.buckets.cacheRead.pct)}
                            </span>
                            <span className="dim-text">
                              Credits: <strong>{formatCreditsCny(totals.candCreditsCny)}</strong> {renderSignedPct(totals.creditsPct)}
                              {totals.creditsSavedCny > 0 ? (
                                <span className="report-mini-fix"> · 省 {formatCreditsCny(totals.creditsSavedCny)}</span>
                              ) : null}
                            </span>
                          </div>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              )}
            </div>
          </section>

          <section className="check-card bench-card" aria-label="环境与配置对比">
            <header className="check-card-header">
              <div>
                <h3>环境与配置对比</h3>
                <p className="check-card-subtitle">
                  列标题已联动各次运行对应的预设名称，差异行自动高亮
                </p>
              </div>
            </header>
            <div className="compare-table-wrap">
              <table className="compare-config-table">
                <thead>
                  <tr>
                    <th>维度</th>
                    <th>{report.baseLabel}</th>
                    {report.candidates.map((cand) => (
                      <th key={cand.detail.run.id}>{cand.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.configRows.map((row) => (
                    <tr key={row.key} className={row.differs ? "is-diff" : ""}>
                      <th>{row.label}</th>
                      {row.values.map((val, idx) => (
                        <td key={`${row.key}-${idx}`}>
                          <span>{val}</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      {pickerMode === "base" ? (
        <div className="confirm-backdrop" onClick={() => setPickerMode(null)}>
          <div
            className="confirm-dialog run-picker-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="base-picker-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="run-picker-header">
              <div>
                <h3 id="base-picker-title">选择基准运行</h3>
                <p>仅展示带「基准测试」标识的运行记录（默认预设 / 默认 PTC）。</p>
              </div>
              <button type="button" className="ghost-button" onClick={() => setPickerMode(null)}>
                关闭
              </button>
            </header>
            <div className="suite-filter-bar" role="tablist" aria-label="按测试套件筛选">
              {(
                [
                  ["all", "全部"],
                  ["builtin", "内置任务"],
                  ["swebench", "SWE-bench"],
                  ["terminal-bench", "Terminal-Bench"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={suiteFilter === id}
                  className={suiteFilter === id ? "suite-filter-pill is-active" : "suite-filter-pill"}
                  onClick={() => setSuiteFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="run-picker-list">
              {baselineRuns.length === 0 ? (
                <p className="bench-empty">当前筛选下暂无基准测试记录。</p>
              ) : (
                baselineRuns.map((run) => {
                  const selected = run.id === baseId;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className={selected ? "run-picker-item is-selected" : "run-picker-item"}
                      onClick={() => selectBaseRun(run.id)}
                    >
                      <div className="run-picker-item-head">
                        <span className={`suite-tag ${runSuiteTag(run).className}`}>
                          {runSuiteTag(run).label}
                        </span>
                        <span className="baseline-tag">基准测试</span>
                        <strong>{runPresetDisplayName(run)}</strong>
                        <span className="run-picker-item-time">{formatTimeShort(run.startedAt)}</span>
                      </div>
                      <div className="run-picker-item-meta">
                        <span>{run.passed}/{run.totalTasks} 通过</span>
                        <span>·</span>
                        <span>{run.model ?? "模型未知"}</span>
                        <span>·</span>
                        <span>{formatSeconds(run.elapsedMs)}</span>
                        <span>·</span>
                        <span className="mono">{run.id.slice(0, 8)}</span>
                      </div>
                      <div className="run-picker-item-tasks">{run.taskIds.join(" · ") || "—"}</div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : null}

      {pickerMode === "cand" ? (
        <div className="confirm-backdrop" onClick={() => setPickerMode(null)}>
          <div
            className="confirm-dialog run-picker-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cand-picker-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="run-picker-header">
              <div>
                <h3 id="cand-picker-title">选择对比运行（可多选）</h3>
                <p>已选 {candIds.length} 项；支持同时对比多个预设运行。</p>
              </div>
              <button type="button" className="primary-button" onClick={() => setPickerMode(null)}>
                完成（{candIds.length}）
              </button>
            </header>
            <div className="suite-filter-bar" role="tablist" aria-label="按测试套件筛选">
              {(
                [
                  ["all", "全部"],
                  ["builtin", "内置任务"],
                  ["swebench", "SWE-bench"],
                  ["terminal-bench", "Terminal-Bench"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={suiteFilter === id}
                  className={suiteFilter === id ? "suite-filter-pill is-active" : "suite-filter-pill"}
                  onClick={() => setSuiteFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="run-picker-list">
              {candidatePoolRuns.length === 0 ? (
                <p className="bench-empty">当前筛选下暂无其他可对比的运行记录。</p>
              ) : (
                candidatePoolRuns.map((run) => {
                  const checked = candIds.includes(run.id);
                  const isBase = isBaselineRun(run, baselineNames);
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className={checked ? "run-picker-item is-selected" : "run-picker-item"}
                      onClick={() => toggleCandidateRun(run.id)}
                    >
                      <div className="run-picker-item-head">
                        <span className={checked ? "bench-run-check is-checked" : "bench-run-check"} aria-hidden="true">
                          {checked ? "✓" : ""}
                        </span>
                        <span className={`suite-tag ${runSuiteTag(run).className}`}>
                          {runSuiteTag(run).label}
                        </span>
                        {isBase ? <span className="baseline-tag">基准测试</span> : null}
                        {runPluginTags(run, presets).map((plugin) => (
                          <span key={plugin} className="plugin-tag">
                            {plugin}
                          </span>
                        ))}
                        <strong>{runPresetDisplayName(run)}</strong>
                        <span className="run-picker-item-time">{formatTimeShort(run.startedAt)}</span>
                      </div>
                      <div className="run-picker-item-meta">
                        <span>{run.passed}/{run.totalTasks} 通过</span>
                        <span>·</span>
                        <span>{run.model ?? "模型未知"}</span>
                        <span>·</span>
                        <span>{formatSeconds(run.elapsedMs)}</span>
                        <span>·</span>
                        <span className="mono">{run.id.slice(0, 8)}</span>
                      </div>
                      <div className="run-picker-item-tasks">{run.taskIds.join(" · ") || "—"}</div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
