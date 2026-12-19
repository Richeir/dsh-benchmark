import { useCallback, useEffect, useMemo, useState } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchmarkArtifactReadRes,
  BenchmarkCheck,
  BenchmarkRun,
  BenchmarkRunDetail,
  TestPreset,
} from "@app/shared";
import {
  buildPairedReport,
  formatDshOpsReportMarkdown,
  reportFileName,
  type CompareChangeKind,
  type PairedPassCount,
  type PairedTaskRow,
} from "./compareRuns";

interface ReportsPageProps {
  platform: Platform;
}

interface TranscriptEntry {
  loading: boolean;
  text: string | null;
  truncated: boolean;
  error: string | null;
}

const KNOWN_BASELINE_NAMES = new Set(["默认预设", "默认 PTC", "PTC 模式"]);
const MINUS_SIGN = "\u2212";

const CHANGE_BADGES: Record<CompareChangeKind, { label: string; className: string }> = {
  regression: { label: "回归", className: "is-regression" },
  fixed: { label: "修复", className: "is-fixed" },
  "same-pass": { label: "均通过", className: "is-same-pass" },
  "same-fail": { label: "均失败", className: "is-same-fail" },
  partial: { label: "未配对", className: "is-partial" },
};

function isBaselineRun(run: BenchmarkRun, baselineNames: ReadonlySet<string>): boolean {
  if (!run.preset || run.preset.trim() === "") return true;
  return baselineNames.has(run.preset);
}

function formatGrouped(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return Math.round(value).toLocaleString("en-US");
}

