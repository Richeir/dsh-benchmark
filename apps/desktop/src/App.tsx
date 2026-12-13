import { lazy, Suspense, useEffect, useRef, useSyncExternalStore, useState } from "react";
import type { ModelStore } from "@app/model-store";
import { RpcError, type Platform } from "@app/platform";
import type { BenchmarkRun, Settings, SystemStatus } from "@app/shared";

const SettingsPage = lazy(() => import("./SettingsPage").then((m) => ({ default: m.SettingsPage })));
const TestPresets = lazy(() => import("./TestPresets").then((m) => ({ default: m.TestPresets })));
const BenchmarksPage = lazy(() => import("./BenchmarksPage").then((m) => ({ default: m.BenchmarksPage })));
const PluginDiagnosticsPage = lazy(() => import("./PluginDiagnosticsPage").then((m) => ({ default: m.PluginDiagnosticsPage })));
const PerformancePage = lazy(() => import("./PerformancePage").then((m) => ({ default: m.PerformancePage })));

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
    label: "测试运行",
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
    id: "notes",
    label: "插件诊断",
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
    id: "perf",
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
        <path d="M4.5 18a8 8 0 1 1 15 0" />
        <path d="M12 18l4.2-5.6" />
        <circle cx="12" cy="18" r="1.4" />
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

