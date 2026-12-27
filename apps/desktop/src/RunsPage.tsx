import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchEvent,
  BenchmarkArtifactReadRes,
  BenchmarkExportSessionRes,
  BenchmarkRun,
  BenchmarkRunDetail,
  BenchmarkRunEventsRes,
  BenchmarkTask,
  TestPreset,
} from "@app/shared";
import {
  collectBaselineNames,
  isBaselineRun,
  runPluginTags,
  runPresetDisplayName,
  runSuiteTag,
} from "./presetHelpers";

interface RunsPageProps {
  platform: Platform;
  active?: boolean;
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
  taskIds?: string[];
  at?: string;
  detail?: string;
  worker?: number;
  attempt?: number;
  retry?: number;
  ok?: boolean;
  cancelled?: boolean;
  tokens?: number;
  passed?: number;
  attempts?: number;
  reason?: string;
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
          taskIds: Array.isArray(record.taskIds)
            ? record.taskIds.filter((item): item is string => typeof item === "string")
            : undefined,
          at: typeof record.at === "string" ? record.at : undefined,
          detail: typeof record.error === "string" ? record.error : undefined,
          worker: typeof record.worker === "number" ? record.worker : undefined,
          attempt: typeof record.attempt === "number" ? record.attempt : undefined,
          retry: typeof record.retry === "number" ? record.retry : undefined,
          ok: typeof record.ok === "boolean" ? record.ok : undefined,
          cancelled: typeof record.cancelled === "boolean" ? record.cancelled : undefined,
          tokens: typeof record.tokens === "number" ? record.tokens : undefined,
          passed: typeof record.passed === "number" ? record.passed : undefined,
          attempts: typeof record.attempts === "number" ? record.attempts : undefined,
          reason: typeof record.reason === "string" ? record.reason : undefined,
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

type LiveTaskStatus = "pending" | "running" | "passed" | "failed" | "cancelled";

interface LiveTaskEntry {
  taskId: string;
  status: LiveTaskStatus;
  phase: string;
  worker: number | null;
  elapsedMs: number | null;
  tokens: number | null;
  taskDetail: BenchmarkTask | null;
  events: ParsedEvent[];
}

const LIVE_STATUS_LABELS: Record<LiveTaskStatus, string> = {
  pending: "排队中",
  running: "运行中",
  passed: "PASS",
  failed: "FAIL",
  cancelled: "CANCEL",
};

function parseTimestampMs(value?: string): number | null {
  if (!value) return null;
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

function deriveLiveTasks(
  selected: BenchmarkRun | null,
  detail: BenchmarkRunDetail | null,
  events: readonly ParsedEvent[],
  nowMs: number,
): LiveTaskEntry[] {
  if (!selected) return [];
  const detailMap = new Map<string, BenchmarkTask>();
  for (const task of detail?.tasks ?? []) {
    detailMap.set(task.taskId, task);
  }
  const orderedIds: string[] = [...selected.taskIds];
  for (const task of detail?.tasks ?? []) {
    if (!orderedIds.includes(task.taskId)) orderedIds.push(task.taskId);
  }

  const eventsByTask = new Map<string, ParsedEvent[]>();
  for (const event of events) {
    if (!event.taskId) continue;
    const list = eventsByTask.get(event.taskId) ?? [];
    list.push(event);
    eventsByTask.set(event.taskId, list);
  }

  const runStillActive = selected.status === "running";
  let latestRunStartTaskIds: Set<string> | null = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev.kind === "run_start" && ev.taskIds && ev.taskIds.length > 0) {
      latestRunStartTaskIds = new Set(ev.taskIds);
      break;
    }
  }

