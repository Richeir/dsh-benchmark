import { lazy, Suspense, useCallback, useEffect, useRef, useSyncExternalStore, useState } from "react";
import type { ModelStore } from "@app/model-store";
import { RpcError, type Platform } from "@app/platform";
import type { BenchEvent, BenchmarkRun, BenchmarkRunDetail, BenchmarkRunStartRes, Settings, SystemStatus } from "@app/shared";

import { PerformanceSummary } from "./PerformancePage";
import type { DatasetBatchStartPayload } from "./DatasetsPage";

const SettingsPage = lazy(() => import("./SettingsPage").then((m) => ({ default: m.SettingsPage })));
const TestPresets = lazy(() => import("./TestPresets").then((m) => ({ default: m.TestPresets })));
const BenchmarksPage = lazy(() => import("./BenchmarksPage").then((m) => ({ default: m.BenchmarksPage })));
const DatasetsPage = lazy(() => import("./DatasetsPage").then((m) => ({ default: m.DatasetsPage })));
const PluginDiagnosticsPage = lazy(() => import("./PluginDiagnosticsPage").then((m) => ({ default: m.PluginDiagnosticsPage })));
const RunsPage = lazy(() => import("./RunsPage").then((m) => ({ default: m.RunsPage })));
const ReportsPage = lazy(() => import("./ReportsPage").then((m) => ({ default: m.ReportsPage })));

interface AppProps {
  store: ModelStore;
  platform: Platform;
}

const MENU_ITEMS = [
  {
    id: "overview",
    label: "概览",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </svg>
    ),
  },
  {
    id: "notes",
    label: "环境诊断",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
      </svg>
    ),
  },
  {
    id: "projects",
    label: "测试预设",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 6h16M4 12h16M4 18h16" />
        <circle cx="9" cy="6" r="2" />
        <circle cx="15" cy="12" r="2" />
        <circle cx="7" cy="18" r="2" />
      </svg>
    ),
  },
  {
    id: "benchmarks",
    label: "性能测试",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 4.5 19.5 12 5 19.5Z" />
      </svg>
    ),
  },
  {
    id: "datasets",
    label: "SWE-bench",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" />
        <path d="M4.5 5.5v6.5c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V5.5" />
        <path d="M4.5 12v6.5c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V12" />
      </svg>
    ),
  },
  {
    id: "perf",
    label: "运行记录",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4.5 18a8 8 0 1 1 15 0" />
        <path d="M12 18l4.2-5.6" />
        <circle cx="12" cy="18" r="1.4" />
      </svg>
    ),
  },
  {
    id: "reports",
    label: "测试报告",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
        <path d="M8 17v-3M12 17v-5M16 17v-2" />
      </svg>
    ),
  },
  {
    id: "settings",
    label: "设置",
    icon: (
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    ),
  },
];

const THEME_LABELS: Record<"light" | "dark", string> = {
  light: "浅色",
  dark: "深色",
};

const PLATFORM_LABELS: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  browser: "浏览器预览",
};

const ARCH_LABELS: Record<string, string> = {
  x86_64: "x64",
  aarch64: "ARM64",
  x86: "x86",
  arm: "ARM",
  webview: "WebView",
};

const RUN_STATUS_LABELS: Record<string, string> = {
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function formatElapsed(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function overallPassRateValue(runs: BenchmarkRun[]): number | null {
  const total = runs.reduce((sum, run) => sum + run.totalTasks, 0);
  if (total === 0) return null;
  const passed = runs.reduce((sum, run) => sum + run.passed, 0);
  return Math.round((passed / total) * 100);
}

function BrandLogo() {
  return (
    <svg
      viewBox="0 0 32 32"
      width="18"
      height="18"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="dsh-brand-grad" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--accent-bright)" />
          <stop offset="100%" stopColor="var(--success)" />
        </linearGradient>
      </defs>
      <path
        d="M16 3 27.5 9.5v13L16 29 4.5 22.5v-13L16 3Z"
        stroke="url(#dsh-brand-grad)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M9.5 16h3.5l2-4.5 2.5 9 2-4.5h3"
        stroke="url(#dsh-brand-grad)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PassRateRing({ percent }: { percent: number | null }) {
  const radius = 17;
  const circumference = 2 * Math.PI * radius;
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const dashOffset = circumference * (1 - clamped / 100);
  const strokeColor =
    percent === null
      ? "var(--dim)"
      : percent >= 80
        ? "var(--success)"
        : percent >= 50
          ? "var(--warning)"
          : "var(--danger)";

  return (
    <div className="kpi-ring" aria-hidden="true">
      <svg viewBox="0 0 44 44" width="44" height="44">
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke="var(--border)"
          strokeWidth="4"
        />
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 22 22)"
        />
      </svg>
    </div>
  );
}

function PanelLeftIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16" />
      {open ? <rect x="4" y="5" width="4.5" height="14" rx="1.2" fill="currentColor" fillOpacity="0.22" stroke="none" /> : null}
    </svg>
  );
}

function PanelRightIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M15 4v16" />
      {open ? <rect x="15.5" y="5" width="4.5" height="14" rx="1.2" fill="currentColor" fillOpacity="0.22" stroke="none" /> : null}
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function WindowMinIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3 8.5h10" />
    </svg>
  );
}

function WindowMaxIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="10" height="10" rx="2" />
    </svg>
  );
}

function WindowRestoreIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="5" width="8.5" height="8.5" rx="1.6" />
      <path d="M5 5V3.9A1.4 1.4 0 0 1 6.4 2.5h5.7a1.4 1.4 0 0 1 1.4 1.4v5.7A1.4 1.4 0 0 1 12.1 11H11" />
    </svg>
  );
}

function WindowCloseIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export function App({ store, platform }: AppProps) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const theme: "dark" | "light" = state.settings?.theme === "light" ? "light" : "dark";
  const [collapsed, setCollapsed] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [activeMenuId, setActiveMenuId] = useState(MENU_ITEMS[0].id);
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const initialCheckStarted = useRef(false);
  const [runs, setRuns] = useState<BenchmarkRun[] | null>(null);
  const [runsUnsupported, setRunsUnsupported] = useState(false);
  const [overviewRefreshKey, setOverviewRefreshKey] = useState(0);
  const [datasetBatchQueue, setDatasetBatchQueue] = useState<{
    payload: DatasetBatchStartPayload;
    currentIndex: number;
    activeRunId: string;
  } | null>(null);
  const [datasetBatchError, setDatasetBatchError] = useState<string | null>(null);
  const batchQueueRef = useRef(datasetBatchQueue);
  batchQueueRef.current = datasetBatchQueue;
  const advancingBatchRef = useRef(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const wc = platform.windowControls;
    if (!wc) return;
    let disposed = false;
    const syncMax = () => {
      void wc.isMaximized().then((value) => {
        if (!disposed) setIsMaximized(value);
      }).catch(() => {
        // Ignore window state query errors during teardown.
      });
    };
    syncMax();
    const unsubscribe = wc.onResized(syncMax);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [platform]);

  async function checkSystem() {
    setChecking(true);
    try {
      setSystemStatus(await platform.rpc<SystemStatus>("system_status"));
    } catch {
      // Errors are surfaced in the 环境诊断 page.
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    if (initialCheckStarted.current) return;
    initialCheckStarted.current = true;
    void checkSystem();
  }, []);

  const loadRuns = useCallback(async () => {
    setRunsUnsupported(false);
    try {
      setRuns(await platform.rpc<BenchmarkRun[]>("benchmark_run_list"));
    } catch (cause) {
      if (cause instanceof RpcError && cause.code === "unsupported") {
        setRunsUnsupported(true);
      }
    }
  }, [platform]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (activeMenuId !== "overview") return;
    void loadRuns();
  }, [activeMenuId, loadRuns]);

  const startDatasetBatchPreset = useCallback(
    async (payload: DatasetBatchStartPayload, index: number): Promise<string> => {
      const preset = payload.presets[index];
      const res = await platform.rpc<BenchmarkRunStartRes>("benchmark_run_start", {
        tasks: payload.tasks,
        suite: payload.suite,
        datasetPath: payload.datasetPath,
        swebenchDataset: payload.swebenchDataset,
        swebenchPython: payload.swebenchPython,
        noGrade: payload.noGrade,
        preset,
        timeoutMs: payload.timeoutMs,
        retries: payload.retries,
        minimize: payload.minimize,
        concurrency: 1,
      });
      return res.runId;
    },
    [platform],
  );

  const handleStartDatasetBatch = useCallback(
    async (payload: DatasetBatchStartPayload) => {
      setDatasetBatchError(null);
      const runId = await startDatasetBatchPreset(payload, 0);
      setDatasetBatchQueue({
        payload,
        currentIndex: 0,
        activeRunId: runId,
      });
      setFocusRunId(runId);
      setActiveMenuId("perf");
      void loadRuns();
    },
    [startDatasetBatchPreset, loadRuns],
  );

  useEffect(() => {
    const unsubscribe = platform.listen<BenchEvent>("bench://event", (event) => {
      if (
        event.kind === "run_finished" ||
        event.kind === "run_end" ||
        event.kind === "task_end" ||
        event.kind === "run_start"
      ) {
        void loadRuns();
        setOverviewRefreshKey((k) => k + 1);
      }
      if (event.kind === "run_finished") {
        const queue = batchQueueRef.current;
        if (!queue || event.runId !== queue.activeRunId || advancingBatchRef.current) return;
        advancingBatchRef.current = true;
        void (async () => {
          try {
            const detail = await platform.rpc<BenchmarkRunDetail>("benchmark_run_get", {
              runId: queue.activeRunId,
            });
            if (detail.run.cancelled || detail.run.status === "cancelled") {
              setDatasetBatchQueue(null);
              return;
            }
            const nextIndex = queue.currentIndex + 1;
            if (nextIndex >= queue.payload.presets.length) {
              setDatasetBatchQueue(null);
              return;
            }
            const nextRunId = await startDatasetBatchPreset(queue.payload, nextIndex);
            setDatasetBatchQueue({
              payload: queue.payload,
              currentIndex: nextIndex,
              activeRunId: nextRunId,
            });
            setFocusRunId(nextRunId);
            void loadRuns();
          } catch (error) {
            setDatasetBatchError(error instanceof Error ? error.message : String(error));
            setDatasetBatchQueue(null);
          } finally {
            advancingBatchRef.current = false;
          }
        })();
      }
    });
    return () => {
      unsubscribe();
    };
  }, [platform, loadRuns, startDatasetBatchPreset]);

  async function toggleTheme() {
    const settings: Settings = {
      ...(state.settings ?? {
        theme: "dark",
        dshInstallDir: null,
        dshOpsSourceDir: null,
        dshLiveCompactSourceDir: null,
        mcpEnabled: true,
        mcpPort: 9421,
      }),
      theme: theme === "dark" ? "light" : "dark",
    };

    try {
      await platform.rpc<Settings>("settings_set", { settings });
    } catch (cause) {
      console.error(cause);
    }
  }

  const activeMenu = MENU_ITEMS.find((item) => item.id === activeMenuId) ?? MENU_ITEMS[0];
  const themeLabel = THEME_LABELS[theme] ?? theme;
  const passRatePct = runs ? overallPassRateValue(runs) : null;
  const totalTasksCount = runs ? runs.reduce((sum, run) => sum + run.totalTasks, 0) : 0;
  const passedTasksCount = runs ? runs.reduce((sum, run) => sum + run.passed, 0) : 0;
  const latestRun = runs?.[0] ?? null;
  const checksTotal = systemStatus?.checks.length ?? 0;
  const checksOk = systemStatus?.checks.filter((check) => check.state === "ok").length ?? 0;
  const checksReadyPct = checksTotal > 0 ? Math.round((checksOk / checksTotal) * 100) : 0;

  const appClasses = [
    "app",
    collapsed ? "is-collapsed" : "",
    !rightPanelOpen ? "is-right-collapsed" : "",
    isMaximized ? "is-maximized" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const recentRuns = runs?.slice(0, 4) ?? [];
  const windowControls = platform.capabilities.windowControls ? platform.windowControls : undefined;

  async function handleToggleMaximize() {
    if (!windowControls) return;
    try {
      await windowControls.toggleMaximize();
      const maximized = await windowControls.isMaximized();
      setIsMaximized(maximized);
    } catch {
      // Ignore window state errors during teardown.
    }
  }

  return (
    <main className={appClasses}>
      <header
        className="topbar"
        onMouseDown={(event) => {
          if (!windowControls || event.button !== 0) return;
          const target = event.target as HTMLElement | null;
          if (target?.closest("button, a, input, select, textarea, [role='button']")) return;
          if (event.detail === 2) {
            event.preventDefault();
            void handleToggleMaximize();
          } else if (event.detail === 1) {
            void windowControls.startDragging();
          }
        }}
      >
        <div className="topbar-left">
          <div className="topbar-brand">
            <span className="brand-mark">
              <BrandLogo />
            </span>
            <span className="topbar-title">
              dsh-benchmark
            </span>
          </div>

          <button
            type="button"
            className={!collapsed ? "topbar-icon-button is-active" : "topbar-icon-button"}
            onClick={() => setCollapsed((value) => !value)}
            title={collapsed ? "展开左侧栏" : "收起左侧栏"}
            aria-label={collapsed ? "展开左侧栏" : "收起左侧栏"}
            aria-pressed={!collapsed}
          >
            <PanelLeftIcon open={!collapsed} />
          </button>

          <span className="topbar-divider" aria-hidden="true" />

          <nav className="breadcrumb" aria-label="面包屑">
            <span className="breadcrumb-root">首页</span>
            <span className="breadcrumb-separator">/</span>
            <span className="breadcrumb-current">{activeMenu.label}</span>
          </nav>
        </div>

        <div className="topbar-drag-spacer" />

        <div className="topbar-right">
          {systemStatus ? (
            <button
              type="button"
              className="status-chip is-local is-button"
              onClick={() => setRightPanelOpen(true)}
              title="查看工作台状态"
            >
              <span className="status-dot is-online" />
              {PLATFORM_LABELS[systemStatus.platform] ?? systemStatus.platform} ·{" "}
              {ARCH_LABELS[systemStatus.arch] ?? systemStatus.arch}
            </button>
          ) : null}

          <button
            type="button"
            className="topbar-icon-button theme-button"
            onClick={() => void toggleTheme()}
            title={`主题：${themeLabel}`}
            aria-label={`主题：${themeLabel}`}
          >
            {theme === "light" ? <SunIcon /> : <MoonIcon />}
          </button>

          <button
            type="button"
            className={rightPanelOpen ? "topbar-icon-button is-active" : "topbar-icon-button"}
            onClick={() => setRightPanelOpen((value) => !value)}
            title={rightPanelOpen ? "收起右侧栏" : "展开右侧栏"}
            aria-label={rightPanelOpen ? "收起右侧栏" : "展开右侧栏"}
            aria-pressed={rightPanelOpen}
          >
            <PanelRightIcon open={rightPanelOpen} />
          </button>

          {windowControls ? (
            <>
              <span className="topbar-divider" aria-hidden="true" />
              <div className="window-controls" role="group" aria-label="窗口控制">
                <button
                  type="button"
                  className="win-btn"
                  onClick={() => void windowControls.minimize()}
                  title="最小化"
                  aria-label="最小化"
                >
                  <WindowMinIcon />
                </button>
                <button
                  type="button"
                  className="win-btn"
                  onClick={() => void handleToggleMaximize()}
                  title={isMaximized ? "还原" : "最大化"}
                  aria-label={isMaximized ? "还原" : "最大化"}
                >
                  {isMaximized ? <WindowRestoreIcon /> : <WindowMaxIcon />}
                </button>
                <button
                  type="button"
                  className="win-btn is-close"
                  onClick={() => void windowControls.close()}
                  title="关闭"
                  aria-label="关闭"
                >
                  <WindowCloseIcon />
                </button>
              </div>
            </>
          ) : null}
        </div>
      </header>

      <aside className="sidebar">
        <nav className="menu" aria-label="主菜单">
          <div className="section-label">菜单</div>
          <ul className="menu-list">
            {MENU_ITEMS.map((item) => (
              <li key={item.id}>
                <button
                  className={item.id === activeMenuId ? "menu-button is-active" : "menu-button"}
                  onClick={() => setActiveMenuId(item.id)}
                  title={item.label}
                  aria-current={item.id === activeMenuId ? "page" : undefined}
                >
                  <span className="menu-icon">{item.icon}</span>
                  <span className="menu-label">{item.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <section className="content" aria-label="内容区">
        {datasetBatchQueue || datasetBatchError ? (
          <div className="batch-queue-banner" role="status">
            {datasetBatchQueue ? (
              <>
                <span>
                  批量评测：正在运行第{" "}
                  <strong>
                    {datasetBatchQueue.currentIndex + 1} / {datasetBatchQueue.payload.presets.length}
                  </strong>{" "}
                  个预设（<strong>{datasetBatchQueue.payload.presets[datasetBatchQueue.currentIndex]}</strong>）
                </span>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => setDatasetBatchQueue(null)}
                >
                  停止后续队列
                </button>
              </>
            ) : (
              <>
                <span className="check-error">批量评测队列中断：{datasetBatchError}</span>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => setDatasetBatchError(null)}
                >
                  关闭
                </button>
              </>
            )}
          </div>
        ) : null}
        <div className="page" hidden={activeMenuId !== "overview"}>
          <div className="overview-page">
            <div className="kpi-grid" aria-label="关键指标概览">
              <article className="kpi-card">
                <div className="kpi-card-row">
                  <div>
                    <span className="kpi-label">总体通过率</span>
                    <div className="kpi-value">
                      {passRatePct === null ? "—" : `${passRatePct}%`}
                    </div>
                  </div>
                  <PassRateRing percent={passRatePct} />
                </div>
                <p className="kpi-sub">
                  {runsUnsupported
                    ? "需桌面宿主读取"
                    : totalTasksCount > 0
                      ? `${passedTasksCount} / ${totalTasksCount} 任务通过`
                      : "等待首次基准运行"}
                </p>
              </article>

              <article className="kpi-card">
                <span className="kpi-label">累计运行</span>
                <div className="kpi-value">
                  {runsUnsupported ? "—" : runs ? runs.length : "…"}
                </div>
                <p className="kpi-sub">
                  {runsUnsupported
                    ? "浏览器预览模式"
                    : runs && runs.length > 0
                      ? `涵盖 ${totalTasksCount} 次任务执行`
                      : "暂无历史记录"}
                </p>
              </article>

              <article className="kpi-card">
                <span className="kpi-label">工具链就绪</span>
                <div className="kpi-value">
                  {systemStatus ? `${checksOk} / ${checksTotal}` : checking ? "…" : "—"}
                </div>
                <div className="kpi-bar" aria-hidden="true">
                  <span className="kpi-bar-fill" style={{ width: `${checksReadyPct}%` }} />
                </div>
                <div className="kpi-footer-action">
                  <span className="kpi-sub">
                    {systemStatus
                      ? `${checksReadyPct}% 本机探针通过`
                      : "正在扫描运行环境"}
                  </span>
                  <button
                    type="button"
                    className="kpi-link-button"
                    onClick={() => setActiveMenuId("notes")}
                  >
                    环境诊断 →
                  </button>
                </div>
              </article>

              <article className="kpi-card">
                <div className="kpi-card-row">
                  <span className="kpi-label">最近运行</span>
                  {latestRun ? (
                    <span className={`bench-status is-${latestRun.status}`}>
                      {RUN_STATUS_LABELS[latestRun.status] ?? latestRun.status}
                    </span>
                  ) : null}
                </div>
                <div className="kpi-value is-compact">
                  {latestRun
                    ? formatElapsed(latestRun.elapsedMs)
                    : runsUnsupported
                      ? "预览模式"
                      : "待命"}
                </div>
                <div className="kpi-footer-action">
                  <span className="kpi-sub">
                    {latestRun ? (latestRun.preset ?? latestRun.id) : "随时可发起评测"}
                  </span>
                  <button
                    type="button"
                    className="kpi-link-button"
                    onClick={() => setActiveMenuId("benchmarks")}
                  >
                    前往性能测试 →
                  </button>
                </div>
              </article>
            </div>

            <div className="overview-main">
              <PerformanceSummary
                platform={platform}
                active={activeMenuId === "overview"}
                refreshKey={overviewRefreshKey}
              />
            </div>
          </div>
        </div>

        <div className="page" hidden={activeMenuId !== "projects"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <TestPresets platform={platform} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "benchmarks"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <BenchmarksPage
              platform={platform}
              active={activeMenuId === "benchmarks"}
              onRunStarted={(runId) => {
                setFocusRunId(runId);
                setActiveMenuId("perf");
              }}
            />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "datasets"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <DatasetsPage
              platform={platform}
              active={activeMenuId === "datasets"}
              batchBusy={datasetBatchQueue !== null}
              onStartBatch={handleStartDatasetBatch}
            />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "notes"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <PluginDiagnosticsPage platform={platform} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "perf"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <RunsPage platform={platform} active={activeMenuId === "perf"} focusRunId={focusRunId} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "reports"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <ReportsPage platform={platform} active={activeMenuId === "reports"} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "settings"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <SettingsPage platform={platform} />
          </Suspense>
        </div>
      </section>

      <aside className="right-sidebar" aria-label="工作台状态" aria-hidden={!rightPanelOpen}>
        <div className="right-sidebar-header">
          <span className="right-sidebar-title">工作台状态</span>
          <div className="right-sidebar-actions">
            <button
              type="button"
              className="topbar-icon-button is-sm"
              onClick={() => {
                void checkSystem();
                void loadRuns();
              }}
              disabled={checking}
              title="刷新状态"
              aria-label="刷新状态"
            >
              <RefreshIcon />
            </button>
            <button
              type="button"
              className="topbar-icon-button is-sm"
              onClick={() => setRightPanelOpen(false)}
              title="收起右侧栏"
              aria-label="收起右侧栏"
            >
              <WindowCloseIcon />
            </button>
          </div>
        </div>

        <div className="right-sidebar-body">
          <section className="right-section">
            <div className="right-section-title">计算节点</div>
            <div className="node-list">
              <div className="node-card is-online">
                <div className="node-card-main">
                  <span className="status-dot is-online" />
                  <span className="node-name">
                    {systemStatus
                      ? `${PLATFORM_LABELS[systemStatus.platform] ?? systemStatus.platform} · ${ARCH_LABELS[systemStatus.arch] ?? systemStatus.arch}`
                      : "本机节点"}
                  </span>
                </div>
                <span className="node-state">{checking ? "检测中" : "就绪"}</span>
              </div>
              <div className="node-card">
                <div className="node-card-main">
                  <span className="status-dot" />
                  <span className="node-name">macOS Worker</span>
                </div>
                <span className="node-state">未连接</span>
              </div>
              <div className="node-card">
                <div className="node-card-main">
                  <span className="status-dot" />
                  <span className="node-name">Linux Worker</span>
                </div>
                <span className="node-state">未连接</span>
              </div>
            </div>
          </section>

          <section className="right-section">
            <div className="right-section-header">
              <span className="right-section-title">工具链探针</span>
              <span className="right-section-meta">
                {systemStatus ? `${checksOk} / ${checksTotal}` : checking ? "…" : "—"}
              </span>
            </div>
            <div className="kpi-bar" aria-hidden="true">
              <span className="kpi-bar-fill" style={{ width: `${checksReadyPct}%` }} />
            </div>
            {systemStatus && systemStatus.checks.length > 0 ? (
              <div className="probe-mini-list">
                {systemStatus.checks.map((check) => (
                  <span
                    key={check.id}
                    className={`probe-mini-pill is-${check.state}`}
                    title={check.detail ?? check.version ?? check.name}
                  >
                    <span className={`probe-mini-dot is-${check.state}`} />
                    {check.name}
                  </span>
                ))}
              </div>
            ) : (
              <p className="right-empty">正在扫描本机工具链…</p>
            )}
            <button
              type="button"
              className="kpi-link-button"
              onClick={() => setActiveMenuId("notes")}
            >
              查看环境诊断 →
            </button>
          </section>

          <section className="right-section">
            <div className="right-section-header">
              <span className="right-section-title">最近运行</span>
              {runs && runs.length > 0 ? (
                <span className="right-section-meta">{runs.length}</span>
              ) : null}
            </div>
            {recentRuns.length > 0 ? (
              <div className="recent-run-list">
                {recentRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className="recent-run-mini"
                    onClick={() => {
                      setFocusRunId(run.id);
                      setActiveMenuId("perf");
                    }}
                  >
                    <div className="recent-run-mini-top">
                      <span className="recent-run-mini-name">{run.preset ?? run.id}</span>
                      <span className={`bench-status is-${run.status}`}>
                        {RUN_STATUS_LABELS[run.status] ?? run.status}
                      </span>
                    </div>
                    <div className="recent-run-mini-meta">
                      <span>{run.passed} / {run.totalTasks} 通过</span>
                      <span>{formatElapsed(run.elapsedMs)}</span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <p className="right-empty">
                {runsUnsupported ? "浏览器预览不读取运行历史" : "暂无历史运行记录"}
              </p>
            )}
            <button
              type="button"
              className="kpi-link-button"
              onClick={() => setActiveMenuId("benchmarks")}
            >
              前往性能测试 →
            </button>
          </section>
        </div>
      </aside>
    </main>
  );
}