const THEME_LABELS: Record<string, string> = {
  system: "跟随系统",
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

function overallPassRate(runs: BenchmarkRun[]): string {
  const total = runs.reduce((sum, run) => sum + run.totalTasks, 0);
  if (total === 0) return "—";
  const passed = runs.reduce((sum, run) => sum + run.passed, 0);
  return `${Math.round((passed / total) * 100)}%`;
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
  const theme = state.settings?.theme ?? "system";
  const [collapsed, setCollapsed] = useState(false);
  const [activeMenuId, setActiveMenuId] = useState(MENU_ITEMS[0].id);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const initialCheckStarted = useRef(false);
  const [runs, setRuns] = useState<BenchmarkRun[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [runsUnsupported, setRunsUnsupported] = useState(false);
  const [runsChecking, setRunsChecking] = useState(true);
  const initialRunsStarted = useRef(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === "system" ? (media.matches ? "light" : "dark") : theme;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  async function checkSystem() {
    setChecking(true);
    setStatusError(null);
    try {
      setSystemStatus(await platform.rpc<SystemStatus>("system_status"));
    } catch (cause) {
      setStatusError(String(cause));
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    if (initialCheckStarted.current) return;
    initialCheckStarted.current = true;
    void checkSystem();
  }, []);

  async function loadRuns() {
    setRunsChecking(true);
    setRunsError(null);
    setRunsUnsupported(false);
    try {
      setRuns(await platform.rpc<BenchmarkRun[]>("benchmark_run_list"));
    } catch (cause) {
      if (cause instanceof RpcError && cause.code === "unsupported") {
        setRunsUnsupported(true);
      } else {
        setRunsError(String(cause));
      }
    }
    setRunsChecking(false);
  }

  useEffect(() => {
    if (initialRunsStarted.current) return;
    initialRunsStarted.current = true;
    void loadRuns();
  }, []);

  async function toggleTheme() {
    const settings: Settings = {
      ...(state.settings ?? {
        theme: "system",
        dshOpsSourceDir: null,
        dshLiveCompactSourceDir: null,
      }),
      theme: theme === "system" ? "dark" : theme === "dark" ? "light" : "system",
    };

    try {
      await platform.rpc<Settings>("settings_set", { settings });
    } catch (cause) {
      console.error(cause);
    }
  }

  const activeMenu = MENU_ITEMS.find((item) => item.id === activeMenuId) ?? MENU_ITEMS[0];
  const themeLabel = THEME_LABELS[theme] ?? theme;

  return (
    <main className={collapsed ? "app is-collapsed" : "app"}>
      <header className="topbar">
        <div className="topbar-brand">
          <span className="brand-mark">D</span>
          <div className="topbar-text">
            <span className="topbar-title">dsh-benchmark</span>
            <span className="topbar-description">
              DeepSeek Harness 以及 dsh-ops、dsh-live-compact 等插件的跨平台测试解决方案
            </span>
          </div>
        </div>
      </header>

      <div className="statusbar">
        <nav className="breadcrumb" aria-label="面包屑">
          <span className="breadcrumb-root">首页</span>
          <span className="breadcrumb-separator">/</span>
          <span className="breadcrumb-current">{activeMenu.label}</span>
        </nav>
        <div className="status-items">
          <span className="status-chip">
            <span className="status-dot" />
            macOS Worker · 未连接
          </span>
          <span className="status-chip">
            <span className="status-dot" />
            Linux Worker · 未连接
          </span>
        </div>
      </div>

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
          <div className="overview">
            <section className="check-card" aria-label="系统测试状态">
              <header className="check-card-header">
                <div>
                  <h2>系统测试状态</h2>
                  <p className="check-card-subtitle">检测本机测试环境与相关工具链</p>
                </div>
                <button
                  className="ghost-button"
                  onClick={() => void checkSystem()}
                  disabled={checking}
                >
                  {checking ? "检测中…" : "重新检测"}
                </button>
              </header>

              {statusError ? <p className="check-error">检测失败：{statusError}</p> : null}

              {systemStatus ? (
                <>
                  <p className="check-meta">
                    系统：{systemStatus.osVersion ??
                      PLATFORM_LABELS[systemStatus.platform] ??
                      systemStatus.platform}{" "}
                    · {ARCH_LABELS[systemStatus.arch] ?? systemStatus.arch}
                  </p>
                  <ul className="check-list">
                    {systemStatus.checks.map((check) => (
                      <li key={check.id} className="check-row" title={check.detail ?? undefined}>
                        <span className={`check-dot is-${check.state}`} />
                        <span className="check-name">{check.name}</span>
                        <span
                          className={
                            check.state === "missing" ? "check-result is-missing" : "check-result"
                          }
                        >
                          {check.state === "ok"
                            ? (check.version ?? "已安装")
                            : check.state === "missing"
                              ? "未安装"
                              : "无法检测"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : checking ? (
                <p className="check-meta">正在检测…</p>
              ) : null}
            </section>

            <section className="check-card" aria-label="最近运行">
              <header className="check-card-header">
                <div>
                  <h2>最近运行</h2>
                  <p className="check-card-subtitle">基准运行历史与总体通过率</p>
                </div>
                <button
                  className="ghost-button"
                  onClick={() => void loadRuns()}
                  disabled={runsChecking}
                >
                  {runsChecking ? "刷新中…" : "刷新"}
                </button>
              </header>

              {runsUnsupported ? (
                <p className="check-meta">浏览器预览不读取运行历史；请使用 Tauri 桌面宿主。</p>
              ) : runsError ? (
                <p className="check-error">加载失败：{runsError}</p>
              ) : null}

              {runs && !runsUnsupported ? (
                runs.length === 0 ? (
                  <p className="check-meta">
                    暂无运行记录。启动一次基准后，这里会显示历史与通过率。
                  </p>
                ) : (
                  <>
                    <p className="check-meta">
                      共 {runs.length} 次运行 · 总通过率 {overallPassRate(runs)}
                    </p>
                    <ul className="check-list">
                      {runs.slice(0, 5).map((run) => (
                        <li key={run.id} className="check-row">
                          <span className={`bench-status is-${run.status}`}>
                            {RUN_STATUS_LABELS[run.status] ?? run.status}
                          </span>
                          <span className="check-name">{run.preset ?? run.id}</span>
                          <span className="check-result">
                            {run.passed}/{run.totalTasks} 通过 · {formatElapsed(run.elapsedMs)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )
              ) : null}
            </section>
          </div>
        </div>

        <div className="page" hidden={activeMenuId !== "projects"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <TestPresets platform={platform} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "benchmarks"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <BenchmarksPage platform={platform} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "notes"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <PluginDiagnosticsPage platform={platform} />
          </Suspense>
        </div>

        <div className="page" hidden={activeMenuId !== "perf"}>
          <Suspense fallback={<p className="page-placeholder">加载中…</p>}>
            <PerformancePage platform={platform} />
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