  return orderedIds.map((taskId) => {
    const taskDetail = detailMap.get(taskId) ?? null;
    const taskEvents = eventsByTask.get(taskId) ?? [];
    const inActiveBatch =
      runStillActive && (latestRunStartTaskIds === null || latestRunStartTaskIds.has(taskId));

    if (taskDetail) {
      const status: LiveTaskStatus = taskDetail.cancelled
        ? "cancelled"
        : taskDetail.ok
          ? "passed"
          : "failed";
      return {
        taskId,
        status,
        phase: taskDetail.cancelled ? "已取消" : taskDetail.ok ? "已通过" : "验证未通过",
        worker: taskEvents.find((e) => e.worker !== undefined)?.worker ?? null,
        elapsedMs: taskDetail.elapsedMs,
        tokens: taskDetail.totalTokens,
        taskDetail,
        events: taskEvents,
      };
    }

    let worker: number | null = null;
    let startedAtMs: number | null = null;
    let endedAtMs: number | null = null;
    let status: LiveTaskStatus = "pending";
    let phase = inActiveBatch ? "排队等待" : "未执行";
    let tokens: number | null = null;

    for (const ev of taskEvents) {
      if (ev.worker !== undefined) worker = ev.worker;
      if (ev.tokens !== undefined) tokens = ev.tokens;
      const ts = parseTimestampMs(ev.at);

      switch (ev.kind) {
        case "prepare_workspace":
          if (ts !== null && startedAtMs === null) startedAtMs = ts;
          status = "running";
          phase = "准备仓库中…";
          break;
        case "task_start":
          if (ts !== null && startedAtMs === null) startedAtMs = ts;
          status = "running";
          phase = "启动中";
          break;
        case "attempt_start":
          if (ts !== null && startedAtMs === null) startedAtMs = ts;
          status = "running";
          phase = "准备会话";
          break;
        case "session_created":
          status = "running";
          phase = "会话已创建";
          break;
        case "prompt_sent":
          status = "running";
          phase = "模型执行中";
          break;
        case "turn_end":
          status = "running";
          phase = "判卷中";
          break;
        case "verify":
          status = "running";
          phase = ev.passed ? "判卷通过" : "判卷未通过";
          break;
        case "attempt_error":
          phase = "执行出错";
          break;
        case "attempt_retry":
          status = "running";
          phase = ev.retry ? `失败重试中（第 ${ev.retry} 次）` : "失败重试中";
          break;
        case "task_cancel_requested":
          status = "running";
          phase = "正在停止…";
          break;
        case "task_end":
          if (ts !== null) endedAtMs = ts;
          if (ev.cancelled) {
            status = "cancelled";
            phase = "已取消";
          } else if (ev.ok) {
            status = "passed";
            phase = "已通过";
          } else {
            status = "failed";
            phase = "未通过";
          }
          break;
        default:
          break;
      }
    }

    if (!runStillActive && status === "running") {
      status = selected.status === "cancelled" ? "cancelled" : "failed";
      phase = selected.status === "cancelled" ? "已取消" : "运行中断";
    }

    let elapsedMs: number | null = null;
    if (startedAtMs !== null) {
      const end = endedAtMs ?? (status === "running" ? nowMs : null);
      if (end !== null && end >= startedAtMs) {
        elapsedMs = end - startedAtMs;
      }
    }

    return {
      taskId,
      status,
      phase,
      worker,
      elapsedMs,
      tokens,
      taskDetail: null,
      events: taskEvents,
    };
  });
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

export function RunsPage({ platform, active = true, focusRunId }: RunsPageProps) {
  const enabled = platform.capabilities.benchmark;
  const [runs, setRuns] = useState<BenchmarkRun[]>([]);
  const [presets, setPresets] = useState<TestPreset[]>([]);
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
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [rerunningTaskId, setRerunningTaskId] = useState<string | null>(null);
  const [stoppingTaskId, setStoppingTaskId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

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

  const baselineNames = useMemo(() => collectBaselineNames(presets), [presets]);

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled || busy.current) return;
    busy.current = true;
    try {
      const [list, presetList] = await Promise.all([
        platform.rpc<BenchmarkRun[]>("benchmark_run_list"),
        platform.rpc<TestPreset[]>("test_preset_list").catch(() => [] as TestPreset[]),
      ]);
      setRuns(list);
      setPresets(presetList);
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
    if (!enabled || !active) return;
    void refresh();
  }, [enabled, active, refresh]);

