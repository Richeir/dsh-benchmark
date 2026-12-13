import { useEffect, useState } from "react";
import { RpcError, type Platform } from "@app/platform";
import type {
  BenchmarkProfileInspect,
  PluginDiagnostics,
  PluginStatus,
  SystemStatus,
} from "@app/shared";

interface PluginDiagnosticsPageProps {
  platform: Platform;
}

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

const PROFILE_PLUGINS = ["dsh-ops", "dsh-live-compact"] as const;

function pluginState(plugin: PluginStatus): {
  label: string;
  state: "ok" | "missing" | "unknown";
} {
  if (!plugin.configured) return { label: "未配置源码目录", state: "missing" };
  if (!plugin.directoryExists) return { label: "目录不存在", state: "missing" };
  if (!plugin.hasPackageJson) return { label: "缺少 package.json", state: "unknown" };
  if (!plugin.entryExists) return { label: "未构建", state: "unknown" };
  return { label: "源码与构建就绪", state: "ok" };
}

function shortenHash(hash: string | null): string {
  if (!hash) return "—";
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 12)}…${hash.slice(-6)}`;
}

export function PluginDiagnosticsPage({ platform }: PluginDiagnosticsPageProps) {
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [checkingSystem, setCheckingSystem] = useState(true);
  const [diagnostics, setDiagnostics] = useState<PluginDiagnostics | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [loadingPlugins, setLoadingPlugins] = useState(true);
  const [profile, setProfile] = useState<BenchmarkProfileInspect | null>(null);
  const [profileUnsupported, setProfileUnsupported] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);

  async function checkSystem() {
    setCheckingSystem(true);
    setStatusError(null);
    try {
      setSystemStatus(await platform.rpc<SystemStatus>("system_status"));
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCheckingSystem(false);
    }
  }

  async function loadPlugins() {
    setLoadingPlugins(true);
    setPluginError(null);
    try {
      setDiagnostics(await platform.rpc<PluginDiagnostics>("plugin_diagnostics"));
    } catch (cause) {
      setPluginError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingPlugins(false);
    }
  }

  async function loadProfile() {
    setLoadingProfile(true);
    setProfileError(null);
    setProfileUnsupported(false);
    try {
      setProfile(
        await platform.rpc<BenchmarkProfileInspect>("benchmark_profile_inspect", {
          sourceHome: null,
        }),
      );
    } catch (cause) {
      if (cause instanceof RpcError && cause.code === "unsupported") {
        setProfileUnsupported(true);
      } else {
        setProfileError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      setLoadingProfile(false);
    }
  }

  function refreshAll() {
    void checkSystem();
    void loadPlugins();
    void loadProfile();
  }

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const nodeCheck = systemStatus?.checks.find((check) => check.id === "node");
  const dshCheck = systemStatus?.checks.find((check) => check.id === "dsh");
  const nodeReady = nodeCheck?.state === "ok";
  const cliReady = Boolean(profile?.desktopCliPath) || dshCheck?.state === "ok";
  const envClean = diagnostics ? diagnostics.envWarnings.length === 0 : null;
  const anyBusy = checkingSystem || loadingPlugins || loadingProfile;

  return (
    <div className="settings-page">
      <header className="diag-page-header">
        <div className="settings-header">
          <h2>环境诊断</h2>
          <p>
            检测基准运行预检、本机工具链与终端、dsh-ops / dsh-live-compact 构建状态及 DSH profile。
          </p>
        </div>
        <button className="ghost-button" onClick={refreshAll} disabled={anyBusy}>
          {anyBusy ? "检测中…" : "全部重新检测"}
        </button>
      </header>

      <section className="check-card diag-card" aria-label="基准运行预检">
        <header className="check-card-header">
          <div>
            <h3>基准运行预检</h3>
            <p className="check-card-subtitle">提前校验能否发起隔离评测以及环境是否存在污染变量</p>
          </div>
        </header>

        <div className="preflight-grid">
          <div className={`preflight-item is-${nodeCheck ? (nodeReady ? "ok" : nodeCheck.state) : "unknown"}`}>
            <span className="preflight-label">Node.js 22.6+</span>
            <strong className="preflight-value">
              {nodeCheck
                ? nodeReady
                  ? (nodeCheck.version ?? "已就绪")
                  : (nodeCheck.detail ?? "版本不满足或未安装")
                : "检测中…"}
            </strong>
          </div>

          <div
            className={`preflight-item is-${
              profileUnsupported
                ? "unknown"
                : profile
                  ? profile.hasCredentials
                    ? "ok"
                    : "missing"
                  : "unknown"
            }`}
          >
            <span className="preflight-label">DSH 凭据</span>
            <strong className="preflight-value">
              {profileUnsupported
                ? "需桌面宿主"
                : profile
                  ? profile.hasCredentials
                    ? ".credentials.yaml 就绪"
                    : "缺少 .credentials.yaml"
                  : "检测中…"}
            </strong>
          </div>

          <div
            className={`preflight-item is-${
              systemStatus || profile ? (cliReady ? "ok" : "missing") : "unknown"
            }`}
          >
            <span className="preflight-label">桌面 / DSH CLI</span>
            <strong className="preflight-value">
              {profile?.desktopCliPath
                ? "桌面自带 CLI 就绪"
                : dshCheck?.state === "ok"
                  ? "PATH dsh 就绪"
                  : profileUnsupported
                    ? "需桌面宿主"
                    : "未检测到 CLI"}
            </strong>
          </div>

          <div
            className={`preflight-item is-${
              envClean === null ? "unknown" : envClean ? "ok" : "unknown"
            }`}
          >
            <span className="preflight-label">评测环境变量</span>
            <strong className="preflight-value">
              {envClean === null
                ? "检测中…"
                : envClean
                  ? "纯净（无 SPINE_* 覆盖）"
                  : `发现 ${diagnostics?.envWarnings.length} 项覆盖`}
            </strong>
          </div>
        </div>

        {diagnostics && diagnostics.envWarnings.length > 0 ? (
          <div className="env-warning-box" role="status">
            <span>检测到影响压缩/评测基线的环境变量：</span>
            <div className="diag-checks-row">
              {diagnostics.envWarnings.map((item) => (
                <code key={item} className="diag-mini-chip is-warn">
                  {item}
                </code>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="check-card diag-card" aria-label="系统测试状态">
        <header className="check-card-header">
          <div>
            <h3>系统测试状态</h3>
            <p className="check-card-subtitle">检测本机测试环境、工具链与终端后端</p>
          </div>
          <button
            className="ghost-button"
            onClick={() => void checkSystem()}
            disabled={checkingSystem}
          >
            {checkingSystem ? "检测中…" : "重新检测"}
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
            <ul className="probe-grid">
              {systemStatus.checks.map((check) => (
                <li
                  key={check.id}
                  className={`probe-tile is-${check.state}`}
                  title={check.detail ?? undefined}
                >
                  <div className="probe-tile-top">
                    <span className={`check-dot is-${check.state}`} />
                    <span className="probe-name">{check.name}</span>
                  </div>
                  <span
                    className={
                      check.state === "missing" ? "probe-version is-missing" : "probe-version"
                    }
                  >
                    {check.state === "ok"
                      ? (check.version ?? "已安装")
                      : check.state === "missing"
                        ? "未安装"
                        : (check.detail ?? "无法检测")}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : checkingSystem ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>

      <section className="check-card diag-card" aria-label="插件源码目录">
        <header className="check-card-header">
          <div>
            <h3>插件源码目录</h3>
            <p className="check-card-subtitle">
              在设置页指定本地源码目录后，这里检查版本、入口构建文件与 Cordis 补丁；目录内容不会被修改
            </p>
          </div>
          <button
            className="ghost-button"
            onClick={() => void loadPlugins()}
            disabled={loadingPlugins}
          >
            {loadingPlugins ? "检测中…" : "重新检测"}
          </button>
        </header>

        {pluginError ? <p className="check-error">检测失败：{pluginError}</p> : null}

        {diagnostics ? (
          <ul className="diag-plugin-list">
            {diagnostics.plugins.map((plugin) => {
              const state = pluginState(plugin);
              return (
                <li
                  key={plugin.id}
                  className={`diag-plugin-card is-${state.state}`}
                  title={plugin.sourceDir ?? undefined}
                >
                  <div className="diag-plugin-top">
                    <div className="diag-plugin-title">
                      <span className={`check-dot is-${state.state}`} />
                      <span className="diag-plugin-name">{plugin.name}</span>
                      {plugin.version ? (
                        <span className="diag-version-tag">v{plugin.version}</span>
                      ) : null}
                    </div>
                    <span className={`diag-state-pill is-${state.state}`}>{state.label}</span>
                  </div>
                  <div className="diag-plugin-path">
                    {plugin.sourceDir ? (
                      <code>{plugin.sourceDir}</code>
                    ) : (
                      <span className="settings-muted">未在设置页指定目录</span>
                    )}
                  </div>
                  {plugin.configured && plugin.directoryExists ? (
                    <div className="diag-checks-row">
                      <span className={`diag-mini-chip ${plugin.hasPackageJson ? "is-ok" : "is-missing"}`}>
                        package.json {plugin.hasPackageJson ? "✓" : "✗"}
                      </span>
                      <span className={`diag-mini-chip ${plugin.entryExists ? "is-ok" : "is-missing"}`}>
                        {plugin.entryFile} {plugin.entryExists ? "✓" : "✗"}
                      </span>
                      <span className={`diag-mini-chip ${plugin.hasCordisPatch ? "is-ok" : "is-warn"}`}>
                        cordis.patch.yml {plugin.hasCordisPatch ? "✓" : "—"}
                      </span>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : loadingPlugins ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>

      <section className="check-card diag-card" aria-label="DSH profile">
        <header className="check-card-header">
          <div>
            <h3>DSH profile</h3>
            <p className="check-card-subtitle">凭据来源 home 的桌面 profile 配置与插件启用状态</p>
          </div>
          {profile ? (
            <div className="diag-profile-badges">
              <span className={`diag-state-pill ${profile.exists ? "is-ok" : "is-missing"}`}>
                {profile.exists ? "Home 存在" : "Home 不存在"}
              </span>
              <span className={`diag-state-pill ${profile.hasCredentials ? "is-ok" : "is-missing"}`}>
                {profile.hasCredentials ? "凭据就绪" : "缺少 .credentials.yaml"}
              </span>
              {PROFILE_PLUGINS.map((name) => {
                const active = profile.enabledPlugins.includes(name);
                return (
                  <span
                    key={name}
                    className={`diag-state-pill ${active ? "is-ok" : "is-unknown"}`}
                  >
                    {name} {active ? "已启用" : "未在 profile 中检测到"}
                  </span>
                );
              })}
            </div>
          ) : null}
        </header>

        {profileUnsupported ? (
          <p className="check-meta">浏览器预览不读取本地 DSH profile；请使用 Tauri 桌面宿主。</p>
        ) : profileError ? (
          <p className="check-error">检测失败：{profileError}</p>
        ) : profile ? (
          <div className="profile-grid">
            <div className="profile-kv is-wide">
              <span className="profile-k">Source Home</span>
              <code className="profile-v" title={profile.sourceHome}>
                {profile.sourceHome}
              </code>
            </div>
            <div className="profile-kv is-wide">
              <span className="profile-k">桌面自带 CLI</span>
              <code className="profile-v" title={profile.desktopCliPath ?? undefined}>
                {profile.desktopCliPath ?? "未检测到（默认探测 %LOCALAPPDATA%\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd）"}
              </code>
            </div>
            <div className="profile-kv">
              <span className="profile-k">Provider</span>
              <code className="profile-v">{profile.provider ?? "—"}</code>
            </div>
            <div className="profile-kv">
              <span className="profile-k">Model</span>
              <code className="profile-v">{profile.model ?? "—"}</code>
            </div>
            <div className="profile-kv">
              <span className="profile-k">Preset</span>
              <code className="profile-v">{profile.preset ?? "—"}</code>
            </div>
            <div className="profile-kv">
              <span className="profile-k">cordis.patch.yml SHA-256</span>
              <code className="profile-v" title={profile.profilePatchSha256 ?? undefined}>
                {shortenHash(profile.profilePatchSha256)}
              </code>
            </div>
            <div className="profile-kv">
              <span className="profile-k">cordis.yml SHA-256</span>
              <code className="profile-v" title={profile.profileCordisSha256 ?? undefined}>
                {shortenHash(profile.profileCordisSha256)}
              </code>
            </div>
          </div>
        ) : loadingProfile ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>
    </div>
  );
}
