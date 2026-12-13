import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchEvent,
  BenchmarkArtifactReadRes,
  BenchmarkExportSessionRes,
  BenchmarkRun,
  BenchmarkRunDetail,
  BenchmarkRunEventsRes,
  BenchmarkTask,
} from "@app/shared";
import { RunCompareView } from "./RunCompareView";

type RunsTab = "detail" | "compare";

interface RunsPageProps {
  platform: Platform;
  focusRunId?: string | null;
}

const STATUS_LABELS: Record<string, string> = {
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

interface ParsedEvent {
  kind: string;
  taskId?: string;
  at?: string;
  detail?: string;
}

function parseEvents(lines: readonly string[]): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  for (const line of lines) {
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        events.push({
          kind: typeof record.kind === "string" ? record.kind : "event",
          taskId: typeof record.taskId === "string" ? record.taskId : undefined,
          at: typeof record.at === "string" ? record.at : undefined,
          detail: typeof record.error === "string" ? record.error : undefined,
        });
        continue;
      }
    } catch {
      // The host may be reading a line while the runner appends it.
    }
    events.push({ kind: "unparsed", detail: line });
  }
  return events;
}

function formatDuration(ms: number | null): string {
  if (ms === null || ms <= 0) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function formatTokens(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
}

function formatTime(value: string | null): string {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? value : new Date(parsed).toLocaleString();
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

function taskVerdict(task: BenchmarkTask): string {
  if (task.cancelled) return "CANCEL";
  return task.ok ? "PASS" : "FAIL";
}

function taskClass(task: BenchmarkTask): string {
  if (task.cancelled) return "is-cancel";
  return task.ok ? "is-pass" : "is-fail";
}

function eventKindTone(kind: string): string {
  const lower = kind.toLowerCase();
  if (lower.includes("error") || lower.includes("fail")) return "is-error";
  if (lower.includes("done") || lower.includes("complete") || lower.includes("pass")) return "is-done";
  if (lower.includes("start")) return "is-start";
  return "";
}

interface ArtifactPreviewProps {
  platform: Platform;
  runId: string;
  taskId: string;
  kind: "answer" | "transcript";
  path?: string;
  label: string;
}

function ArtifactPreview({ platform, runId, taskId, kind, path, label }: ArtifactPreviewProps) {
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (text !== null || error !== null) return;
    try {
      const result = await platform.rpc<BenchmarkArtifactReadRes>("benchmark_artifact_read", {
        runId,
        taskId,
        kind,
        path: path ?? null,
        maxBytes: null,
      });
      setText(result.text);
      setTruncated(result.truncated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <details
      className="bench-paths"
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
      }}
    >
      <summary>{label}</summary>
      {error ? <p className="bench-error">{error}</p> : null}
      {text !== null ? (
        <pre>
          {text}
          {truncated ? "\n…（已截断）" : ""}
        </pre>
      ) : null}
    </details>
  );
}

export function RunsPage({ platform, focusRunId }: RunsPageProps) {
  const enabled = platform.capabilities.benchmark;
  const [activeTab, setActiveTab] = useState<RunsTab>("detail");
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [runs, setRuns] = useState<BenchmarkRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const [detail, setDetail] = useState<BenchmarkRunDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const busy = useRef(false);

  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [allEvents, setAllEvents] = useState<string[] | null>(null);
  const [allEventsRunId, setAllEventsRunId] = useState<string | null>(null);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const [batchMode, setBatchMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(null);
  const [longPressRun, setLongPressRun] = useState<BenchmarkRun | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
    };
  }, [clearLongPressTimer]);

  useEffect(() => {
    if (confirmDeleteIds === null && longPressRun === null) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (confirmDeleteIds !== null) {
        if (!deleting) setConfirmDeleteIds(null);
        return;
      }
      if (longPressRun !== null) {
        setLongPressRun(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [confirmDeleteIds, deleting, longPressRun]);

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled || busy.current) return;
    busy.current = true;
    try {
      const list = await platform.rpc<BenchmarkRun[]>("benchmark_run_list");
      setRuns(list);
      const validIds = new Set(list.map((run) => run.id));
      setCompareIds((prev) => {
        const pruned = prev.filter((id) => validIds.has(id));
        return pruned.length === prev.length ? prev : pruned;
      });
      const wanted = selectedRef.current;
      const next = list.some((run) => run.id === wanted) ? wanted : (list[0]?.id ?? null);
      selectedRef.current = next;
      setSelectedId(next);
      if (next) {
        setDetail(await platform.rpc<BenchmarkRunDetail>("benchmark_run_get", { runId: next }));
      } else {
        setDetail(null);
      }
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      busy.current = false;
    }
  }, [enabled, platform]);

  useEffect(() => {
    if (!enabled) return;
    // Live events drive the detail refresh; the slower poll is the fallback
    // when the subscription drops a beat.
    const unsubscribe = platform.listen<BenchEvent>("bench://event", (event) => {
      if (event.runId === selectedRef.current) void refresh();
    });
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [enabled, platform, refresh]);

  useEffect(() => {
    if (!enabled || !focusRunId) return;
    selectedRef.current = focusRunId;
    setSelectedId(focusRunId);
    setActiveTab("detail");
    setAllEvents(null);
    setAllEventsRunId(null);
    void refresh();
  }, [enabled, focusRunId, refresh]);

  function selectRun(id: string) {
    selectedRef.current = id;
    setSelectedId(id);
    setAllEvents(null);
    setAllEventsRunId(null);
    setExportMessage(null);
    setExportError(null);
    setActionError(null);
    void refresh();
  }

  async function exportSessions() {
    if (selectedId === null || exporting) return;
    setExporting(true);
    setExportMessage(null);
    setExportError(null);
    try {
      const result = await platform.rpc<BenchmarkExportSessionRes>("benchmark_export_session", {
        runId: selectedId,
        targetHome: null,
      });
      setExportMessage(
        `已镜像 ${result.mirrored.length} 个 session 到 ${result.targetHome}；重启 DeepSeek Harness 后可见`,
      );
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  }

  async function loadAllEvents() {
    if (selectedId === null || loadingEvents) return;
    setLoadingEvents(true);
    try {
      const result = await platform.rpc<BenchmarkRunEventsRes>("benchmark_run_events", {
        runId: selectedId,
        offset: 0,
        limit: 5000,
      });
      setAllEvents(result.lines);
      setAllEventsRunId(selectedId);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingEvents(false);
    }
  }

  async function cancelRun() {
    if (selectedId === null) return;
    setActionError(null);
    try {
      await platform.rpc("benchmark_run_cancel", { runId: selectedId });
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }

  async function executeDeleteRuns(ids: string[]) {
    if (ids.length === 0 || deleting) return;
    setDeleting(true);
    setActionError(null);
    const deletedIds: string[] = [];
    const failures: string[] = [];
    for (const runId of ids) {
      try {
        await platform.rpc("benchmark_run_delete", { runId });
        deletedIds.push(runId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${runId}: ${message}`);
      }
    }
    if (selectedRef.current && deletedIds.includes(selectedRef.current)) {
      selectedRef.current = null;
      setDetail(null);
    }
    if (deletedIds.length > 0) {
      const deletedSet = new Set(deletedIds);
      setCheckedIds((prev) => prev.filter((id) => !deletedSet.has(id)));
    }
    if (failures.length > 0) {
      setActionError(`部分或全部记录删除失败：${failures.join("；")}`);
    } else if (batchMode) {
      setBatchMode(false);
    }
    setConfirmDeleteIds(null);
    setDeleting(false);
    await refresh();
  }

  async function openDirectory() {
    if (selectedId === null) return;
    setActionError(null);
    try {
      await platform.rpc("benchmark_run_open_directory", { runId: selectedId });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }

  if (!enabled) {
    return (
      <div className="settings-page">
        <header className="settings-header">
          <h2>运行记录</h2>
          <p>查看历史运行列表、任务验证明细、产物预览与事件流。</p>
        </header>
        <section className="check-card">
          <p className="check-meta">
            浏览器预览不读取运行历史；请使用 Tauri 桌面宿主（<code>npm run tauri:dev</code>）。
          </p>
        </section>
      </div>
    );
  }

  const allEventsActive = allEvents !== null && allEventsRunId === selectedId;
  const eventLines = allEventsActive ? allEvents : detail?.events ?? [];
  const parsedEvents = parseEvents(eventLines);
  const selected = runs.find((run) => run.id === selectedId) ?? null;

  const deletableIds = new Set(runs.filter((run) => run.status !== "running").map((run) => run.id));
  const validCheckedIds = checkedIds.filter((id) => deletableIds.has(id));
  const allChecked = deletableIds.size > 0 && validCheckedIds.length === deletableIds.size;

  function switchTab(nextTab: RunsTab) {
    setActiveTab(nextTab);
    if (nextTab === "compare") {
      clearLongPressTimer();
      setBatchMode(false);
      setCheckedIds([]);
      setLongPressRun(null);
    }
  }

  function toggleCompareId(id: string) {
    setCompareIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  }

  function quickSelectRecentCompare() {
    if (runs.length < 2) return;
    // Older run first as baseline, newer run second as candidate when ordered newest-first.
    const recent = runs.slice(0, 2);
    setCompareIds([recent[1].id, recent[0].id]);
  }

  function setCompareBaseline(runId: string) {
    setCompareIds((prev) => {
      if (!prev.includes(runId)) return prev;
      return [runId, ...prev.filter((id) => id !== runId)];
    });
  }

  function removeCompareRun(runId: string) {
    setCompareIds((prev) => prev.filter((id) => id !== runId));
  }

  function toggleBatchMode() {
    clearLongPressTimer();
    setBatchMode((prev) => !prev);
    setCheckedIds([]);
    setLongPressRun(null);
  }

  function toggleChecked(id: string) {
    if (!deletableIds.has(id)) return;
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAll() {
    setCheckedIds(allChecked ? [] : Array.from(deletableIds));
  }

  function handleItemPointerDown(event: ReactPointerEvent<HTMLButtonElement>, run: BenchmarkRun) {
    if (activeTab === "compare" || batchMode || event.button !== 0) return;
    longPressTriggeredRef.current = false;
    clearLongPressTimer();
    longPressOriginRef.current = { x: event.clientX, y: event.clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressOriginRef.current = null;
      longPressTriggeredRef.current = true;
      setLongPressRun(run);
    }, 500);
  }

  function handleItemPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (longPressTimerRef.current === null || longPressOriginRef.current === null) return;
    const distance = Math.hypot(
      event.clientX - longPressOriginRef.current.x,
      event.clientY - longPressOriginRef.current.y,
    );
    if (distance > 10) {
      clearLongPressTimer();
    }
  }

  const confirmTargetRun =
    confirmDeleteIds && confirmDeleteIds.length === 1
      ? runs.find((run) => run.id === confirmDeleteIds[0]) ?? null
      : null;
  const confirmTargetLabel = confirmTargetRun
    ? confirmTargetRun.taskIds.join(" · ") || confirmTargetRun.id
    : confirmDeleteIds?.[0] ?? "";

  const isCompareTab = activeTab === "compare";
  const showCheckbox = isCompareTab || batchMode;

  return (
    <section className="bench-workbench">
      <header className="bench-header">
        <div className="settings-header">
          <h2>运行记录</h2>
          <p>实时追踪任务执行、查看判卷明细、预览产物、导出 Session 与多版本结果对比。</p>
        </div>

        <nav className="bench-tabs" aria-label="运行记录视图">
          <button
            type="button"
            className={activeTab === "detail" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => switchTab("detail")}
          >
            运行详情
          </button>
          <button
            type="button"
            className={activeTab === "compare" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => switchTab("compare")}
          >
            结果对比
            {compareIds.length > 0 ? (
              <span className="bench-tab-badge">{compareIds.length}</span>
            ) : null}
          </button>
        </nav>
      </header>

      <div className="bench-runs-layout">
        <div className="check-card bench-card">
          <header className="check-card-header">
            <div>
              <h3>运行历史</h3>
              <p className="check-card-subtitle">
                {isCompareTab
                  ? `勾选 2～4 条记录对比 · 已选 ${compareIds.length}/4`
                  : runs.length > 0
                    ? `${runs.length} 条记录 · 长按单条可删除`
                    : "0 条记录"}
              </p>
            </div>
            <div className="bench-inline-actions">
              {isCompareTab ? (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={quickSelectRecentCompare}
                  disabled={runs.length < 2}
                >
                  最近 2 条
                </button>
              ) : (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={toggleBatchMode}
                  disabled={!batchMode && runs.length === 0}
                >
                  {batchMode ? "取消批量" : "批量删除"}
                </button>
              )}
              <button type="button" className="ghost-button" onClick={() => void refresh()}>
                刷新
              </button>
            </div>
          </header>
          {loadError ? <p className="bench-error">{loadError}</p> : null}
          {!isCompareTab && batchMode ? (
            <div className="bench-batch-bar">
              <div className="bench-inline-actions">
                <button
                  type="button"
                  className="ghost-button"
                  onClick={toggleSelectAll}
                  disabled={deletableIds.size === 0 || deleting}
                >
                  {allChecked ? "取消全选" : "全选"}
                </button>
                <span className="bench-batch-count">已选 {validCheckedIds.length} 项</span>
              </div>
              <button
                type="button"
                className="danger-button"
                disabled={validCheckedIds.length === 0 || deleting}
                onClick={() => setConfirmDeleteIds(validCheckedIds)}
              >
                删除所选 ({validCheckedIds.length})
              </button>
            </div>
          ) : null}
          <ul className="bench-run-list">
            {runs.map((run) => {
              const isRunning = run.status === "running";
              const compareIndex = compareIds.indexOf(run.id);
              const isCompared = isCompareTab && compareIndex >= 0;
              const isChecked = isCompareTab ? isCompared : batchMode && validCheckedIds.includes(run.id);
              const isDisabled = isCompareTab
                ? !isCompared && compareIds.length >= 4
                : batchMode && isRunning;
              const itemClassName = [
                "bench-run-item",
                !showCheckbox && run.id === selectedId ? "is-active" : "",
                showCheckbox ? "is-batch" : "",
                isChecked ? "is-checked" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    className={itemClassName}
                    disabled={isDisabled}
                    aria-pressed={showCheckbox ? isChecked : undefined}
                    title={
                      isCompareTab && isDisabled
                        ? "最多同时对比 4 条记录"
                        : !isCompareTab && batchMode && isRunning
                          ? "运行中的任务请先取消后再删除"
                          : undefined
                    }
                    onPointerDown={(event) => handleItemPointerDown(event, run)}
                    onPointerMove={handleItemPointerMove}
                    onPointerUp={clearLongPressTimer}
                    onPointerLeave={clearLongPressTimer}
                    onPointerCancel={clearLongPressTimer}
                    onClick={() => {
                      if (isCompareTab) {
                        toggleCompareId(run.id);
                        return;
                      }
                      if (batchMode) {
                        toggleChecked(run.id);
                        return;
                      }
                      if (longPressTriggeredRef.current) {
                        longPressTriggeredRef.current = false;
                        return;
                      }
                      selectRun(run.id);
                    }}
                  >
                    {showCheckbox ? (
                      <span
                        className={isChecked ? "bench-run-check is-checked" : "bench-run-check"}
                        aria-hidden="true"
                      >
                        {isChecked ? "✓" : ""}
                      </span>
                    ) : null}
                    <span className={`bench-status is-${run.status}`}>{statusLabel(run.status)}</span>
                    <span className="bench-run-main">
                      <span className="bench-run-tasks">{run.taskIds.join(" · ") || "—"}</span>
                      <span className="bench-run-meta">
                        {run.model ?? "模型未知"} · {run.preset ?? "默认预设"} · {run.passed}/{run.totalTasks} · {formatDuration(run.elapsedMs)}
                      </span>
                    </span>
                    <span className="bench-run-aside">
                      {isCompared ? (
                        <span className={compareIndex === 0 ? "bench-run-order-badge is-baseline" : "bench-run-order-badge"}>
                          {compareIndex === 0 ? "基线" : `#${compareIndex + 1}`}
                        </span>
                      ) : null}
                      <span className="bench-run-time">{formatTime(run.startedAt)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
            {runs.length === 0 ? <li className="bench-empty">还没有运行记录</li> : null}
          </ul>
        </div>

        {isCompareTab ? (
          <RunCompareView
            platform={platform}
            runs={runs}
            compareIds={compareIds}
            onSetBaseline={setCompareBaseline}
            onRemoveRun={removeCompareRun}
            onQuickSelectRecent={quickSelectRecentCompare}
            onClearCompare={() => setCompareIds([])}
          />
        ) : (
        <div className="check-card bench-card bench-detail">
          <header className="check-card-header">
            <div>
              <h3>运行详情</h3>
              <p className="check-card-subtitle">
                {selected ? `${selected.id} · ${statusLabel(selected.status)}` : "选择一条运行记录"}
              </p>
            </div>
            <div className="bench-inline-actions">
              {selected?.status === "running" ? (
                <button type="button" className="danger-button" onClick={() => void cancelRun()}>
                  取消
                </button>
              ) : null}
              {selected ? (
                <button
                  type="button"
                  className="ghost-button"
                  disabled={selected.status === "running" || deleting}
                  title={selected.status === "running" ? "运行中的任务请先取消后再删除" : undefined}
                  onClick={() => setConfirmDeleteIds([selected.id])}
                >
                  删除记录
                </button>
              ) : null}
              {selected ? (
                <button type="button" className="ghost-button" onClick={() => void openDirectory()}>
                  打开目录
                </button>
              ) : null}
              {selected && selected.status !== "running" ? (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => void exportSessions()}
                  disabled={exporting}
                  title="把该运行的 session 镜像进 DSH home；需先关闭 DeepSeek Harness 桌面端"
                >
                  {exporting ? "导出中…" : "导出 Session"}
                </button>
              ) : null}
            </div>
          </header>

          {actionError ? <p className="bench-error">{actionError}</p> : null}

          {selected ? (
            <>
              <div className="bench-summary">
                <div><span>状态</span><strong>{statusLabel(selected.status)}</strong></div>
                <div><span>模型</span><strong>{selected.model ?? "—"}</strong></div>
                <div><span>预设</span><strong>{selected.preset ?? "—"}</strong></div>
                <div><span>通过</span><strong>{selected.passed}/{selected.totalTasks}</strong></div>
                <div><span>耗时</span><strong>{formatDuration(selected.elapsedMs)}</strong></div>
                <div><span>DSH</span><strong>{selected.appVersion ?? "—"}</strong></div>
              </div>
              {selected.totalTasks > 0 ? (
                <div className="bench-progress-wrap" aria-label="任务通过进度">
                  <div className="bench-progress-bar">
                    <span
                      className="bench-progress-pass"
                      style={{ width: `${(selected.passed / selected.totalTasks) * 100}%` }}
                    />
                    <span
                      className="bench-progress-fail"
                      style={{ width: `${(selected.failed / selected.totalTasks) * 100}%` }}
                    />
                  </div>
                  <span className="bench-progress-label">
                    {Math.round((selected.passed / selected.totalTasks) * 100)}% 通过
                  </span>
                </div>
              ) : null}
            </>
          ) : null}

          {exportMessage ? <p className="save-status">{exportMessage}</p> : null}
          {exportError ? <p className="bench-error">{exportError}</p> : null}

          {selected?.artifactDir ? (
            <p className="bench-path">
              <span>产物</span>
              <code title={selected.artifactDir}>{selected.artifactDir}</code>
            </p>
          ) : null}

          {selected?.error ? <p className="bench-error">{selected.error}</p> : null}

          {detail?.tasks.length ? (
            <div className="bench-task-results">
              {detail.tasks.map((task) => (
                <article key={task.taskId} className={`bench-result ${taskClass(task)}`}>
                  <header className="bench-result-header">
                    <div>
                      <h4>{task.title || task.taskId}</h4>
                      <p className="bench-result-meta">
                        {task.taskId} · {formatDuration(task.elapsedMs)} · {formatTokens(task.totalTokens)} tok ·
                        {" "}{task.turns} 轮 / {task.steps} 步
                        {task.attempts.length > 1
                          ? ` · ${task.passedCount}/${task.attempts.length} 次通过`
                          : ""}
                      </p>
                    </div>
                    <span className="bench-verdict">{taskVerdict(task)}</span>
                  </header>
                  {task.prompt ? (
                    <details className="bench-prompt">
                      <summary>Prompt</summary>
                      <pre>{task.prompt}</pre>
                    </details>
                  ) : null}
                  <ul className="bench-check-list">
                    {task.verify.checks.map((check, index) => (
                      <li key={`${check.type}-${index}`} className={check.passed ? "bench-check is-pass" : "bench-check is-fail"}>
                        <span className="bench-check-mark">{check.passed ? "✓" : "✗"}</span>
                        <span className="bench-check-name">{check.type}{check.path ? ` ${check.path}` : ""}</span>
                        <span className="bench-check-detail">{check.detail}</span>
                      </li>
                    ))}
                    {task.verify.checks.length === 0 ? <li className="bench-empty">没有检查记录</li> : null}
                  </ul>
                  {task.transcriptPath ? (
                    <ArtifactPreview
                      platform={platform}
                      runId={selected?.id ?? ""}
                      taskId={task.taskId}
                      kind="transcript"
                      label="Transcript"
                    />
                  ) : null}
                  {task.verify.checks
                    .filter((check) => check.path !== null && check.path !== "")
                    .map((check, index) => (
                      <ArtifactPreview
                        key={`${check.type}-${check.path}-${index}`}
                        platform={platform}
                        runId={selected?.id ?? ""}
                        taskId={task.taskId}
                        kind="answer"
                        path={check.path ?? undefined}
                        label={`文件预览 ${check.path ?? ""}`}
                      />
                    ))}
                  {task.error ? <p className="bench-error">{task.error}</p> : null}
                  <details className="bench-paths">
                    <summary>路径</summary>
                    <pre>{[
                      `workspace: ${task.workspace}`,
                      `session: ${task.sessionPath ?? "—"}`,
                      `transcript: ${task.transcriptPath || "—"}`,
                    ].join("\n")}</pre>
                  </details>
                </article>
              ))}
            </div>
          ) : (
            <p className="bench-empty">
              {selected?.status === "running"
                ? "运行中；任务结果会在 runner 结束后导入。"
                : selected ? "没有任务结果" : "选择左侧运行记录查看详情。"}
            </p>
          )}

          {parsedEvents.length > 0 ? (
            <details className="bench-events" open={selected?.status === "running"}>
              <summary>
                事件（{parsedEvents.length}
                {allEventsActive ? "，完整历史" : "，最近 200 条"}）
              </summary>
              <ul>
                {parsedEvents.map((event, index) => {
                  const tone = eventKindTone(event.kind);
                  return (
                    <li key={`${event.kind}-${index}`}>
                      <span className="bench-event-time">{formatTime(event.at ?? null)}</span>
                      <span className={tone ? `bench-event-kind ${tone}` : "bench-event-kind"}>
                        {event.kind}
                      </span>
                      {event.taskId ? <span className="bench-event-task">{event.taskId}</span> : null}
                      {event.detail ? <span className="bench-event-detail">{event.detail}</span> : null}
                    </li>
                  );
                })}
              </ul>
              {selected ? (
                <div className="bench-inline-actions">
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => void loadAllEvents()}
                    disabled={loadingEvents || allEventsActive}
                  >
                    {loadingEvents
                      ? "加载中…"
                      : allEventsActive
                        ? "已显示完整历史"
                        : "加载全部事件（最多 5000 条）"}
                  </button>
                </div>
              ) : null}
            </details>
          ) : null}
        </div>
        )}
      </div>

      {longPressRun ? (
        <div
          className="confirm-backdrop"
          onClick={() => setLongPressRun(null)}
        >
          <div
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="run-action-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="run-action-title">运行记录操作</h3>
            <p>
              {longPressRun.taskIds.join(" · ") || longPressRun.id}（{longPressRun.model ?? "模型未知"} ·{" "}
              {statusLabel(longPressRun.status)}）
            </p>
            {longPressRun.status === "running" ? (
              <p className="bench-error">运行中的任务请先在右侧取消后再删除。</p>
            ) : null}
            <div className="confirm-actions">
              <button
                type="button"
                className="ghost-button"
                onClick={() => setLongPressRun(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="ghost-button"
                onClick={() => {
                  const target = longPressRun;
                  setLongPressRun(null);
                  setBatchMode(true);
                  setCheckedIds(target.status === "running" ? [] : [target.id]);
                }}
              >
                批量选择
              </button>
              <button
                type="button"
                className="danger-button"
                disabled={longPressRun.status === "running"}
                onClick={() => {
                  const targetId = longPressRun.id;
                  setLongPressRun(null);
                  setConfirmDeleteIds([targetId]);
                }}
              >
                删除此记录
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmDeleteIds && confirmDeleteIds.length > 0 ? (
        <div
          className="confirm-backdrop"
          onClick={() => {
            if (!deleting) setConfirmDeleteIds(null);
          }}
        >
          <div
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-confirm-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="delete-confirm-title">
              {confirmDeleteIds.length === 1 ? "删除运行记录" : "批量删除运行记录"}
            </h3>
            <p>
              {confirmDeleteIds.length === 1
                ? `确定删除运行记录「${confirmTargetLabel}」吗？同时会清理对应的产物目录，删除后无法恢复。`
                : `确定删除选中的 ${confirmDeleteIds.length} 条运行记录吗？同时会清理对应的产物目录，删除后无法恢复。`}
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="ghost-button"
                disabled={deleting}
                onClick={() => setConfirmDeleteIds(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="danger-button"
                autoFocus
                disabled={deleting}
                onClick={() => void executeDeleteRuns(confirmDeleteIds)}
              >
                {deleting ? "删除中…" : "确定删除"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