  useEffect(() => {
    if (!enabled || !focusRunId) return;
    selectedRef.current = focusRunId;
    setSelectedId(focusRunId);
    setAllEvents(null);
    setAllEventsRunId(null);
    void refresh();
  }, [enabled, focusRunId, refresh]);

  function selectRun(id: string) {
    selectedRef.current = id;
    setSelectedId(id);
    setAllEvents(null);
    setAllEventsRunId(null);
    setExpandedTaskId(null);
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

  async function stopTask(taskId: string) {
    if (!selected || stoppingTaskId !== null) return;
    setStoppingTaskId(taskId);
    setActionError(null);
    try {
      await platform.rpc("benchmark_task_cancel", {
        runId: selected.id,
        taskId,
      });
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setStoppingTaskId(null);
    }
  }

  async function rerunTask(taskId: string) {
    if (!selected || rerunningTaskId !== null) return;
    setRerunningTaskId(taskId);
    setActionError(null);
    try {
      await platform.rpc("benchmark_task_rerun", {
        runId: selected.id,
        taskId,
      });
      setAllEvents(null);
      setAllEventsRunId(null);
      setExpandedTaskId(null);
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setRerunningTaskId(null);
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

  useEffect(() => {
    if (selected?.status !== "running") return;
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [selected?.status]);

  const liveTasks = useMemo(
    () => deriveLiveTasks(selected, detail, parsedEvents, nowMs),
    [selected, detail, parsedEvents, nowMs],
  );
  const liveTotal = liveTasks.length;
  const livePassed = liveTasks.filter((t) => t.status === "passed").length;
  const liveFailed = liveTasks.filter((t) => t.status === "failed" || t.status === "cancelled").length;
  const liveRunning = liveTasks.filter((t) => t.status === "running").length;
  const liveDone = livePassed + liveFailed;

  const deletableIds = new Set(runs.filter((run) => run.status !== "running").map((run) => run.id));
  const validCheckedIds = checkedIds.filter((id) => deletableIds.has(id));
  const allChecked = deletableIds.size > 0 && validCheckedIds.length === deletableIds.size;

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
    if (batchMode || event.button !== 0) return;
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

  return (
    <section className="bench-workbench">
      <header className="bench-header">
        <div className="settings-header">
          <h2>运行记录</h2>
          <p>实时追踪任务执行、查看判卷明细、预览产物与导出 Session。</p>
        </div>
      </header>

      <div className="bench-runs-layout">
        <div className="check-card bench-card">
          <header className="check-card-header">
            <div>
              <h3>运行历史</h3>
              <p className="check-card-subtitle">
                {runs.length > 0 ? `${runs.length} 条记录 · 长按单条可删除` : "0 条记录"}
              </p>
            </div>
            <div className="bench-inline-actions">
              <button
                type="button"
                className="ghost-button"
                onClick={toggleBatchMode}
                disabled={!batchMode && runs.length === 0}
              >
                {batchMode ? "取消批量" : "批量删除"}
              </button>
              <button type="button" className="ghost-button" onClick={() => void refresh()}>
                刷新
              </button>
            </div>
          </header>
          {loadError ? <p className="bench-error">{loadError}</p> : null}
          {batchMode ? (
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
              const isChecked = batchMode && validCheckedIds.includes(run.id);
              const isDisabled = batchMode && isRunning;
              const itemClassName = [
                "bench-run-item",
                !batchMode && run.id === selectedId ? "is-active" : "",
                batchMode ? "is-batch" : "",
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
                    aria-pressed={batchMode ? isChecked : undefined}
                    title={
                      batchMode && isRunning
                        ? "运行中的任务请先取消后再删除"
                        : undefined
                    }
                    onPointerDown={(event) => handleItemPointerDown(event, run)}
                    onPointerMove={handleItemPointerMove}
                    onPointerUp={clearLongPressTimer}
                    onPointerLeave={clearLongPressTimer}
                    onPointerCancel={clearLongPressTimer}
                    onClick={() => {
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
                    {batchMode ? (
                      <span
                        className={isChecked ? "bench-run-check is-checked" : "bench-run-check"}
                        aria-hidden="true"
                      >
                        {isChecked ? "✓" : ""}
                      </span>
                    ) : null}
                    <span className={`bench-status is-${run.status}`}>{statusLabel(run.status)}</span>
                    <span className="bench-run-main">
                      {(() => {
                        const baseline = isBaselineRun(run, baselineNames);
                        const plugins = runPluginTags(run, presets);
                        const suite = runSuiteTag(run);
                        return (
                          <span className="bench-run-badge-row">
                            <span className={`suite-tag ${suite.className}`}>{suite.label}</span>
                            {baseline ? <span className="baseline-tag">基准测试</span> : null}
                            {plugins.map((plugin) => (
                              <span key={plugin} className="plugin-tag">
                                {plugin}
                              </span>
                            ))}
                          </span>
                        );
                      })()}
                      <span className="bench-run-tasks">{run.taskIds.join(" · ") || "—"}</span>
                      <span className="bench-run-meta">
                        {run.model ?? "模型未知"} · {runPresetDisplayName(run)} · {run.passed}/{run.totalTasks} · {formatDuration(run.elapsedMs)}
                      </span>
                    </span>
                    <span className="bench-run-aside">
                      <span className="bench-run-time">{formatTime(run.startedAt)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
            {runs.length === 0 ? <li className="bench-empty">还没有运行记录</li> : null}
          </ul>
        </div>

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
                <div>
                  <span>预设</span>
                  <strong className="bench-summary-preset">
                    <span>{runPresetDisplayName(selected)}</span>
                    <span className={`suite-tag ${runSuiteTag(selected).className}`}>
                      {runSuiteTag(selected).label}
                    </span>
                    {isBaselineRun(selected, baselineNames) ? (
                      <span className="baseline-tag">基准测试</span>
                    ) : null}
                    {runPluginTags(selected, presets).map((plugin) => (
                      <span key={plugin} className="plugin-tag">
                        {plugin}
                      </span>
                    ))}
                  </strong>
                </div>
                <div><span>通过</span><strong>{selected.passed}/{selected.totalTasks}</strong></div>
                <div><span>耗时</span><strong>{formatDuration(selected.elapsedMs)}</strong></div>
                <div><span>DSH</span><strong>{selected.appVersion ?? "—"}</strong></div>
              </div>
              {liveTotal > 0 ? (
                <div className="bench-progress-wrap" aria-label="任务执行进度">
                  <div className="bench-progress-bar">
                    <span
                      className="bench-progress-pass"
                      style={{ width: `${(livePassed / liveTotal) * 100}%` }}
                    />
                    <span
                      className="bench-progress-running"
                      style={{ width: `${(liveRunning / liveTotal) * 100}%` }}
                    />
                    <span
                      className="bench-progress-fail"
                      style={{ width: `${(liveFailed / liveTotal) * 100}%` }}
                    />
                  </div>
                  <span className="bench-progress-label">
                    {selected.status === "running"
                      ? `运行中 ${liveRunning} · 已完成 ${liveDone} / ${liveTotal}`
                      : `${Math.round((livePassed / liveTotal) * 100)}% 通过（${livePassed}/${liveTotal}）`}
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

          {liveTasks.length > 0 ? (
            <div className="bench-live-board" aria-label="任务执行状态">
              {liveTasks.map((entry) => {
                const isExpanded = expandedTaskId === entry.taskId;
                const task = entry.taskDetail;
                return (
                  <article
                    key={entry.taskId}
                    className={`bench-live-card is-${entry.status}${isExpanded ? " is-expanded" : ""}`}
                  >
                    <button
                      type="button"
                      className="bench-live-card-head"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedTaskId((prev) => (prev === entry.taskId ? null : entry.taskId))
                      }
                    >
                      <span className={`bench-live-status is-${entry.status}`}>
                        <span className="bench-live-dot" aria-hidden="true" />
                        <span>{LIVE_STATUS_LABELS[entry.status]}</span>
                      </span>

                      <span className="bench-live-main">
                        <span className="bench-live-title">
                          {task?.title ? `${task.title} · ` : ""}
                          <span className="bench-live-id">{entry.taskId}</span>
                        </span>
                        <span className="bench-live-meta">
                          {entry.phase}
                          {entry.worker !== null ? (
                            <span className="bench-live-worker">Worker #{entry.worker}</span>
                          ) : null}
                          {task ? ` · ${task.turns} 轮 / ${task.steps} 步` : null}
                          {task && task.attempts.length > 1
                            ? ` · ${task.passedCount}/${task.attempts.length} 次通过`
                            : null}
                        </span>
                      </span>

                      <span className="bench-live-metrics">
                        <span className="bench-live-metric">{formatDuration(entry.elapsedMs)}</span>
                        {entry.tokens !== null ? (
                          <span className="bench-live-metric is-dim">{formatTokens(entry.tokens)} tok</span>
                        ) : null}
                        {selected?.status === "running" && entry.status === "running" ? (
                          <span
                            role="button"
                            tabIndex={0}
                            className="ghost-button bench-stop-btn"
                            aria-disabled={stoppingTaskId !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (stoppingTaskId === null) void stopTask(entry.taskId);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                event.stopPropagation();
                                if (stoppingTaskId === null) void stopTask(entry.taskId);
                              }
                            }}
                          >
                            {stoppingTaskId === entry.taskId ? "停止中…" : "停止"}
                          </span>
                        ) : null}
                        {selected &&
                        selected.status !== "running" &&
                        (entry.status === "failed" || entry.status === "cancelled") ? (
                          <span
                            role="button"
                            tabIndex={0}
                            className="ghost-button bench-rerun-btn"
                            aria-disabled={rerunningTaskId !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (rerunningTaskId === null) void rerunTask(entry.taskId);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                event.stopPropagation();
                                if (rerunningTaskId === null) void rerunTask(entry.taskId);
                              }
                            }}
                          >
                            {rerunningTaskId === entry.taskId ? "启动中…" : "重跑"}
                          </span>
                        ) : null}
                      </span>

                      <span className={`bench-live-chevron${isExpanded ? " is-open" : ""}`} aria-hidden="true">
                        ▸
                      </span>
                    </button>

                    {isExpanded ? (
                      <div className="bench-live-task-detail">
                        {task ? (
                          <>
                            {task.prompt ? (
                              <details className="bench-prompt">
                                <summary>Prompt</summary>
                                <pre>{task.prompt}</pre>
                              </details>
                            ) : null}
                            <ul className="bench-check-list">
                              {task.verify.checks.map((check, index) => (
                                <li
                                  key={`${check.type}-${index}`}
                                  className={check.passed ? "bench-check is-pass" : "bench-check is-fail"}
                                >
                                  <span className="bench-check-mark">{check.passed ? "✓" : "✗"}</span>
                                  <span className="bench-check-name">
                                    {check.type}
                                    {check.path ? ` ${check.path}` : ""}
                                  </span>
                                  <span className="bench-check-detail">{check.detail}</span>
                                </li>
                              ))}
                              {task.verify.checks.length === 0 ? (
                                <li className="bench-empty">没有检查记录</li>
                              ) : null}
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
                              <pre>
                                {[
                                  `workspace: ${task.workspace}`,
                                  `session: ${task.sessionPath ?? "—"}`,
                                  `transcript: ${task.transcriptPath || "—"}`,
                                ].join("\n")}
                              </pre>
                            </details>
                          </>
                        ) : entry.events.length > 0 ? (
                          <ul className="bench-event-list">
                            {entry.events.map((ev, idx) => (
                              <li key={`${ev.at ?? idx}-${idx}`} className={`bench-event-row ${eventKindTone(ev.kind)}`}>
                                <span className="bench-event-kind">{ev.kind}</span>
                                <span className="bench-event-detail">
                                  {ev.detail ?? (ev.worker ? `Worker #${ev.worker}` : ev.reason ?? "—")}
                                </span>
                                <span className="bench-event-time">{formatTime(ev.at ?? null)}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="bench-empty">该任务正在排队等待空闲 Worker，暂无事件记录。</p>
                        )}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          ) : (
            <p className="bench-empty">
              {selected ? "没有任务结果" : "选择左侧运行记录查看详情。"}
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
