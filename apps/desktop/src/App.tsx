import { lazy, Suspense, useCallback, useEffect, useRef, useSyncExternalStore, useState } from "react";
import type { ModelStore } from "@app/model-store";
import { RpcError, type Platform } from "@app/platform";
import type { BenchEvent, BenchmarkRun, Settings, SystemStatus } from "@app/shared";

import { PerformanceSummary } from "./PerformancePage";

const SettingsPage = lazy(() => import("./SettingsPage").then((m) => ({ default: m.SettingsPage })));
const TestPresets = lazy(() => import("./TestPresets").then((m) => ({ default: m.TestPresets })));
const BenchmarksPage = lazy(() => import("./BenchmarksPage").then((m) => ({ default: m.BenchmarksPage })));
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
      width="22"
      height="22"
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

function Chevron({ direction }: { direction: "left" | "right" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={direction === "left" ? "M15 6 9 12l6 6" : "M9 6l6 6-6 6"} />
    </svg>
  );
}

function SunIcon() {
  return (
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
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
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
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export function App({ store, platform }: AppProps) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const theme: "dark" | "light" = state.settings?.theme === "light" ? "light" : "dark";
  const [collapsed, setCollapsed] = useState(false);
  const [activeMenuId, setActiveMenuId] = useState(MENU_ITEMS[0].id);
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const initialCheckStarted = useRef(false);
  const [runs, setRuns] = useState<BenchmarkRun[] | null>(null);
  const [runsUnsupported, setRunsUnsupported] = useState(false);
  const [overviewRefreshKey, setOverviewRefreshKey] = useState(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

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
    if (activeMenuId !== "overview") return;
    void loadRuns();
  }, [activeMenuId, loadRuns]);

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
    });
    return () => {
      unsubscribe();
    };
  }, [platform, loadRuns]);

  async function toggleTheme() {
    const settings: Settings = {
      ...(state.settings ?? {
        theme: "dark",
        dshInstallDir: null,
        dshOpsSourceDir: null,
        dshLiveCompactSourceDir: null,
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

  return (
    <main className={collapsed ? "app is-collapsed" : "app"}>
      <header className="topbar">
        <div className="topbar-left">
          <div className="topbar-brand">
            <span className="brand-mark">
              <BrandLogo />
            </span>
            <div className="topbar-text">
              <span className="topbar-title">dsh-benchmark</span>
              <span className="topbar-description">
                DeepSeek Harness 跨平台评测控制台
              </span>
            </div>
          </div>

          <span className="topbar-divider" aria-hidden="true" />

          <nav className="breadcrumb" aria-label="面包屑">
            <span className="breadcrumb-root">首页</span>
            <span className="breadcrumb-separator">/</span>
            <span className="breadcrumb-current">{activeMenu.label}</span>
          </nav>
        </div>

        <div className="status-items">
          {systemStatus ? (
            <span className="status-chip is-local">
              <span className="status-dot is-online" />
              {PLATFORM_LABELS[systemStatus.platform] ?? systemStatus.platform} ·{" "}
              {ARCH_LABELS[systemStatus.arch] ?? systemStatus.arch}
            </span>
          ) : null}
          <span className="status-chip">
            <span className="status-dot" />
            macOS Worker · 未连接
          </span>
          <span className="status-chip">
            <span className="status-dot" />
            Linux Worker · 未连接
          </span>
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

        <footer className="sidebar-footer">
          <button
            className="footer-button"
            onClick={() => setCollapsed((value) => !value)}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          >
            <span className="menu-icon">
              <Chevron direction={collapsed ? "right" : "left"} />
            </span>
            <span className="menu-label">{collapsed ? "展开" : "收起"}</span>
          </button>
          <button
            className="theme-button"
            onClick={() => void toggleTheme()}
            title={`主题：${themeLabel}`}
            aria-label={`主题：${themeLabel}`}
          >
            <span className="menu-icon">{theme === "light" ? <SunIcon /> : <MoonIcon />}</span>
            <span className="theme-label">主题：{themeLabel}</span>
          </button>
        </footer>
      </aside>

      <section className="content" aria-label="内容区">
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
    </main>
  );
}
