import { useEffect, useState } from "react";
import { RpcError, type Platform } from "@app/platform";
import type { BenchmarkSettings, DatabaseInfo, McpServerStatus, Settings } from "@app/shared";

interface SettingsPageProps {
  platform: Platform;
}

type SourceField = "dshInstallDir" | "dshOpsSourceDir" | "dshLiveCompactSourceDir";
type BenchDirField = "sourceHome" | "artifactRoot";
type PickField = SourceField | BenchDirField;
type SettingsTab = "general" | "benchmark" | "mcp";

const PRESET_OPTIONS = [
  { value: "OPS (PTC)", label: "OPS (PTC)" },
  { value: "PTC 模式", label: "PTC 模式" },
] as const;

interface SourceSelection {
  field: SourceField;
  heading: string;
  description: string;
  label: string;
  title: string;
}

const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  dshInstallDir: null,
  dshOpsSourceDir: null,
  dshLiveCompactSourceDir: null,
  mcpEnabled: true,
  mcpPort: 9421,
};

const DEFAULT_MCP_PORT = 9421;

const MCP_STDIO_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      "dsh-benchmark": {
        command: "cargo",
        args: ["run", "--quiet", "-p", "dsh-mcp-server", "--bin", "dsh-benchmark-mcp", "--"],
      },
    },
  },
  null,
  2,
);

const DEFAULT_BENCH_SETTINGS: BenchmarkSettings = {
  sourceHome: null,
  dshExe: null,
  runnerPath: null,
  artifactRoot: null,
  defaultPreset: null,
  defaultTimeoutMs: null,
  retainRuns: 10,
};

const INSTALL_DIR_SELECTION: SourceSelection = {
  field: "dshInstallDir",
  heading: "DeepSeek Harness 安装目录",
  description: "用于定位桌面端自带 CLI 与可执行文件；留空则自动探测默认安装目录",
  label: "DeepSeek Harness 安装目录",
  title: "选择 DeepSeek Harness 安装目录",
};

const SOURCE_SELECTIONS: readonly SourceSelection[] = [
  {
    field: "dshOpsSourceDir",
    heading: "dsh-ops",
    description: "插件测试与诊断源码目录",
    label: "本地 dsh-ops 源代码目录",
    title: "选择本地 dsh-ops 源代码目录",
  },
  {
    field: "dshLiveCompactSourceDir",
    heading: "dsh-live-compact",
    description: "实时压缩流程源码目录",
    label: "本地 dsh-live-compact 源代码目录",
    title: "选择本地 dsh-live-compact 源代码目录",
  },
];

interface PickResult {
  field: PickField;
  text: string;
  error: boolean;
}

