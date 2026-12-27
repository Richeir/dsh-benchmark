import { useEffect, useState } from "react";
import { RpcError, type Platform } from "@app/platform";
import type {
  BenchmarkProfileInspect,
  PluginBuildInstallRes,
  PluginDiagnostics,
  PluginStatus,
  ProfilePluginStatus,
  SwebenchDiagnostics,
  SwebenchQuickSetupRes,
  SystemStatus,
} from "@app/shared";

const MANUAL_SETUP_COMMANDS = `# 1) 创建 Python 3.12 虚拟环境（位于仓库 target/swebench-venv）并安装依赖
uv venv --python 3.12 target/swebench-venv
uv pip install --python target/swebench-venv/Scripts/python.exe swebench datasets docker

# 2) 修补 Windows 下 swebench 写 eval.sh / patch.diff 的 CRLF 问题
target/swebench-venv/Scripts/python.exe -c "import pathlib, swebench.harness.run_evaluation as m; p=pathlib.Path(m.__file__); nl='newline='+chr(39)+chr(92)+'n'+chr(39); ls=p.read_text(encoding='utf-8').splitlines(True); out=[(l.rstrip('\\r\\n')[:-1]+', '+nl+')'+l[len(l.rstrip('\\r\\n')):]) if ('patch_file.write_text(' in l or 'eval_file.write_text(' in l) and 'newline=' not in l and l.rstrip().endswith(')') else l for l in ls]; p.write_text(''.join(out), encoding='utf-8'); print('patched:', p)"

# 3) 预拉内置题库 Git 镜像缓存（避免运行时临时下载）
New-Item -ItemType Directory -Force target/experiments/_cache/repos | Out-Null
git clone --mirror -- https://github.com/psf/requests.git target/experiments/_cache/repos/psf__requests.git`;

interface PluginInstallOutcome {
  ok: boolean;
  summary: string;
  output?: string;
}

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

