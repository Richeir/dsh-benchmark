import { useCallback, useEffect, useRef, useState } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchmarkProfileInspect,
  BenchmarkRunStartRes,
  BenchmarkSettings,
  BenchmarkTaskCatalogItem,
  ModelPayload,
  TestPreset,
} from "@app/shared";

interface BenchmarksPageProps {
  platform: Platform;
  active?: boolean;
  onRunStarted?: (runId: string) => void;
}

const AGENT_LABELS: Record<string, string> = {
  standard: "标准模式",
  ptc: "PTC 模式",
  "ops-ptc": "OPS (PTC)",
};

const PERMISSION_LABELS: Record<string, string> = {
  workspace: "工作区修改",
  full: "完全权限",
};

const TERMINAL_LABELS: Record<string, string> = {
  powershell5: "PowerShell 5",
  powershell7: "PowerShell 7",
  niubash: "niubash",
};

const COST_DISMISS_STORAGE_KEY = "dsh-benchmark:cost-confirm-dismiss-until";
const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function isCostConfirmDismissed(): boolean {
  try {
    const raw = window.localStorage.getItem(COST_DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

function dismissCostConfirmForOneWeek(): void {
  try {
    window.localStorage.setItem(COST_DISMISS_STORAGE_KEY, String(Date.now() + ONE_WEEK_MS));
  } catch {
    // Ignore storage write failure in restricted webviews.
  }
}

function presetSummary(preset: TestPreset): string {
  return [
    AGENT_LABELS[preset.agentMode] ?? preset.agentMode,
    PERMISSION_LABELS[preset.permission] ?? preset.permission,
    TERMINAL_LABELS[preset.terminalVersion] ?? preset.terminalVersion,
  ].join(" · ");
}

export function BenchmarksPage({ platform, active = true, onRunStarted }: BenchmarksPageProps) {
  const enabled = platform.capabilities.benchmark;
  const [loadError, setLoadError] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<BenchmarkTaskCatalogItem[]>([]);
  const [tasks, setTasks] = useState<string[]>([]);
  const [presets, setPresets] = useState<TestPreset[]>([]);
  const [preset, setPreset] = useState("");
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const presetPickerRef = useRef<HTMLDivElement>(null);
  const defaultPresetRef = useRef<string | null>(null);

  const [timeoutSeconds, setTimeoutSeconds] = useState("");
  const [concurrency, setConcurrency] = useState(1);
  const [retries, setRetries] = useState(1);
  const [sourceHome, setSourceHome] = useState("");
  const [minimize, setMinimize] = useState(true);
  const [confirmingCost, setConfirmingCost] = useState(false);
  const [dismissForWeek, setDismissForWeek] = useState(false);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [inspect, setInspect] = useState<BenchmarkProfileInspect | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const refreshPresets = useCallback(async () => {
    try {
      const loaded = await platform.rpc<TestPreset[]>("test_preset_list");
      setPresets(loaded);
      setPreset((current) => {
        if (current && loaded.some((item) => item.name === current)) return current;
        const preferred = defaultPresetRef.current;
        if (preferred && loaded.some((item) => item.name === preferred)) return preferred;
        return loaded[0]?.name ?? "";
      });
    } catch {
      // Errors loading presets are surfaced alongside catalog load failures.
    }
  }, [platform]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    Promise.all([
      platform.rpc<BenchmarkTaskCatalogItem[]>("benchmark_task_catalog"),
      platform.rpc<BenchmarkSettings>("benchmark_settings_get"),
      platform.rpc<TestPreset[]>("test_preset_list"),
    ])
      .then(([items, saved, loadedPresets]) => {
        if (cancelled) return;
        setCatalog(items);
        setPresets(loadedPresets);
        defaultPresetRef.current = saved.defaultPreset;
        const preferred = saved.defaultPreset;
        const initialPreset =
          preferred && loadedPresets.some((p) => p.name === preferred)
            ? preferred
            : (loadedPresets[0]?.name ?? "");
        setPreset(initialPreset);
        setTimeoutSeconds(
          saved.defaultTimeoutMs === null ? "" : String(Math.round(saved.defaultTimeoutMs / 1000)),
        );
        setSourceHome(saved.sourceHome ?? "");
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, platform]);

  // Refresh the preset list every time the user navigates back to this page.
  useEffect(() => {
    if (!enabled || !active) return;
    void refreshPresets();
  }, [enabled, active, refreshPresets]);

  // Live-refresh when presets change in another tab/window/store write.
  useEffect(() => {
    if (!enabled) return;
    return platform.listen<ModelPayload[]>("model_writes", (payloads) => {
      if (Array.isArray(payloads) && payloads.some((p) => p?.model?.modelType === "test_preset")) {
        void refreshPresets();
      }
    });
  }, [enabled, platform, refreshPresets]);

  // Close custom preset dropdown on outside click or Escape.
  useEffect(() => {
    if (!presetMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (presetPickerRef.current && !presetPickerRef.current.contains(event.target as Node)) {
        setPresetMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPresetMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [presetMenuOpen]);

  const selectedPreset = presets.find((item) => item.name === preset) ?? null;

  function toggleTask(id: string) {
    setTasks((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  function parseTimeoutNumber(): number | null | undefined {
    const timeoutNumber = timeoutSeconds.trim() === "" ? null : Number(timeoutSeconds);
    if (timeoutNumber !== null && (!Number.isFinite(timeoutNumber) || timeoutNumber <= 0)) {
      setActionError("超时必须是正数秒");
      return undefined;
    }
    return timeoutNumber;
  }

  function requestStartRun() {
    if (starting) return;
    if (tasks.length === 0) {
      setActionError("至少选择一个任务");
      return;
    }
    if (parseTimeoutNumber() === undefined) return;
    setActionError(null);
    if (isCostConfirmDismissed()) {
      void executeStartRun();
      return;
    }
    setDismissForWeek(false);
    setConfirmingCost(true);
  }

  async function executeStartRun() {
    if (tasks.length === 0) {
      setActionError("至少选择一个任务");
      return;
    }
    const timeoutNumber = parseTimeoutNumber();
    if (timeoutNumber === undefined) return;
    setStarting(true);
    setActionError(null);
    try {
      const response = await platform.rpc<BenchmarkRunStartRes>("benchmark_run_start", {
        tasks,
        preset: preset === "" ? null : preset,
        sourceHome: sourceHome.trim() === "" ? null : sourceHome.trim(),
        timeoutMs: timeoutNumber === null ? null : Math.round(timeoutNumber * 1000),
        minimize,
        concurrency,
        retries,
      });
      onRunStarted?.(response.runId);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
    }
  }

  function confirmAndStartRun() {
    if (dismissForWeek) {
      dismissCostConfirmForOneWeek();
    }
    setConfirmingCost(false);
    void executeStartRun();
  }

  async function inspectProfile() {
    setInspecting(true);
    setInspectError(null);
    try {
      setInspect(
        await platform.rpc<BenchmarkProfileInspect>("benchmark_profile_inspect", {
          sourceHome: sourceHome.trim() === "" ? null : sourceHome.trim(),
        }),
      );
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

  return (
    <section className="bench-workbench">
      <header className="bench-header">
        <div className="settings-header">
          <h2>性能测试</h2>
          <p>选择确定性评测任务、配置参数并发起隔离基准运行（默认值可在「设置 → 测试设置」中修改）。</p>
        </div>
      </header>

      {loadError ? <p className="bench-error">{loadError}</p> : null}

      <form
        className="bench-launch-grid"
        onSubmit={(event) => {
          event.preventDefault();
          requestStartRun();
        }}
      >
        <section className="check-card bench-card" aria-label="选择评测任务">
          <header className="check-card-header bench-task-card-header">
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
              <div className="bench-field">
                <span className="bench-label">Agent 预设</span>
                <div className="preset-picker" ref={presetPickerRef}>
                  <button
                    type="button"
                    className={
                      selectedPreset?.isDefault
                        ? "preset-picker-trigger is-baseline"
                        : "preset-picker-trigger"
                    }
                    aria-haspopup="listbox"
                    aria-expanded={presetMenuOpen}
                    onClick={() => {
                      if (!presetMenuOpen) void refreshPresets();
                      setPresetMenuOpen((open) => !open);
                    }}
                  >
                    <span className="preset-picker-value">
                      {selectedPreset?.isDefault ? (
                        <span className="baseline-tag">基准</span>
                      ) : null}
                      {selectedPreset?.plugins.map((plugin) => (
                        <span key={plugin} className="plugin-tag">
                          {plugin}
                        </span>
                      ))}
                      <span className="preset-picker-name">
                        {selectedPreset?.name ?? (preset || "请选择预设")}
                      </span>
                    </span>
                    <svg
                      viewBox="0 0 24 24"
                      width="15"
                      height="15"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={presetMenuOpen ? "preset-picker-caret is-open" : "preset-picker-caret"}
                      aria-hidden="true"
                    >
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>

                  {presetMenuOpen ? (
                    <ul className="preset-picker-menu" role="listbox" aria-label="Agent 预设列表">
                      {presets.length === 0 ? (
                        <li className="preset-picker-empty">暂无可用预设</li>
                      ) : (
                        presets.map((item) => {
                          const isSelected = item.name === preset;
                          return (
                            <li key={item.id} role="option" aria-selected={isSelected}>
                              <button
                                type="button"
                                className={[
                                  "preset-picker-option",
                                  isSelected ? "is-selected" : "",
                                  item.isDefault ? "is-baseline" : "",
                                ]
                                  .filter(Boolean)
                                  .join(" ")}
                                onClick={() => {
                                  setPreset(item.name);
                                  setPresetMenuOpen(false);
                                }}
                              >
                                <span className="preset-picker-option-head">
                                  {item.isDefault ? (
                                    <span className="baseline-tag">基准</span>
                                  ) : null}
                                  {item.plugins.map((plugin) => (
                                    <span key={plugin} className="plugin-tag">
                                      {plugin}
                                    </span>
                                  ))}
                                  <span className="preset-picker-option-name">{item.name}</span>
                                </span>
                                <span className="preset-picker-option-meta">
                                  {presetSummary(item)}
                                </span>
                              </button>
                            </li>
                          );
                        })
                      )}
                    </ul>
                  ) : null}
                </div>
              </div>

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

            <div className="bench-field-row">
              <div className="bench-field">
                <span className="bench-label">并行任务数</span>
                <div className="bench-concurrency-row">
                  <div className="bench-concurrency-pills" role="group" aria-label="并行任务数">
                    {[1, 2, 3].map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={
                          concurrency === value
                            ? "bench-concurrency-pill is-active"
                            : "bench-concurrency-pill"
                        }
                        onClick={() => setConcurrency(value)}
                      >
                        {value} 个
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="bench-field">
                <span className="bench-label">遇到失败重试次数</span>
                <div className="bench-concurrency-row">
                  <div className="bench-concurrency-pills" role="group" aria-label="失败重试次数">
                    {[0, 1, 2, 3].map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={
                          retries === value
                            ? "bench-concurrency-pill is-active"
                            : "bench-concurrency-pill"
                        }
                        onClick={() => setRetries(value)}
                      >
                        {value} 次
                      </button>
                    ))}
                  </div>
                </div>
              </div>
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
                  {inspect.exists ? "home 存在" : "home 不存在"} ·{" "}
                  {inspect.hasCredentials ? "凭据就绪" : "缺少 .credentials.yaml"}
                  {inspect.provider ? ` · ${inspect.provider}` : ""}
                  {inspect.model ? ` / ${inspect.model}` : ""}
                  {inspect.preset ? ` · 预设 ${inspect.preset}` : ""}
                </p>
              ) : null}
              {inspectError ? <p className="bench-error">{inspectError}</p> : null}
            </div>

            <label className="bench-checkbox">
              <input
                type="checkbox"
                checked={minimize}
                onChange={(event) => setMinimize(event.target.checked)}
              />
              <span>最小化 DeepSeek Harness 窗口（不抢前台）</span>
            </label>

            <p className="bench-warning">
              {selectedPreset?.isDefault
                ? "当前选中内置基准预设，结果将作为「测试报告」的基准对比数据。启动后将自动跳转至「运行记录」。"
                : "隔离运行不会修改常用 ~/.dsh。启动后将自动跳转至「运行记录」追踪进度。"}
            </p>

            {actionError ? <p className="bench-error">{actionError}</p> : null}

            <button
              type="submit"
              className="primary-button bench-submit-btn"
              disabled={starting || tasks.length === 0}
            >
              {starting ? "启动中…" : `开始运行（${tasks.length} 个任务）`}
            </button>
          </div>
        </section>
      </form>

      {confirmingCost ? (
        <div
          className="confirm-backdrop"
          onClick={() => setConfirmingCost(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setConfirmingCost(false);
            }
          }}
        >
          <div
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="cost-confirm-title"
            aria-describedby="cost-confirm-body"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="cost-confirm-title">确认发起性能测试</h3>
            <p id="cost-confirm-body">
              本次运行将真实调用模型并产生费用（共 {tasks.length} 个任务）。是否确认继续？
            </p>
            <label className="bench-checkbox confirm-checkbox">
              <input
                type="checkbox"
                checked={dismissForWeek}
                onChange={(event) => setDismissForWeek(event.target.checked)}
              />
              <span>一周之内不再显示</span>
            </label>
            <div className="confirm-actions">
              <button
                type="button"
                className="ghost-button"
                onClick={() => setConfirmingCost(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={confirmAndStartRun}
                autoFocus
              >
                确认并运行
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
