import { useCallback, useEffect, useRef, useState } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchEvent,
  BenchmarkArtifactReadRes,
  BenchmarkExportSessionRes,
  BenchmarkProfileInspect,
  BenchmarkRun,
  BenchmarkRunDetail,
  BenchmarkRunEventsRes,
  BenchmarkRunStartRes,
  BenchmarkSettings,
  BenchmarkTask,
  BenchmarkTaskCatalogItem,
} from "@app/shared";

interface BenchmarksPageProps {
  platform: Platform;
}

const PRESET_OPTIONS = [
  { value: "OPS (PTC)", label: "OPS (PTC)" },
  { value: "PTC 模式", label: "PTC 模式" },
  { value: "", label: "默认（当前 seat）" },
] as const;

const EMPTY_BENCH_SETTINGS: BenchmarkSettings = {
  sourceHome: null,
  dshExe: null,
  runnerPath: null,
  artifactRoot: null,
  defaultPreset: null,
  defaultTimeoutMs: null,
  retainRuns: 10,
};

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


type BenchTab = "launch" | "runs" | "settings";

export function BenchmarksPage({ platform }: BenchmarksPageProps) {
  const enabled = platform.capabilities.benchmark;
  const [activeTab, setActiveTab] = useState<BenchTab>("launch");
  const [runs, setRuns] = useState<BenchmarkRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const [detail, setDetail] = useState<BenchmarkRunDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const busy = useRef(false);

  const [catalog, setCatalog] = useState<BenchmarkTaskCatalogItem[]>([]);
  const [tasks, setTasks] = useState<string[]>([]);
  const [preset, setPreset] = useState("OPS (PTC)");
  const [timeoutSeconds, setTimeoutSeconds] = useState("");
  const [sourceHome, setSourceHome] = useState("");
  const [minimize, setMinimize] = useState(true);
  const [costConfirmed, setCostConfirmed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [settingsDraft, setSettingsDraft] = useState<BenchmarkSettings>(EMPTY_BENCH_SETTINGS);
  const [settingsTimeoutSeconds, setSettingsTimeoutSeconds] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [inspect, setInspect] = useState<BenchmarkProfileInspect | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [allEvents, setAllEvents] = useState<string[] | null>(null);
  const [allEventsRunId, setAllEventsRunId] = useState<string | null>(null);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled || busy.current) return;
    busy.current = true;
    try {
      const list = await platform.rpc<BenchmarkRun[]>("benchmark_run_list");
      setRuns(list);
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
    let active = true;
    Promise.all([
      platform.rpc<BenchmarkTaskCatalogItem[]>("benchmark_task_catalog"),
      platform.rpc<BenchmarkSettings>("benchmark_settings_get"),
    ])
      .then(([items, saved]) => {
        if (!active) return;
        setCatalog(items);
        setTasks(items.map((item) => item.id));
        setSettingsDraft(saved);
        setPreset(saved.defaultPreset ?? "OPS (PTC)");
        setTimeoutSeconds(
          saved.defaultTimeoutMs === null ? "" : String(Math.round(saved.defaultTimeoutMs / 1000)),
        );
        setSettingsTimeoutSeconds(
          saved.defaultTimeoutMs === null ? "" : String(Math.round(saved.defaultTimeoutMs / 1000)),
        );
        setSourceHome(saved.sourceHome ?? "");
      })
      .catch((error) => {
        if (active) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      active = false;
    };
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

  function selectRun(id: string) {
    selectedRef.current = id;
    setSelectedId(id);
    setAllEvents(null);
    setAllEventsRunId(null);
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

  function toggleTask(id: string) {
    setTasks((current) => current.includes(id)
      ? current.filter((value) => value !== id)
      : [...current, id]);
  }

  async function startRun() {
    if (tasks.length === 0) {
      setActionError("至少选择一个任务");
      return;
    }
    if (!costConfirmed) {
      setActionError("请先确认真实模型调用费用");
      return;
    }
    const timeoutNumber = timeoutSeconds.trim() === "" ? null : Number(timeoutSeconds);
    if (timeoutNumber !== null && (!Number.isFinite(timeoutNumber) || timeoutNumber <= 0)) {
      setActionError("超时必须是正数秒");
      return;
    }
    setStarting(true);
    setActionError(null);
    try {
      const response = await platform.rpc<BenchmarkRunStartRes>("benchmark_run_start", {
        tasks,
        preset: preset === "" ? null : preset,
        sourceHome: sourceHome.trim() === "" ? null : sourceHome.trim(),
        timeoutMs: timeoutNumber === null ? null : Math.round(timeoutNumber * 1000),
        minimize,
      });
      selectedRef.current = response.runId;
      setSelectedId(response.runId);
      setCostConfirmed(false);
      setActiveTab("runs");
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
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

  async function deleteRun() {
    if (selectedId === null) return;
    setActionError(null);
    try {
      await platform.rpc("benchmark_run_delete", { runId: selectedId });
      selectedRef.current = null;
      setDetail(null);
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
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

  function updateSettingsDraft(patch: Partial<BenchmarkSettings>) {
    setSettingsDraft((current) => ({ ...current, ...patch }));
    setSettingsMessage(null);
    setSettingsError(null);
  }

  async function saveSettings() {
    const timeoutNumber = settingsTimeoutSeconds.trim() === ""
      ? null
      : Number(settingsTimeoutSeconds);
    if (timeoutNumber !== null && (!Number.isFinite(timeoutNumber) || timeoutNumber <= 0)) {
      setSettingsError("默认超时必须是正数秒");
      return;
    }
    setSavingSettings(true);
    setSettingsMessage(null);
    setSettingsError(null);
    try {
      const saved = await platform.rpc<BenchmarkSettings>("benchmark_settings_set", {
        settings: {
          ...settingsDraft,
          defaultTimeoutMs: timeoutNumber === null ? null : Math.round(timeoutNumber * 1000),
        },
      });
      setSettingsDraft(saved);
      setPreset(saved.defaultPreset ?? "OPS (PTC)");
      setTimeoutSeconds(
        saved.defaultTimeoutMs === null ? "" : String(Math.round(saved.defaultTimeoutMs / 1000)),
      );
      setSettingsTimeoutSeconds(
        saved.defaultTimeoutMs === null ? "" : String(Math.round(saved.defaultTimeoutMs / 1000)),
      );
      setSourceHome(saved.sourceHome ?? "");
      setSettingsMessage("已保存；新发起的运行会使用这些默认值");
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingSettings(false);
    }
  }

  async function inspectProfile() {
    setInspecting(true);
    setInspectError(null);
    try {
      setInspect(await platform.rpc<BenchmarkProfileInspect>("benchmark_profile_inspect", {
        sourceHome: sourceHome.trim() === "" ? null : sourceHome.trim(),
      }));
    } catch (error) {
      setInspect(null);
      setInspectError(error instanceof Error ? error.message : String(error));
    } finally {
      setInspecting(false);
    }
  }


  if (!enabled) {
    return (
      <section className="benchmarks-page">
        <div className="check-card bench-card">
          <h2>性能测试</h2>
          <p className="bench-empty">
            基准运行需要 Tauri 桌面宿主。浏览器预览使用内存宿主，不能启动 DeepSeek Harness。
            请使用 <code>npm run tauri:dev</code>。
          </p>
        </div>
      </section>
    );
  }

  const allEventsActive = allEvents !== null && allEventsRunId === selectedId;
  const eventLines = allEventsActive ? allEvents : detail?.events ?? [];
  const parsedEvents = parseEvents(eventLines);
  const selected = runs.find((run) => run.id === selectedId) ?? null;
  const runningCount = runs.filter((run) => run.status === "running").length;

  return (
    <section className="bench-workbench">
      <header className="bench-header">
        <div className="settings-header">
          <h2>性能测试</h2>
          <p>发起隔离评测任务、实时追踪运行详情与管理默认参数。</p>
        </div>

        <nav className="bench-tabs" aria-label="性能测试工作区视图">
          <button
            type="button"
            className={activeTab === "launch" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("launch")}
          >
            发起运行
          </button>
          <button
            type="button"
            className={activeTab === "runs" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("runs")}
          >
            {runningCount > 0 ? <span className="bench-tab-dot" aria-hidden="true" /> : null}
            运行与详情
            <span className="bench-tab-badge">{runs.length}</span>
          </button>
          <button
            type="button"
            className={activeTab === "settings" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("settings")}
          >
            默认配置
          </button>
        </nav>
      </header>

      {activeTab === "launch" ? (
        <form
          className="bench-launch-grid"
          onSubmit={(event) => {
            event.preventDefault();
            void startRun();
          }}
        >
          <section className="check-card bench-card" aria-label="选择评测任务">
            <header className="check-card-header">
              <div>
                <h3>选择评测任务</h3>
                <p className="check-card-subtitle">
                  已选 {tasks.length} / {catalog.length} 个确定性基准任务
                </p>
              </div>
              <div className="bench-inline-actions">
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => setTasks(catalog.map((task) => task.id))}
                >
                  全选
                </button>
                <button type="button" className="ghost-button" onClick={() => setTasks([])}>
                  清空
                </button>
              </div>
            </header>

            <div className="bench-task-grid">
              {catalog.map((task) => {
                const checked = tasks.includes(task.id);
                return (
                  <label
                    key={task.id}
                    className={checked ? "bench-task-card is-selected" : "bench-task-card"}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTask(task.id)}
                    />
                    <span className="bench-task-card-body">
                      <span className="bench-task-id">{task.id}</span>
                      <span className="bench-task-title" title={task.title}>
                        {task.title}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {catalog.length === 0 ? (
              <p className="bench-empty">任务目录为空；Tauri 宿主未返回 bench/tasks。</p>
            ) : null}
          </section>

          <section className="check-card bench-card" aria-label="运行参数与启动">
            <header className="check-card-header">
              <div>
                <h3>运行参数与启动</h3>
                <p className="check-card-subtitle">
                  启动隔离的 DeepSeek Harness 实例；真实调用模型会产生费用
                </p>
              </div>
            </header>

            <div className="bench-form">
              <div className="bench-field-row">
                <label className="bench-field">
                  <span className="bench-label">Agent 预设</span>
                  <select value={preset} onChange={(event) => setPreset(event.target.value)}>
                    {PRESET_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                    {PRESET_OPTIONS.some((option) => option.value === preset) ? null : (
                      <option value={preset}>{preset}</option>
                    )}
                  </select>
                </label>

                <label className="bench-field">
                  <span className="bench-label">单任务超时（秒）</span>
                  <input
                    type="number"
                    min="1"
                    placeholder="留空用任务默认"
                    value={timeoutSeconds}
                    onChange={(event) => setTimeoutSeconds(event.target.value)}
                  />
                </label>
              </div>

              <div className="bench-field">
                <span className="bench-label">DSH_HOME（留空使用默认 / ~/.dsh）</span>
                <div className="bench-input-group">
                  <input
                    type="text"
                    placeholder="C:\\Users\\you\\.dsh"
                    value={sourceHome}
                    onChange={(event) => {
                      setSourceHome(event.target.value);
                      setInspect(null);
                    }}
                  />
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => void inspectProfile()}
                    disabled={inspecting}
                  >
                    {inspecting ? "检测中…" : "检测 profile"}
                  </button>
                </div>
                {inspect ? (
                  <p className={inspect.hasCredentials ? "save-status" : "save-status is-error"}>
                    {inspect.exists ? "home 存在" : "home 不存在"} · {inspect.hasCredentials ? "凭据就绪" : "缺少 .credentials.yaml"}
                    {inspect.provider ? ` · ${inspect.provider}` : ""}
                    {inspect.model ? ` / ${inspect.model}` : ""}
                    {inspect.preset ? ` · 预设 ${inspect.preset}` : ""}
                  </p>
                ) : null}
                {inspectError ? <p className="bench-error">{inspectError}</p> : null}
              </div>

              <label className="bench-checkbox">
                <input type="checkbox" checked={minimize} onChange={(event) => setMinimize(event.target.checked)} />
                <span>最小化 DeepSeek Harness 窗口（不抢前台）</span>
              </label>

              <label className="bench-checkbox">
                <input
                  type="checkbox"
                  checked={costConfirmed}
                  onChange={(event) => setCostConfirmed(event.target.checked)}
                />
                <span>我确认本次运行会真实调用模型并产生费用</span>
              </label>

              <p className="bench-warning">
                隔离运行不会修改常用 ~/.dsh。启动后将自动切换至「运行与详情」追踪进度。
              </p>

              {actionError ? <p className="bench-error">{actionError}</p> : null}

              <button
                type="submit"
                className="primary-button bench-submit-btn"
                disabled={starting || !costConfirmed}
              >
                {starting ? "启动中…" : `开始运行（${tasks.length} 个任务）`}
              </button>
            </div>
          </section>
        </form>
      ) : null}

      {activeTab === "runs" ? (
        <div className="bench-runs-layout">
          <div className="check-card bench-card">
            <header className="check-card-header">
              <div>
                <h3>运行历史</h3>
                <p className="check-card-subtitle">{runs.length} 条记录</p>
              </div>
              <button type="button" className="ghost-button" onClick={() => void refresh()}>
                刷新
              </button>
            </header>
            {loadError ? <p className="bench-error">{loadError}</p> : null}
            <ul className="bench-run-list">
              {runs.map((run) => (
                <li key={run.id}>
                  <button
                    type="button"
                    className={run.id === selectedId ? "bench-run-item is-active" : "bench-run-item"}
                    onClick={() => selectRun(run.id)}
                  >
                    <span className={`bench-status is-${run.status}`}>{statusLabel(run.status)}</span>
                    <span className="bench-run-main">
                      <span className="bench-run-tasks">{run.taskIds.join(" · ") || "—"}</span>
                      <span className="bench-run-meta">
                        {run.model ?? "模型未知"} · {run.preset ?? "默认预设"} · {run.passed}/{run.totalTasks} · {formatDuration(run.elapsedMs)}
                      </span>
                    </span>
                    <span className="bench-run-time">{formatTime(run.startedAt)}</span>
                  </button>
                </li>
              ))}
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
                  <button type="button" className="ghost-button" onClick={() => void deleteRun()}>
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
        </div>
      ) : null}

      {activeTab === "settings" ? (
        <div className="check-card bench-card bench-settings-card">
          <header className="check-card-header">
            <div>
              <h3>默认运行配置</h3>
              <p className="check-card-subtitle">持久化到配置文件；新发起的运行会使用这些默认值</p>
            </div>
          </header>

          <form
            className="bench-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveSettings();
            }}
          >
            <div className="bench-field-row">
              <label className="bench-field">
                <span className="bench-label">默认 DSH_HOME（留空 = ~/.dsh）</span>
                <input
                  type="text"
                  placeholder="C:\\Users\\you\\.dsh"
                  value={settingsDraft.sourceHome ?? ""}
                  onChange={(event) => updateSettingsDraft({
                    sourceHome: event.target.value === "" ? null : event.target.value,
                  })}
                />
              </label>

              <label className="bench-field">
                <span className="bench-label">默认 Agent 预设</span>
                <select
                  value={settingsDraft.defaultPreset ?? ""}
                  onChange={(event) => updateSettingsDraft({
                    defaultPreset: event.target.value === "" ? null : event.target.value,
                  })}
                >
                  <option value="">未设置</option>
                  {PRESET_OPTIONS.filter((option) => option.value !== "").map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                  {settingsDraft.defaultPreset !== null
                    && !PRESET_OPTIONS.some((option) => option.value === settingsDraft.defaultPreset) ? (
                      <option value={settingsDraft.defaultPreset}>{settingsDraft.defaultPreset}</option>
                    ) : null}
                </select>
              </label>
            </div>

            <div className="bench-field-row">
              <label className="bench-field">
                <span className="bench-label">默认单任务超时（秒，留空用任务默认）</span>
                <input
                  type="number"
                  min="1"
                  placeholder="例如 300"
                  value={settingsTimeoutSeconds}
                  onChange={(event) => setSettingsTimeoutSeconds(event.target.value)}
                />
              </label>

              <label className="bench-field">
                <span className="bench-label">保留运行记录（0 = 不清理）</span>
                <input
                  type="number"
                  min="0"
                  max="1000"
                  value={settingsDraft.retainRuns}
                  onChange={(event) => updateSettingsDraft({
                    retainRuns: Math.max(0, Math.min(1000, Number(event.target.value) || 0)),
                  })}
                />
              </label>
            </div>

            <details className="bench-paths">
              <summary>高级路径</summary>
              <div className="bench-form">
                <label className="bench-field">
                  <span className="bench-label">DSH 可执行文件（留空由启动器解析）</span>
                  <input
                    type="text"
                    value={settingsDraft.dshExe ?? ""}
                    onChange={(event) => updateSettingsDraft({
                      dshExe: event.target.value === "" ? null : event.target.value,
                    })}
                  />
                </label>
                <label className="bench-field">
                  <span className="bench-label">Runner 脚本（留空使用 tools/bench/run.ts）</span>
                  <input
                    type="text"
                    value={settingsDraft.runnerPath ?? ""}
                    onChange={(event) => updateSettingsDraft({
                      runnerPath: event.target.value === "" ? null : event.target.value,
                    })}
                  />
                </label>
                <label className="bench-field">
                  <span className="bench-label">产物根目录（留空使用 app data/bench/runs）</span>
                  <input
                    type="text"
                    value={settingsDraft.artifactRoot ?? ""}
                    onChange={(event) => updateSettingsDraft({
                      artifactRoot: event.target.value === "" ? null : event.target.value,
                    })}
                  />
                </label>
              </div>
            </details>

            {settingsError ? <p className="bench-error">{settingsError}</p> : null}
            {settingsMessage ? <p className="save-status">{settingsMessage}</p> : null}

            <div className="bench-inline-actions">
              <button type="submit" className="primary-button" disabled={savingSettings}>
                {savingSettings ? "保存中…" : "保存设置"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}