export function SettingsPage({ platform }: SettingsPageProps) {
  const benchmarkEnabled = platform.capabilities.benchmark;
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [benchDraft, setBenchDraft] = useState<BenchmarkSettings>(DEFAULT_BENCH_SETTINGS);
  const [benchTimeoutSeconds, setBenchTimeoutSeconds] = useState("");
  const [savingBench, setSavingBench] = useState(false);
  const [benchMessage, setBenchMessage] = useState<string | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openMessage, setOpenMessage] = useState<string | null>(null);
  const [openError, setOpenError] = useState(false);
  const [picking, setPicking] = useState<PickField | null>(null);
  const [pickResult, setPickResult] = useState<PickResult | null>(null);
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus | null>(null);
  const [mcpEnabledDraft, setMcpEnabledDraft] = useState(true);
  const [mcpPortDraft, setMcpPortDraft] = useState(String(DEFAULT_MCP_PORT));
  const [mcpBusy, setMcpBusy] = useState<"start" | "stop" | "save" | null>(null);
  const [mcpMessage, setMcpMessage] = useState<string | null>(null);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpCopied, setMcpCopied] = useState<"url" | "snippet" | null>(null);

  useEffect(() => {
    let active = true;

    platform
      .rpc<DatabaseInfo>("database_info")
      .then((result) => {
        if (active) setInfo(result);
      })
      .catch((cause) => {
        if (active) setLoadError(String(cause));
      });

    platform
      .rpc<Settings>("settings_get")
      .then((result) => {
        if (!active) return;
        setSettings(result);
        setMcpEnabledDraft(result.mcpEnabled);
        setMcpPortDraft(String(result.mcpPort));
      })
      .catch((cause) => {
        if (active) setLoadError(String(cause));
      });

    platform
      .rpc<McpServerStatus>("mcp_status")
      .then((result) => {
        if (active) setMcpStatus(result);
      })
      .catch((cause) => {
        if (active && !(cause instanceof RpcError && cause.code === "unsupported")) {
          setMcpError(cause instanceof Error ? cause.message : String(cause));
        }
      });

    platform
      .rpc<BenchmarkSettings>("benchmark_settings_get")
      .then((result) => {
        if (!active) return;
        setBenchDraft(result);
        setBenchTimeoutSeconds(
          result.defaultTimeoutMs === null ? "" : String(Math.round(result.defaultTimeoutMs / 1000)),
        );
      })
      .catch((cause) => {
        if (active && !(cause instanceof RpcError && cause.code === "unsupported")) {
          setLoadError(String(cause));
        }
      });

    return () => {
      active = false;
    };
  }, [platform]);

  async function openDirectory() {
    if (!info?.directory || opening) return;

    setOpening(true);
    setOpenMessage(null);
    setOpenError(false);

    try {
      await platform.rpc<null>("open_database_directory");
      setOpenMessage("已打开配置目录");
    } catch (cause) {
      setOpenError(true);
      setOpenMessage(`打开失败：${String(cause)}`);
    } finally {
      setOpening(false);
    }
  }

  async function pickSourceDir(selection: SourceSelection) {
    if (picking) return;

    setPicking(selection.field);
    setPickResult(null);

    try {
      const picked = await platform.rpc<string | null>("pick_directory", {
        title: selection.title,
      });
      if (!picked) {
        setPickResult({ field: selection.field, text: "已取消选择", error: false });
        return;
      }

      const next: Settings = {
        ...(settings ?? DEFAULT_SETTINGS),
        [selection.field]: picked,
      };
      const saved = await platform.rpc<Settings>("settings_set", { settings: next });
      setSettings(saved);
      setPickResult({ field: selection.field, text: "已保存", error: false });
    } catch (cause) {
      setPickResult({
        field: selection.field,
        text: `选择失败：${String(cause)}`,
        error: true,
      });
    } finally {
      setPicking(null);
    }
  }

  async function clearSourceDir(field: SourceField) {
    if (picking) return;

    setPicking(field);
    setPickResult(null);

    try {
      const next: Settings = {
        ...(settings ?? DEFAULT_SETTINGS),
        [field]: null,
      };
      const saved = await platform.rpc<Settings>("settings_set", { settings: next });
      setSettings(saved);
      setPickResult({ field, text: "已清除，恢复自动探测", error: false });
    } catch (cause) {
      setPickResult({
        field,
        text: `清除失败：${String(cause)}`,
        error: true,
      });
    } finally {
      setPicking(null);
    }
  }

  async function pickBenchDir(field: BenchDirField, title: string) {
    if (picking !== null) return;

    setPicking(field);
    setBenchMessage(null);
    setBenchError(null);

    try {
      const picked = await platform.rpc<string | null>("pick_directory", { title });
      if (picked) {
        updateBenchDraft({ [field]: picked });
      }
    } catch (cause) {
      setBenchError(`选择目录失败：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setPicking(null);
    }
  }

  function updateBenchDraft(patch: Partial<BenchmarkSettings>) {
    setBenchDraft((current) => ({ ...current, ...patch }));
    setBenchMessage(null);
    setBenchError(null);
  }

  async function saveBenchSettings() {
    const timeoutNumber = benchTimeoutSeconds.trim() === ""
      ? null
      : Number(benchTimeoutSeconds);
    if (timeoutNumber !== null && (!Number.isFinite(timeoutNumber) || timeoutNumber <= 0)) {
      setBenchError("默认超时必须是正数秒");
      return;
    }
    setSavingBench(true);
    setBenchMessage(null);
    setBenchError(null);
    try {
      const saved = await platform.rpc<BenchmarkSettings>("benchmark_settings_set", {
        settings: {
          ...benchDraft,
          defaultTimeoutMs: timeoutNumber === null ? null : Math.round(timeoutNumber * 1000),
        },
      });
      setBenchDraft(saved);
      setBenchTimeoutSeconds(
        saved.defaultTimeoutMs === null ? "" : String(Math.round(saved.defaultTimeoutMs / 1000)),
      );
      setBenchMessage("已保存；新发起的运行会使用这些默认值");
    } catch (cause) {
      setBenchError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingBench(false);
    }
  }

  function parseMcpPortDraft(): number | null {
    const trimmed = mcpPortDraft.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || (parsed !== 0 && (parsed < 1024 || parsed > 65535))) {
      return null;
    }
    return parsed;
  }

  async function handleMcpStart() {
    if (mcpBusy !== null) return;
    const port = parseMcpPortDraft();
    if (port === null) {
      setMcpError("端口必须是 0（随机端口）或 1024–65535 之间的整数");
      setMcpMessage(null);
      return;
    }
    setMcpBusy("start");
    setMcpMessage(null);
    setMcpError(null);
    try {
      const nextStatus = await platform.rpc<McpServerStatus>("mcp_start", { port });
      setMcpStatus(nextStatus);
      setMcpMessage(
        nextStatus.url ? `MCP 服务已开启：${nextStatus.url}` : "MCP 服务已开启",
      );
    } catch (cause) {
      setMcpError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setMcpBusy(null);
    }
  }

  async function handleMcpStop() {
    if (mcpBusy !== null) return;
    setMcpBusy("stop");
    setMcpMessage(null);
    setMcpError(null);
    try {
      const nextStatus = await platform.rpc<McpServerStatus>("mcp_stop");
      setMcpStatus(nextStatus);
      setMcpMessage("MCP 服务已关闭");
    } catch (cause) {
      setMcpError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setMcpBusy(null);
    }
  }

  async function handleMcpSave() {
    if (mcpBusy !== null) return;
    const port = parseMcpPortDraft();
    if (port === null) {
      setMcpError("端口必须是 0（随机端口）或 1024–65535 之间的整数");
      setMcpMessage(null);
      return;
    }
    const previousPort = settings?.mcpPort ?? DEFAULT_MCP_PORT;
    setMcpBusy("save");
    setMcpMessage(null);
    setMcpError(null);
    try {
      const next: Settings = {
        ...(settings ?? DEFAULT_SETTINGS),
        mcpEnabled: mcpEnabledDraft,
        mcpPort: port,
      };
      const saved = await platform.rpc<Settings>("settings_set", { settings: next });
      setSettings(saved);
      setMcpEnabledDraft(saved.mcpEnabled);
      setMcpPortDraft(String(saved.mcpPort));

      if (mcpStatus?.running && port !== previousPort) {
        const restarted = await platform.rpc<McpServerStatus>("mcp_start", { port });
        setMcpStatus(restarted);
        setMcpMessage(
          restarted.url
            ? `已保存并重启 MCP 服务：${restarted.url}`
            : "已保存并重启 MCP 服务",
        );
      } else {
        const refreshed = await platform.rpc<McpServerStatus>("mcp_status");
        setMcpStatus(refreshed);
        setMcpMessage("已保存 MCP 设置");
      }
    } catch (cause) {
      setMcpError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setMcpBusy(null);
    }
  }

  async function copyMcpText(kind: "url" | "snippet", text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMcpCopied(kind);
      window.setTimeout(() => {
        setMcpCopied((current) => (current === kind ? null : current));
      }, 1600);
    } catch {
      setMcpError("复制到剪贴板失败");
    }
  }

  const installDirValue = settings?.dshInstallDir ?? null;
  const installDirBusy = picking === "dshInstallDir";
  const installDirResult = pickResult?.field === "dshInstallDir" ? pickResult : null;

  return (
    <div className="settings-page settings-compact-page">
      <header className="bench-header">
        <div className="settings-header">
          <h2>设置</h2>
          <p>管理 DeepSeek Harness 安装目录、插件源码目录、测试设置、MCP 服务与本地存储。</p>
        </div>

        <nav className="bench-tabs" aria-label="设置视图">
          <button
            type="button"
            className={activeTab === "general" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("general")}
          >
            基础设置
          </button>
          <button
            type="button"
            className={activeTab === "benchmark" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("benchmark")}
          >
            测试设置
          </button>
          <button
            type="button"
            className={activeTab === "mcp" ? "bench-tab is-active" : "bench-tab"}
            onClick={() => setActiveTab("mcp")}
          >
            MCP 设置
          </button>
        </nav>
      </header>

      {activeTab === "general" ? (
        <>

      <section className="settings-card" aria-label="DeepSeek Harness 安装目录">
        <div className="settings-list">
          <div className="settings-item">
            <div className="settings-item-main">
              <div className="settings-item-head">
                <span className="settings-item-title">{INSTALL_DIR_SELECTION.heading}</span>
                <span className="settings-item-desc">{INSTALL_DIR_SELECTION.description}</span>
                {installDirResult ? (
                  <span className={installDirResult.error ? "save-status is-error" : "save-status"}>
                    {installDirResult.text}
                  </span>
                ) : null}
              </div>
              <div className="settings-item-value">
                {installDirValue ? (
                  <code className="settings-path" title={installDirValue}>
                    {installDirValue}
                  </code>
                ) : (
                  <span className="settings-muted">未设置（自动探测默认安装目录）</span>
                )}
              </div>
            </div>
            <div className="settings-item-actions">
              {installDirValue ? (
                <button
                  type="button"
                  className="ghost-button settings-action-btn"
                  onClick={() => void clearSourceDir("dshInstallDir")}
                  disabled={picking !== null}
                >
                  清除
                </button>
              ) : null}
              <button
                type="button"
                className="ghost-button settings-action-btn"
                onClick={() => void pickSourceDir(INSTALL_DIR_SELECTION)}
                disabled={picking !== null}
              >
                {installDirBusy ? "选择中…" : installDirValue ? "更换目录" : "选择目录"}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-card" aria-label="插件源码目录">
        <div className="settings-section-head">
          <h3>插件源码目录</h3>
          <span>供诊断与测试读取本地仓库，不会修改源码</span>
        </div>

        <div className="settings-list">
          {SOURCE_SELECTIONS.map((selection) => {
            const value = settings?.[selection.field];
            const busy = picking === selection.field;
            const result = pickResult?.field === selection.field ? pickResult : null;

            return (
              <div
                key={selection.field}
                className="settings-item"
                aria-label={`${selection.heading} 设置`}
              >
                <div className="settings-item-main">
                  <div className="settings-item-head">
                    <span className="settings-item-title">{selection.heading}</span>
                    <span className="settings-item-desc">{selection.description}</span>
                    {result ? (
                      <span className={result.error ? "save-status is-error" : "save-status"}>
                        {result.text}
                      </span>
                    ) : null}
                  </div>
                  <div className="settings-item-value">
                    {value ? (
                      <code className="settings-path" title={value}>
                        {value}
                      </code>
                    ) : (
                      <span className="settings-muted">未设置</span>
                    )}
                  </div>
                </div>
                <button
                  className="ghost-button settings-action-btn"
                  onClick={() => void pickSourceDir(selection)}
                  disabled={picking !== null}
                >
                  {busy ? "选择中…" : value ? "更换目录" : "选择目录"}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="settings-card" aria-label="配置存储">
        <div className="settings-list">
          <div className="settings-item">
            <div className="settings-item-main">
              <div className="settings-item-head">
                <span className="settings-item-title">配置存储</span>
                <span className="settings-item-desc">本地 JSON 配置目录</span>
                {openMessage ? (
                  <span className={openError ? "save-status is-error" : "save-status"}>
                    {openMessage}
                  </span>
                ) : null}
              </div>
              <div className="settings-item-value">
                {info?.path ? (
                  <code className="settings-path" title={info.path}>
                    {info.path}
                  </code>
                ) : info ? (
                  <span className="settings-muted">浏览器预览不写入本地配置</span>
                ) : (
                  <span className="settings-muted">正在读取…</span>
                )}
              </div>
              {loadError ? <p className="check-error">读取失败：{loadError}</p> : null}
            </div>
            <button
              className="ghost-button settings-action-btn"
              onClick={() => void openDirectory()}
              disabled={!info?.directory || opening}
            >
              {opening ? "打开中…" : "打开目录"}
            </button>
          </div>
        </div>
      </section>
        </>
      ) : null}

      {activeTab === "benchmark" ? (
        benchmarkEnabled ? (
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
                void saveBenchSettings();
              }}
            >
              <div className="bench-field-row">
                <div className="bench-field">
                  <span className="bench-label">默认 DSH_HOME（留空 = ~/.dsh）</span>
                  <div className="bench-input-group">
                    <input
                      type="text"
                      placeholder="C:\\Users\\you\\.dsh"
                      value={benchDraft.sourceHome ?? ""}
                      onChange={(event) =>
                        updateBenchDraft({
                          sourceHome: event.target.value === "" ? null : event.target.value,
                        })
                      }
                    />
                    {benchDraft.sourceHome ? (
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => updateBenchDraft({ sourceHome: null })}
                        disabled={picking !== null}
                      >
                        清除
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => void pickBenchDir("sourceHome", "选择默认 DSH_HOME 目录")}
                      disabled={picking !== null}
                    >
                      {picking === "sourceHome" ? "选择中…" : "选择目录"}
                    </button>
                  </div>
                </div>

                <label className="bench-field">
                  <span className="bench-label">默认 Agent 预设</span>
                  <select
                    value={benchDraft.defaultPreset ?? ""}
                    onChange={(event) =>
                      updateBenchDraft({
                        defaultPreset: event.target.value === "" ? null : event.target.value,
                      })
                    }
                  >
                    <option value="">未设置</option>
                    {PRESET_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                    {benchDraft.defaultPreset !== null &&
                    !PRESET_OPTIONS.some((option) => option.value === benchDraft.defaultPreset) ? (
                      <option value={benchDraft.defaultPreset}>{benchDraft.defaultPreset}</option>
                    ) : null}
                  </select>
                </label>
              </div>

              <div className="bench-field-row">
                <label className="bench-field">
                  <span className="bench-label">默认单任务超时（秒，留空默认 60 秒）</span>
                  <input
                    type="number"
                    min="1"
                    placeholder="默认 60"
                    value={benchTimeoutSeconds}
                    onChange={(event) => setBenchTimeoutSeconds(event.target.value)}
                  />
                </label>

                <label className="bench-field">
                  <span className="bench-label">保留运行记录（0 = 不清理）</span>
                  <input
                    type="number"
                    min="0"
                    max="1000"
                    value={benchDraft.retainRuns}
                    onChange={(event) =>
                      updateBenchDraft({
                        retainRuns: Math.max(0, Math.min(1000, Number(event.target.value) || 0)),
                      })
                    }
                  />
                </label>
              </div>

              <div className="settings-section-head">
                <h3>高级路径</h3>
                <span>留空则使用默认路径或由启动器自动解析</span>
              </div>
              <div className="bench-form">
                <label className="bench-field">
                  <span className="bench-label">DSH 可执行文件（留空由启动器解析）</span>
                  <input
                    type="text"
                    value={benchDraft.dshExe ?? ""}
                    onChange={(event) =>
                      updateBenchDraft({
                        dshExe: event.target.value === "" ? null : event.target.value,
                      })
                    }
                  />
                </label>
                <label className="bench-field">
                  <span className="bench-label">Runner 脚本（留空使用 tools/bench/run.ts）</span>
                  <input
                    type="text"
                    value={benchDraft.runnerPath ?? ""}
                    onChange={(event) =>
                      updateBenchDraft({
                        runnerPath: event.target.value === "" ? null : event.target.value,
                      })
                    }
                  />
                </label>
                <div className="bench-field">
                  <span className="bench-label">产物根目录（留空使用 app data/bench/runs）</span>
                  <div className="bench-input-group">
                    <input
                      type="text"
                      value={benchDraft.artifactRoot ?? ""}
                      onChange={(event) =>
                        updateBenchDraft({
                          artifactRoot: event.target.value === "" ? null : event.target.value,
                        })
                      }
                    />
                    {benchDraft.artifactRoot ? (
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => updateBenchDraft({ artifactRoot: null })}
                        disabled={picking !== null}
                      >
                        清除
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => void pickBenchDir("artifactRoot", "选择 Benchmark 产物根目录")}
                      disabled={picking !== null}
                    >
                      {picking === "artifactRoot" ? "选择中…" : "选择目录"}
                    </button>
                  </div>
                </div>
              </div>

              {benchError ? <p className="bench-error">{benchError}</p> : null}
              {benchMessage ? <p className="save-status">{benchMessage}</p> : null}

              <div className="bench-inline-actions">
                <button type="submit" className="primary-button" disabled={savingBench}>
                  {savingBench ? "保存中…" : "保存设置"}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="check-card bench-card bench-settings-card">
            <h3>默认运行配置</h3>
            <p className="bench-empty">
              浏览器预览不支持读写性能测试默认配置；请使用 Tauri 桌面宿主（<code>npm run tauri:dev</code>）。
            </p>
          </div>
        )
      ) : null}

      {activeTab === "mcp" ? (
        <div className="check-card bench-card bench-settings-card">
          <header className="check-card-header">
            <div>
              <h3>MCP 服务控制</h3>
              <p className="check-card-subtitle">
                通过本地 Streamable HTTP 暴露 MCP 接口，供第三方 Harness 自动化控制 dsh-benchmark
              </p>
            </div>
            <span className={mcpStatus?.running ? "save-status" : "settings-muted"}>
              {mcpStatus ? (mcpStatus.running ? "运行中" : "已停止") : "读取中…"}
            </span>
          </header>

          <div className="settings-list">
            <div className="settings-item">
              <div className="settings-item-main">
                <div className="settings-item-head">
                  <span className="settings-item-title">当前服务地址</span>
                  <span className="settings-item-desc">仅监听本机回环地址（127.0.0.1）</span>
                </div>
                <div className="settings-item-value">
                  {mcpStatus?.running && mcpStatus.url ? (
                    <code className="settings-path" title={mcpStatus.url}>
                      {mcpStatus.url}
                    </code>
                  ) : (
                    <span className="settings-muted">服务未运行</span>
                  )}
                </div>
              </div>
              <div className="settings-item-actions">
                {mcpStatus?.running && mcpStatus.url ? (
                  <button
                    type="button"
                    className="ghost-button settings-action-btn"
                    onClick={() => void copyMcpText("url", mcpStatus.url!)}
                  >
                    {mcpCopied === "url" ? "已复制" : "复制地址"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="primary-button settings-action-btn"
                  onClick={() => void handleMcpStart()}
                  disabled={mcpBusy !== null || mcpStatus?.running === true}
                >
                  {mcpBusy === "start" ? "开启中…" : "开启"}
                </button>
                <button
                  type="button"
                  className="ghost-button settings-action-btn"
                  onClick={() => void handleMcpStop()}
                  disabled={mcpBusy !== null || !mcpStatus?.running}
                >
                  {mcpBusy === "stop" ? "关闭中…" : "关闭"}
                </button>
              </div>
            </div>

            {mcpStatus?.running && mcpStatus.healthUrl ? (
              <div className="settings-item">
                <div className="settings-item-main">
                  <div className="settings-item-head">
                    <span className="settings-item-title">健康检查地址</span>
                    <span className="settings-item-desc">GET 返回服务存活状态</span>
                  </div>
                  <div className="settings-item-value">
                    <code className="settings-path" title={mcpStatus.healthUrl}>
                      {mcpStatus.healthUrl}
                    </code>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="settings-item">
              <div className="settings-item-main">
                <div className="settings-item-head">
                  <span className="settings-item-title">发现文件路径</span>
                  <span className="settings-item-desc">stdio 代理与第三方工具通过此文件自动发现端口</span>
                </div>
                <div className="settings-item-value">
                  <code
                    className="settings-path"
                    title={mcpStatus?.discoveryPath ?? "~/.tranquillitatis-lab/dsh-benchmark/mcp-server.json"}
                  >
                    {mcpStatus?.discoveryPath ?? "~/.tranquillitatis-lab/dsh-benchmark/mcp-server.json"}
                  </code>
                </div>
              </div>
            </div>
          </div>

          <div className="settings-section-head">
            <h3>服务配置</h3>
            <span>端口 0 表示由系统自动分配随机可用端口；修改后若服务运行中将自动重启</span>
          </div>

          <form
            className="bench-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleMcpSave();
            }}
          >
            <div className="bench-field-row">
              <label className="bench-field">
                <span className="bench-label">监听端口（默认 9421，0 = 随机端口）</span>
                <div className="bench-input-group">
                  <input
                    type="number"
                    min="0"
                    max="65535"
                    value={mcpPortDraft}
                    onChange={(event) => {
                      setMcpPortDraft(event.target.value);
                      setMcpMessage(null);
                      setMcpError(null);
                    }}
                  />
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      setMcpPortDraft("0");
                      setMcpMessage(null);
                      setMcpError(null);
                    }}
                  >
                    随机端口
                  </button>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      setMcpPortDraft(String(DEFAULT_MCP_PORT));
                      setMcpMessage(null);
                      setMcpError(null);
                    }}
                  >
                    恢复 9421
                  </button>
                </div>
              </label>

              <label className="bench-field">
                <span className="bench-label">监听地址</span>
                <input type="text" value="127.0.0.1" readOnly disabled />
              </label>
            </div>

            <label className="bench-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={mcpEnabledDraft}
                onChange={(event) => {
                  setMcpEnabledDraft(event.target.checked);
                  setMcpMessage(null);
                  setMcpError(null);
                }}
              />
              <span className="bench-label" style={{ margin: 0 }}>
                启动应用时自动开启 MCP 服务
              </span>
            </label>

            {mcpError ? <p className="bench-error">{mcpError}</p> : null}
            {mcpMessage ? <p className="save-status">{mcpMessage}</p> : null}

            <div className="bench-inline-actions">
              <button type="submit" className="primary-button" disabled={mcpBusy !== null}>
                {mcpBusy === "save" ? "保存中…" : "保存设置"}
              </button>
            </div>
          </form>

          <div className="settings-section-head">
            <h3>第三方 Harness 接入（.mcp.json）</h3>
            <span>通过 stdio 接入时会自动代理至运行中的桌面端，或回退到无头模式</span>
          </div>

          <div className="settings-item">
            <div className="settings-item-main">
              <pre className="settings-path" style={{ whiteSpace: "pre-wrap", margin: 0 }}>
                {MCP_STDIO_SNIPPET}
              </pre>
            </div>
            <button
              type="button"
              className="ghost-button settings-action-btn"
              onClick={() => void copyMcpText("snippet", MCP_STDIO_SNIPPET)}
            >
              {mcpCopied === "snippet" ? "已复制" : "复制配置"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
