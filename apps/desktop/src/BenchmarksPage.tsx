import { useEffect, useState } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchmarkProfileInspect,
  BenchmarkRunStartRes,
  BenchmarkSettings,
  BenchmarkTaskCatalogItem,
} from "@app/shared";

interface BenchmarksPageProps {
  platform: Platform;
  onRunStarted?: (runId: string) => void;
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

type BenchTab = "launch" | "settings";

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

export function BenchmarksPage({ platform, onRunStarted }: BenchmarksPageProps) {
  const enabled = platform.capabilities.benchmark;
  const [activeTab, setActiveTab] = useState<BenchTab>("launch");
  const [loadError, setLoadError] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<BenchmarkTaskCatalogItem[]>([]);
  const [tasks, setTasks] = useState<string[]>([]);
  const [preset, setPreset] = useState("OPS (PTC)");
  const [timeoutSeconds, setTimeoutSeconds] = useState("");
  const [sourceHome, setSourceHome] = useState("");
  const [minimize, setMinimize] = useState(true);
  const [confirmingCost, setConfirmingCost] = useState(false);
  const [dismissForWeek, setDismissForWeek] = useState(false);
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
          <p>选择确定性评测任务、配置参数并发起隔离基准运行。</p>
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
            className={activeTab === "settings" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("settings")}
          >
            默认配置
          </button>
        </nav>
      </header>

      {loadError ? <p className="bench-error">{loadError}</p> : null}

      {activeTab === "launch" ? (
        <form
          className="bench-launch-grid"
          onSubmit={(event) => {
            event.preventDefault();
            requestStartRun();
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
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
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
                隔离运行不会修改常用 ~/.dsh。启动后将自动跳转至「运行记录」追踪进度。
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
                  onChange={(event) =>
                    updateSettingsDraft({
                      sourceHome: event.target.value === "" ? null : event.target.value,
                    })
                  }
                />
              </label>

              <label className="bench-field">
                <span className="bench-label">默认 Agent 预设</span>
                <select
                  value={settingsDraft.defaultPreset ?? ""}
                  onChange={(event) =>
                    updateSettingsDraft({
                      defaultPreset: event.target.value === "" ? null : event.target.value,
                    })
                  }
                >
                  <option value="">未设置</option>
                  {PRESET_OPTIONS.filter((option) => option.value !== "").map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                  {settingsDraft.defaultPreset !== null &&
                  !PRESET_OPTIONS.some((option) => option.value === settingsDraft.defaultPreset) ? (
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
                  onChange={(event) =>
                    updateSettingsDraft({
                      retainRuns: Math.max(0, Math.min(1000, Number(event.target.value) || 0)),
                    })
                  }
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
                    onChange={(event) =>
                      updateSettingsDraft({
                        dshExe: event.target.value === "" ? null : event.target.value,
                      })
                    }
                  />
                </label>
                <label className="bench-field">
                  <span className="bench-label">Runner 脚本（留空使用 tools/bench/run.ts）</span>
                  <input
                    type="text"
                    value={settingsDraft.runnerPath ?? ""}
                    onChange={(event) =>
                      updateSettingsDraft({
                        runnerPath: event.target.value === "" ? null : event.target.value,
                      })
                    }
                  />
                </label>
                <label className="bench-field">
                  <span className="bench-label">产物根目录（留空使用 app data/bench/runs）</span>
                  <input
                    type="text"
                    value={settingsDraft.artifactRoot ?? ""}
                    onChange={(event) =>
                      updateSettingsDraft({
                        artifactRoot: event.target.value === "" ? null : event.target.value,
                      })
                    }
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