function profilePluginBadge(plugin: ProfilePluginStatus): {
  tone: "is-ok" | "is-unknown" | "is-missing" | "is-muted";
  text: string;
} {
  switch (plugin.state) {
    case "enabled":
      return { tone: "is-ok", text: "已启用" };
    case "installed":
      return { tone: "is-unknown", text: "已安装" };
    case "warning":
      return { tone: "is-missing", text: "异常" };
    default:
      return { tone: "is-muted", text: "未安装" };
  }
}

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
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installResults, setInstallResults] = useState<Record<string, PluginInstallOutcome>>({});
  const [sweDiag, setSweDiag] = useState<SwebenchDiagnostics | null>(null);
  const [sweError, setSweError] = useState<string | null>(null);
  const [sweUnsupported, setSweUnsupported] = useState(false);
  const [loadingSwe, setLoadingSwe] = useState(true);
  const [runningSweSetup, setRunningSweSetup] = useState(false);
  const [sweSetupResult, setSweSetupResult] = useState<PluginInstallOutcome | null>(null);
  const [copiedCommands, setCopiedCommands] = useState(false);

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

  async function loadSwebench() {
    setLoadingSwe(true);
    setSweError(null);
    setSweUnsupported(false);
    try {
      setSweDiag(await platform.rpc<SwebenchDiagnostics>("swebench_diagnostics"));
    } catch (cause) {
      if (cause instanceof RpcError && cause.code === "unsupported") {
        setSweUnsupported(true);
      } else {
        setSweError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      setLoadingSwe(false);
    }
  }

  async function runSwebenchQuickSetup() {
    if (runningSweSetup) return;
    setRunningSweSetup(true);
    setSweSetupResult(null);
    try {
      const res = await platform.rpc<SwebenchQuickSetupRes>("swebench_quick_setup", {
        exportSample: false,
      });
      setSweDiag(res.diagnostics);
      setSweSetupResult({
        ok: res.ok,
        summary: res.summary,
        output: res.output || undefined,
      });
      void checkSystem();
    } catch (cause) {
      setSweSetupResult({
        ok: false,
        summary: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setRunningSweSetup(false);
    }
  }

  async function copyManualCommands() {
    try {
      await navigator.clipboard.writeText(MANUAL_SETUP_COMMANDS);
      setCopiedCommands(true);
      setTimeout(() => setCopiedCommands(false), 2000);
    } catch {
      setSweSetupResult({ ok: false, summary: "复制到剪贴板失败，请手动展开命令复制" });
    }
  }

  function refreshAll() {
    void checkSystem();
    void loadPlugins();
    void loadProfile();
    void loadSwebench();
  }

  async function buildAndInstall(pluginId: string) {
    if (installingId !== null) return;
    setInstallingId(pluginId);
    setInstallResults((current) => {
      const next = { ...current };
      delete next[pluginId];
      return next;
    });
    try {
      const res = await platform.rpc<PluginBuildInstallRes>("plugin_build_install", {
        pluginId,
      });
      setInstallResults((current) => ({
        ...current,
        [pluginId]: {
          ok: true,
          summary: `已安装 ${res.tarballName} 到 ${res.profile} profile；如桌面端已打开请重启 DeepSeek Harness`,
          output: res.output,
        },
      }));
      await Promise.all([loadPlugins(), loadProfile()]);
    } catch (cause) {
      const message =
        cause instanceof RpcError && cause.code === "unsupported"
          ? "浏览器预览不支持本地编译安装，请在 Tauri 桌面宿主中使用"
          : cause instanceof Error
            ? cause.message
            : String(cause);
      setInstallResults((current) => ({
        ...current,
        [pluginId]: {
          ok: false,
          summary: message,
        },
      }));
    } finally {
      setInstallingId(null);
    }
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
  const anyBusy =
    checkingSystem || loadingPlugins || loadingProfile || loadingSwe || installingId !== null || runningSweSetup;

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

      <section className="check-card diag-card" aria-label="SWE-bench 环境准备">
        <header className="check-card-header">
          <div>
            <h3>SWE-bench 环境准备</h3>
            <p className="check-card-subtitle">
              检测 Docker / Podman 容器环境与 Python swebench 虚拟环境（内置 4 道 SWE-bench_Lite 示例题，无需额外导出）
            </p>
          </div>
          <div className="bench-inline-actions">
            {sweDiag ? (
              <span className={`diag-state-pill ${sweDiag.ready ? "is-ok" : "is-unknown"}`}>
                {sweDiag.ready ? "全部就绪" : "待准备"}
              </span>
            ) : null}
            <button
              className="ghost-button"
              onClick={() => void loadSwebench()}
              disabled={loadingSwe || runningSweSetup}
            >
              {loadingSwe ? "检测中…" : "重新检测"}
            </button>
          </div>
        </header>

        {sweUnsupported ? (
          <p className="check-meta">浏览器预览不支持检测容器运行时或初始化 Python 环境；请使用 Tauri 桌面宿主。</p>
        ) : sweError ? (
          <p className="check-error">检测失败：{sweError}</p>
        ) : sweDiag ? (
          <>
            <div className="preflight-grid">
              <div className={`preflight-item is-${sweDiag.containerState}`}>
                <span className="preflight-label">Docker / Podman</span>
                <strong className="preflight-value">
                  {sweDiag.containerState === "ok"
                    ? (sweDiag.containerRuntime ?? "已就绪")
                    : sweDiag.containerState === "missing"
                      ? "未安装"
                      : "未启动"}
                </strong>
                <span className="check-meta">{sweDiag.containerDetail}</span>
              </div>

              <div
                className={`preflight-item is-${
                  sweDiag.venvExists && sweDiag.packagesReady ? "ok" : sweDiag.venvExists ? "unknown" : "missing"
                }`}
              >
                <span className="preflight-label">Python swebench 环境</span>
                <strong className="preflight-value">
                  {sweDiag.packagesReady
                    ? "已就绪"
                    : sweDiag.venvExists
                      ? `缺少：${sweDiag.missingPackages.join(", ")}`
                      : "未创建 venv"}
                </strong>
                <span className="check-meta" title={sweDiag.venvPython}>
                  {sweDiag.crlfPatched === true
                    ? `CRLF 已修补 · ${sweDiag.venvPython}`
                    : sweDiag.crlfPatched === false
                      ? `待修补 Windows CRLF · ${sweDiag.venvPython}`
                      : sweDiag.venvPython}
                </span>
              </div>

              <div
                className={`preflight-item is-${
                  sweDiag.missingRepos.length === 0 ? "ok" : "missing"
                }`}
              >
                <span className="preflight-label">题库 Git 镜像缓存</span>
                <strong className="preflight-value">
                  {sweDiag.missingRepos.length === 0
                    ? `已缓存（${sweDiag.cachedRepos.length}/${sweDiag.requiredRepos.length}）`
                    : `待拉取：${sweDiag.missingRepos.join(", ")}`}
                </strong>
                <span className="check-meta" title={sweDiag.repoCacheDir}>
                  {sweDiag.missingRepos.length === 0
                    ? sweDiag.cachedRepos.join(", ") || "内置题库无需额外仓库"
                    : "预拉后运行 SWE-bench 无需临时克隆"}
                </span>
              </div>
            </div>

            <div className="swebench-setup-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => void runSwebenchQuickSetup()}
                disabled={runningSweSetup}
              >
                {runningSweSetup ? "正在准备环境与拉取仓库…" : "一键准备 SWE-bench 环境"}
              </button>
              <button
                type="button"
                className="ghost-button"
                onClick={() => void copyManualCommands()}
              >
                {copiedCommands ? "已复制命令" : "复制手动准备命令"}
              </button>
            </div>

            {sweSetupResult ? (
              <div className={sweSetupResult.ok ? "diag-install-status is-ok" : "diag-install-status is-error"}>
                <p>{sweSetupResult.summary}</p>
                {sweSetupResult.output ? (
                  <details className="diag-install-log" open={!sweSetupResult.ok}>
                    <summary>查看准备日志</summary>
                    <pre>{sweSetupResult.output}</pre>
                  </details>
                ) : null}
              </div>
            ) : null}

            <details className="diag-install-log">
              <summary>查看手动 PowerShell 准备命令</summary>
              <pre className="swebench-cmd-block">{MANUAL_SETUP_COMMANDS}</pre>
            </details>
          </>
        ) : loadingSwe ? (
          <p className="check-meta">正在检测 SWE-bench 环境…</p>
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
              const canInstall =
                plugin.configured && plugin.directoryExists && plugin.hasPackageJson;
              const isInstalling = installingId === plugin.id;
              const outcome = installResults[plugin.id];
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
                  <div className="diag-plugin-footer">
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
                    ) : (
                      <span className="settings-muted">请先在设置页配置有效源码目录</span>
                    )}
                    <button
                      type="button"
                      className="primary-button diag-install-btn"
                      onClick={() => void buildAndInstall(plugin.id)}
                      disabled={!canInstall || installingId !== null}
                      title="打包本地源码并通过桌面自带 CLI 安装到 DeepSeek Harness Desktop (desktop profile)"
                    >
                      {isInstalling ? "编译安装中…" : "编译安装"}
                    </button>
                  </div>
                  {outcome ? (
                    <div className={outcome.ok ? "diag-install-status is-ok" : "diag-install-status is-error"}>
                      <p>{outcome.summary}</p>
                      {outcome.output ? (
                        <details className="diag-install-log">
                          <summary>查看安装日志</summary>
                          <pre>{outcome.output}</pre>
                        </details>
                      ) : null}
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
          <div className="bench-inline-actions">
            {profile ? (
              <div className="diag-profile-badges">
                <span className={`diag-state-pill ${profile.exists ? "is-ok" : "is-missing"}`}>
                  {profile.exists ? "Home 存在" : "Home 不存在"}
                </span>
                <span className={`diag-state-pill ${profile.hasCredentials ? "is-ok" : "is-missing"}`}>
                  {profile.hasCredentials ? "凭据就绪" : "缺少 .credentials.yaml"}
                </span>
                {profile.plugins.map((plugin) => {
                  const badge = profilePluginBadge(plugin);
                  return (
                    <span
                      key={plugin.id}
                      className={`diag-state-pill ${badge.tone}`}
                      title={plugin.detail}
                    >
                      {plugin.id} {badge.text}
                    </span>
                  );
                })}
              </div>
            ) : null}
            <button
              className="ghost-button"
              onClick={() => void loadProfile()}
              disabled={loadingProfile}
            >
              {loadingProfile ? "检测中…" : "重新检测"}
            </button>
          </div>
        </header>

        {profileUnsupported ? (
          <p className="check-meta">浏览器预览不读取本地 DSH profile；请使用 Tauri 桌面宿主。</p>
        ) : profileError ? (
          <p className="check-error">检测失败：{profileError}</p>
        ) : profile ? (
          <>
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
                  {profile.desktopCliPath ?? "未检测到（可在设置页指定 DeepSeek Harness 安装目录）"}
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

            {profile.plugins.length > 0 ? (
              <div className="profile-plugins-grid" aria-label="Profile 插件状态明细">
                {profile.plugins.map((plugin) => {
                  const badge = profilePluginBadge(plugin);
                  return (
                    <div
                      key={plugin.id}
                      className={`profile-plugin-card ${badge.tone}`}
                      title={plugin.dependency ?? undefined}
                    >
                      <div className="diag-plugin-top">
                        <div className="diag-plugin-title">
                          <span className="diag-plugin-name">{plugin.id}</span>
                          {plugin.installedVersion ? (
                            <span className="diag-version-tag">v{plugin.installedVersion}</span>
                          ) : null}
                        </div>
                        <span className={`diag-state-pill ${badge.tone}`}>{badge.text}</span>
                      </div>
                      <p className="profile-plugin-detail">{plugin.detail}</p>
                      <div className="diag-checks-row">
                        <span
                          className={`diag-mini-chip ${plugin.dependency ? "is-ok" : ""}`}
                          title={plugin.dependency ?? undefined}
                        >
                          package.json {plugin.dependency ? "✓" : "—"}
                        </span>
                        <span
                          className={`diag-mini-chip ${plugin.installedInNodeModules ? "is-ok" : "is-missing"}`}
                        >
                          node_modules {plugin.installedInNodeModules ? "✓" : "✗"}
                        </span>
                        <span
                          className={`diag-mini-chip ${plugin.bundleEnabled ? "is-ok" : "is-warn"}`}
                        >
                          bundles {plugin.bundleEnabled ? "✓" : "—"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </>
        ) : loadingProfile ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>
    </div>
  );
}