function formatSeconds(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatRunOptionLabel(run: BenchmarkRun, baselineNames: ReadonlySet<string>): string {
  const tag = isBaselineRun(run, baselineNames) ? "[基准] " : "";
  const preset = run.preset ?? "默认预设";
  const time = run.startedAt ? run.startedAt.replace("T", " ").slice(0, 16) : "";
  return `${tag}${preset} · ${run.passed}/${run.totalTasks} · ${run.id.slice(0, 8)}${time ? ` (${time})` : ""}`;
}

function formatPassPair(basePass: PairedPassCount | null, candPass: PairedPassCount | null): string {
  const left = basePass ? `${basePass.passed}/${basePass.attempts}` : "—";
  const right = candPass ? `${candPass.passed}/${candPass.attempts}` : "—";
  return `${left} → ${right}`;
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

function checkKey(check: BenchmarkCheck): string {
  return check.path ? `${check.type} ${check.path}` : check.type;
}

export function ReportsPage({ platform }: ReportsPageProps) {
  const enabled = platform.capabilities.benchmark;

  const [runs, setRuns] = useState<BenchmarkRun[]>([]);
  const [presets, setPresets] = useState<TestPreset[]>([]);
  const [baseId, setBaseId] = useState<string>("");
  const [candId, setCandId] = useState<string>("");
  const [onlyCommon, setOnlyCommon] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [detailCache, setDetailCache] = useState<Record<string, BenchmarkRunDetail>>({});
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [drilldownTaskId, setDrilldownTaskId] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<Record<string, TranscriptEntry>>({});
  const [copied, setCopied] = useState(false);

  const baselineNames = useMemo(() => {
    const names = new Set<string>(KNOWN_BASELINE_NAMES);
    for (const preset of presets) {
      if (preset.isDefault) names.add(preset.name);
    }
    return names;
  }, [presets]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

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

      const baseNames = new Set<string>(KNOWN_BASELINE_NAMES);
      for (const p of presetList) {
        if (p.isDefault) baseNames.add(p.name);
      }

      const validIds = new Set(runList.map((r) => r.id));
      setBaseId((prev) => {
        if (prev && validIds.has(prev)) return prev;
        const firstBaseline = runList.find((r) => isBaselineRun(r, baseNames));
        if (firstBaseline) return firstBaseline.id;
        return runList[1]?.id ?? runList[0]?.id ?? "";
      });
      setCandId((prev) => {
        if (prev && validIds.has(prev)) return prev;
        const firstNonBaseline = runList.find((r) => !isBaselineRun(r, baseNames));
        if (firstNonBaseline) return firstNonBaseline.id;
        return runList[0]?.id ?? "";
      });
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingList(false);
    }
  }, [enabled, platform]);

  useEffect(() => {
    void loadRunsAndPresets();
  }, [loadRunsAndPresets]);

  useEffect(() => {
    if (!enabled || !baseId || !candId || baseId === candId) return;
    const statusById = new Map(runs.map((r) => [r.id, r.status]));
    const wanted = [baseId, candId].filter((id) => {
      const cached = detailCache[id];
      if (!cached) return true;
      const latestStatus = statusById.get(id);
      return latestStatus !== undefined && cached.run.status !== latestStatus;
    });
    if (wanted.length === 0) return;

    let active = true;
    setLoadingDetails(true);
    setDetailError(null);
    Promise.all(
      wanted.map((runId) => platform.rpc<BenchmarkRunDetail>("benchmark_run_get", { runId })),
    )
      .then((fetched) => {
        if (!active) return;
        setDetailCache((prev) => {
          const next = { ...prev };
          for (const item of fetched) next[item.run.id] = item;
          return next;
        });
      })
      .catch((error) => {
        if (active) setDetailError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (active) setLoadingDetails(false);
      });

    return () => {
      active = false;
    };
  }, [enabled, baseId, candId, runs, detailCache, platform]);

  useEffect(() => {
    setTranscripts({});
  }, [drilldownTaskId, baseId, candId]);

  const baseDetail = baseId ? detailCache[baseId] ?? null : null;
  const candDetail = candId ? detailCache[candId] ?? null : null;
  const canCompare = baseId !== "" && candId !== "" && baseId !== candId && baseDetail !== null && candDetail !== null;

  const report = useMemo(() => {
    if (!canCompare || !baseDetail || !candDetail) return null;
    return buildPairedReport(baseDetail, candDetail, { onlyCommon });
  }, [canCompare, baseDetail, candDetail, onlyCommon]);

  const drilldownRow: PairedTaskRow | null = useMemo(() => {
    if (!report || !drilldownTaskId) return null;
    return report.rows.find((row) => row.taskId === drilldownTaskId) ?? null;
  }, [report, drilldownTaskId]);

  const alignedCheckKeys = useMemo(() => {
    if (!drilldownRow) return [];
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const task of [drilldownRow.baseTask, drilldownRow.candTask]) {
      if (!task) continue;
      for (const check of task.verify.checks) {
        const key = checkKey(check);
        if (!seen.has(key)) {
          seen.add(key);
          keys.push(key);
        }
      }
    }
    return keys;
  }, [drilldownRow]);

  function swapSides() {
    setBaseId(candId);
    setCandId(baseId);
  }

  async function copyMarkdown() {
    if (!report) return;
    const md = formatDshOpsReportMarkdown(report);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
    } catch {
      setDetailError("复制到剪贴板失败，请检查桌面剪贴板权限");
    }
  }

  function exportMarkdown() {
    if (!report) return;
    const md = formatDshOpsReportMarkdown(report);
    const url = URL.createObjectURL(new Blob([md + "\n"], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = reportFileName();
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function loadSideBySideTranscripts(row: PairedTaskRow) {
    if (!report) return;
    const targets = [
      { runId: report.base.run.id, task: row.baseTask },
      { runId: report.cand.run.id, task: row.candTask },
    ].filter((item): item is { runId: string; task: NonNullable<typeof item.task> } =>
      item.task !== null && item.task.transcriptPath !== "",
    );
    if (targets.length === 0) return;

    setTranscripts((prev) => {
      const next = { ...prev };
      for (const t of targets) {
        next[t.runId] = { loading: true, text: null, truncated: false, error: null };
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
            [runId]: { loading: false, text: result.text, truncated: result.truncated, error: null },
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

  if (!enabled) {
    return (
      <div className="settings-page">
        <header className="settings-header">
          <h2>测试报告</h2>
          <p>选择基准运行与对比运行，生成结构化配对报告并支持导出 Markdown。</p>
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
          <p>选择基准数据（如默认预设 / 默认 PTC）与其他预设数据对比，生成结构化评测报告并支持导出 Markdown。</p>
        </div>
      </header>

      <section className="check-card bench-card report-selector-bar" aria-label="选择报告对比对象">
        <div className="report-selector-grid">
          <label className="bench-field">
            <span className="bench-label">基准运行（Baseline）</span>
            <select
              value={baseId}
              onChange={(event) => setBaseId(event.target.value)}
              disabled={runs.length === 0}
            >
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {formatRunOptionLabel(run, baselineNames)}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="ghost-button report-swap-btn"
            onClick={swapSides}
            disabled={runs.length < 2}
            title="交换基准与对比"
          >
            交换
          </button>

          <label className="bench-field">
            <span className="bench-label">对比运行（Candidate）</span>
            <select
              value={candId}
              onChange={(event) => setCandId(event.target.value)}
              disabled={runs.length === 0}
            >
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {formatRunOptionLabel(run, baselineNames)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="report-selector-actions">
          <label className="bench-checkbox">
            <input
              type="checkbox"
              checked={onlyCommon}
              onChange={(event) => setOnlyCommon(event.target.checked)}
            />
            <span>
              仅统计共同任务交集
              {report ? `（${report.commonCount}/${report.totalUnionCount}）` : ""}
            </span>
          </label>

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
              onClick={exportMarkdown}
              disabled={!report}
            >
              导出 Markdown
            </button>
          </div>
        </div>
      </section>

      {listError ? <p className="bench-error">{listError}</p> : null}
      {detailError ? <p className="bench-error">{detailError}</p> : null}

      {runs.length < 2 ? (
        <section className="check-card bench-card">
          <p className="bench-empty">
            生成测试报告至少需要 2 条运行记录（建议先用「默认预设」或「默认 PTC」作为基准跑一次，再用其他预设跑一次）。
          </p>
        </section>
      ) : baseId === candId ? (
        <section className="check-card bench-card">
          <p className="bench-empty">基准运行与对比运行不能是同一条记录，请在上方选择两条不同的运行。</p>
        </section>
      ) : loadingDetails && !report ? (
        <section className="check-card bench-card">
          <p className="bench-empty">正在加载运行明细并生成报告…</p>
        </section>
      ) : report ? (
        <>
          <section className="report-summary-strip" aria-label="报告汇总指标">
            <article className="check-card report-summary-card">
              <span className="kpi-label">通过（Base → Cand）</span>
              <strong className="report-summary-value">
                {report.totals.basePasses}/{report.totals.baseRuns} → {report.totals.candPasses}/{report.totals.candRuns}
              </strong>
              <span className="kpi-sub">
                回归 {report.counts.regression} · 修复 {report.counts.fixed}
              </span>
            </article>
            <article className="check-card report-summary-card">
              <span className="kpi-label">总 Token（配对 {report.totals.pairedCount} 项）</span>
              <strong className="report-summary-value">
                {formatGrouped(report.totals.baseTokens)} → {formatGrouped(report.totals.candTokens)}
              </strong>
              <span className="kpi-sub">{renderSignedPct(report.totals.tokensPct) ?? "—"}</span>
            </article>
            <article className="check-card report-summary-card">
              <span className="kpi-label">总耗时（配对）</span>
              <strong className="report-summary-value">
                {formatSeconds(report.totals.baseDurationMs)} → {formatSeconds(report.totals.candDurationMs)}
              </strong>
              <span className="kpi-sub">{renderSignedPct(report.totals.durationPct) ?? "—"}</span>
            </article>
            <article className="check-card report-summary-card">
              <span className="kpi-label">步数 / 工具调用（配对）</span>
              <strong className="report-summary-value">
                {formatGrouped(report.totals.baseSteps)}→{formatGrouped(report.totals.candSteps)} /{" "}
                {formatGrouped(report.totals.baseToolCalls)}→{formatGrouped(report.totals.candToolCalls)}
              </strong>
              <span className="kpi-sub">
                步数 {renderSignedPct(report.totals.stepsPct) ?? "—"} · 调用 {renderSignedPct(report.totals.toolCallsPct) ?? "—"}
              </span>
            </article>
          </section>

          <section className="check-card bench-card" aria-label="环境与配置对比">
            <header className="check-card-header">
              <div>
                <h3>环境与配置对比</h3>
                <p className="check-card-subtitle">
                  基准：{report.base.run.preset ?? "默认预设"}（{report.base.run.id.slice(0, 8)}） · 对比：
                  {report.cand.run.preset ?? "默认预设"}（{report.cand.run.id.slice(0, 8)}）
                </p>
              </div>
            </header>
            <div className="compare-table-wrap">
              <table className="compare-config-table">
                <thead>
                  <tr>
                    <th>维度</th>
                    <th>基准（Base）</th>
                    <th>对比（Cand）</th>
                  </tr>
                </thead>
                <tbody>
                  {report.configRows.map((row) => (
                    <tr key={row.key} className={row.differs ? "is-diff" : ""}>
                      <th>{row.label}</th>
                      <td><code>{row.values[0]}</code></td>
                      <td><code>{row.values[1]}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="check-card bench-card" aria-label="每任务配对">
            <header className="check-card-header">
              <div>
                <h3>Per-task pairs · 每任务配对</h3>
                <p className="check-card-subtitle">
                  点击任意任务行展开 Verify 检查项与 Transcript 并排下钻
                </p>
              </div>
            </header>
            <div className="compare-table-wrap">
              <table className="report-table">
                <thead>
                  <tr>
                    <th>task</th>
                    <th className="is-num">base</th>
                    <th className="is-num">cand (Δ%)</th>
                    <th>steps: base→cand (Δ%)</th>
                    <th>tool calls: base→cand (Δ%)</th>
                    <th>time: base→cand (Δ%)</th>
                    <th>pass</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row) => {
                    const badge = CHANGE_BADGES[row.changeKind];
                    const selected = drilldownTaskId === row.taskId;
                    return (
                      <tr
                        key={row.taskId}
                        className={[
                          "compare-row",
                          row.changeKind === "regression" ? "is-regression" : "",
                          row.changeKind === "fixed" ? "is-fixed" : "",
                          selected ? "is-selected" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() =>
                          setDrilldownTaskId((prev) => (prev === row.taskId ? null : row.taskId))
                        }
                      >
                        <td>
                          <div className="compare-task-title-line">
                            <code>{row.taskId}</code>
                            <span className={`compare-change-pill ${badge.className}`}>{badge.label}</span>
                            {!row.inBase ? <span className="compare-muted-pill">仅对比</span> : null}
                            {!row.inCand ? <span className="compare-muted-pill">仅基准</span> : null}
                            {row.fixtureDiffers ? (
                              <span className="compare-warn-pill" title="fixtureSha256 不一致">
                                Fixture 变更
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="is-num mono">{formatGrouped(row.baseTokens)}</td>
                        <td className="is-num mono">
                          {formatGrouped(row.candTokens)} {renderSignedPct(row.tokensPct)}
                        </td>
                        <td className="mono">
                          {formatGrouped(row.baseSteps)} → {formatGrouped(row.candSteps)}{" "}
                          {renderSignedPct(row.stepsPct)}
                        </td>
                        <td className="mono">
                          {formatGrouped(row.baseToolCalls)} → {formatGrouped(row.candToolCalls)}{" "}
                          {renderSignedPct(row.toolCallsPct)}
                        </td>
                        <td className="mono">
                          {formatSeconds(row.baseDurationMs)} → {formatSeconds(row.candDurationMs)}{" "}
                          {renderSignedPct(row.durationPct)}
                        </td>
                        <td className="mono">{formatPassPair(row.basePass, row.candPass)}</td>
                      </tr>
                    );
                  })}
                  <tr className="report-total-row">
                    <td><strong>TOTAL</strong></td>
                    <td className="is-num mono"><strong>{formatGrouped(report.totals.baseTokens)}</strong></td>
                    <td className="is-num mono">
                      <strong>{formatGrouped(report.totals.candTokens)}</strong>{" "}
                      {renderSignedPct(report.totals.tokensPct)}
                    </td>
                    <td className="mono">
                      <strong>{formatGrouped(report.totals.baseSteps)} → {formatGrouped(report.totals.candSteps)}</strong>{" "}
                      {renderSignedPct(report.totals.stepsPct)}
                    </td>
                    <td className="mono">
                      <strong>{formatGrouped(report.totals.baseToolCalls)} → {formatGrouped(report.totals.candToolCalls)}</strong>{" "}
                      {renderSignedPct(report.totals.toolCallsPct)}
                    </td>
                    <td className="mono">
                      <strong>{formatSeconds(report.totals.baseDurationMs)} → {formatSeconds(report.totals.candDurationMs)}</strong>{" "}
                      {renderSignedPct(report.totals.durationPct)}
                    </td>
                    <td className="mono">
                      <strong>
                        {report.totals.basePasses}/{report.totals.baseRuns} → {report.totals.candPasses}/{report.totals.candRuns}
                      </strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="check-card bench-card" aria-label="Token 桶明细">
            <header className="check-card-header">
              <div>
                <h3>Per-task bucket detail · Token 桶明细</h3>
                <p className="check-card-subtitle">按 input / output / cache read 拆分对比</p>
              </div>
            </header>
            <div className="compare-table-wrap">
              <table className="report-table">
                <thead>
                  <tr>
                    <th>task</th>
                    <th>input: base→cand (Δ%)</th>
                    <th>output: base→cand (Δ%)</th>
                    <th>cache read: base→cand (Δ%)</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row) => (
                    <tr key={row.taskId}>
                      <td><code>{row.taskId}</code></td>
                      <td className="mono">
                        {formatGrouped(row.buckets.input.base)} → {formatGrouped(row.buckets.input.cand)}{" "}
                        {renderSignedPct(row.buckets.input.pct)}
                      </td>
                      <td className="mono">
                        {formatGrouped(row.buckets.output.base)} → {formatGrouped(row.buckets.output.cand)}{" "}
                        {renderSignedPct(row.buckets.output.pct)}
                      </td>
                      <td className="mono">
                        {formatGrouped(row.buckets.cacheRead.base)} → {formatGrouped(row.buckets.cacheRead.cand)}{" "}
                        {renderSignedPct(row.buckets.cacheRead.pct)}
                      </td>
                    </tr>
                  ))}
                  <tr className="report-total-row">
                    <td><strong>TOTAL</strong></td>
                    <td className="mono">
                      <strong>{formatGrouped(report.totals.buckets.input.base)} → {formatGrouped(report.totals.buckets.input.cand)}</strong>{" "}
                      {renderSignedPct(report.totals.buckets.input.pct)}
                    </td>
                    <td className="mono">
                      <strong>{formatGrouped(report.totals.buckets.output.base)} → {formatGrouped(report.totals.buckets.output.cand)}</strong>{" "}
                      {renderSignedPct(report.totals.buckets.output.pct)}
                    </td>
                    <td className="mono">
                      <strong>{formatGrouped(report.totals.buckets.cacheRead.base)} → {formatGrouped(report.totals.buckets.cacheRead.cand)}</strong>{" "}
                      {renderSignedPct(report.totals.buckets.cacheRead.pct)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {drilldownRow ? (
            <section className="check-card bench-card compare-drilldown" aria-label="单任务下钻">
              <header className="check-card-header">
                <div>
                  <h3>任务下钻 · <code>{drilldownRow.taskId}</code></h3>
                  <p className="check-card-subtitle">{drilldownRow.title}</p>
                </div>
                <div className="bench-inline-actions">
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => void loadSideBySideTranscripts(drilldownRow)}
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
                      <th>明细 / 检查项</th>
                      <th>基准（Base）</th>
                      <th>对比（Cand）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {alignedCheckKeys.map((key) => {
                      const left = drilldownRow.baseTask?.verify.checks.find((c) => checkKey(c) === key);
                      const right = drilldownRow.candTask?.verify.checks.find((c) => checkKey(c) === key);
                      return (
                        <tr key={key}>
                          <th><code>{key}</code></th>
                          <td>
                            {left ? (
                              <span className={left.passed ? "compare-check-ok" : "compare-check-fail"}>
                                {left.passed ? "✓" : "✗"} {left.detail}
                              </span>
                            ) : "—"}
                          </td>
                          <td>
                            {right ? (
                              <span className={right.passed ? "compare-check-ok" : "compare-check-fail"}>
                                {right.passed ? "✓" : "✗"} {right.detail}
                              </span>
                            ) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                    {alignedCheckKeys.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="compare-empty-cell">暂无 Verify 检查项记录</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              {Object.keys(transcripts).length > 0 ? (
                <div className="compare-transcript-grid">
                  {[
                    { label: `基准 · ${report.base.run.preset ?? "默认预设"}`, runId: report.base.run.id },
                    { label: `对比 · ${report.cand.run.preset ?? "默认预设"}`, runId: report.cand.run.id },
                  ].map((side) => {
                    const entry = transcripts[side.runId];
                    if (!entry) return null;
                    return (
                      <div key={side.runId} className="compare-transcript-pane">
                        <header><strong>{side.label}</strong></header>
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
    </section>
  );
}
