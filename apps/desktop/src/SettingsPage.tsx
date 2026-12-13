import { useEffect, useState } from "react";
import { RpcError, type Platform } from "@app/platform";
import type { BenchmarkSettings, DatabaseInfo, Settings } from "@app/shared";

interface SettingsPageProps {
  platform: Platform;
}

type SourceField = "dshInstallDir" | "dshOpsSourceDir" | "dshLiveCompactSourceDir";
type PickField = SourceField | "artifactRoot";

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
};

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
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [benchSettings, setBenchSettings] = useState<BenchmarkSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openMessage, setOpenMessage] = useState<string | null>(null);
  const [openError, setOpenError] = useState(false);
  const [picking, setPicking] = useState<PickField | null>(null);
  const [pickResult, setPickResult] = useState<PickResult | null>(null);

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
        if (active) setSettings(result);
      })
      .catch((cause) => {
        if (active) setLoadError(String(cause));
      });

    platform
      .rpc<BenchmarkSettings>("benchmark_settings_get")
      .then((result) => {
        if (active) setBenchSettings(result);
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

  async function pickArtifactRoot() {
    if (picking) return;

    setPicking("artifactRoot");
    setPickResult(null);

    try {
      const picked = await platform.rpc<string | null>("pick_directory", {
        title: "选择 Benchmark 产物根目录",
      });
      if (!picked) {
        setPickResult({ field: "artifactRoot", text: "已取消选择", error: false });
        return;
      }

      const next: BenchmarkSettings = {
        ...(benchSettings ?? DEFAULT_BENCH_SETTINGS),
        artifactRoot: picked,
      };
      const saved = await platform.rpc<BenchmarkSettings>("benchmark_settings_set", {
        settings: next,
      });
      setBenchSettings(saved);
      setPickResult({ field: "artifactRoot", text: "已保存", error: false });
    } catch (cause) {
      setPickResult({
        field: "artifactRoot",
        text: `选择失败：${String(cause)}`,
        error: true,
      });
    } finally {
      setPicking(null);
    }
  }

  async function clearArtifactRoot() {
    if (picking) return;

    setPicking("artifactRoot");
    setPickResult(null);

    try {
      const next: BenchmarkSettings = {
        ...(benchSettings ?? DEFAULT_BENCH_SETTINGS),
        artifactRoot: null,
      };
      const saved = await platform.rpc<BenchmarkSettings>("benchmark_settings_set", {
        settings: next,
      });
      setBenchSettings(saved);
      setPickResult({ field: "artifactRoot", text: "已清除，恢复默认目录", error: false });
    } catch (cause) {
      setPickResult({
        field: "artifactRoot",
        text: `清除失败：${String(cause)}`,
        error: true,
      });
    } finally {
      setPicking(null);
    }
  }

  const installDirValue = settings?.dshInstallDir ?? null;
  const installDirBusy = picking === "dshInstallDir";
  const installDirResult = pickResult?.field === "dshInstallDir" ? pickResult : null;
  const artifactRootValue = benchSettings?.artifactRoot ?? null;
  const artifactRootBusy = picking === "artifactRoot";
  const artifactRootResult = pickResult?.field === "artifactRoot" ? pickResult : null;

  return (
    <div className="settings-page settings-compact-page">
      <header className="settings-header">
        <h2>设置</h2>
        <p>管理 DeepSeek Harness 安装目录、插件源码目录与本地配置存储。</p>
      </header>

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
                <span className="settings-item-title">Benchmark 产物目录</span>
                <span className="settings-item-desc">
                  存放性能测试的工作区、日志与结果摘要；留空则使用默认 app data/bench/runs
                </span>
                {artifactRootResult ? (
                  <span className={artifactRootResult.error ? "save-status is-error" : "save-status"}>
                    {artifactRootResult.text}
                  </span>
                ) : null}
              </div>
              <div className="settings-item-value">
                {artifactRootValue ? (
                  <code className="settings-path" title={artifactRootValue}>
                    {artifactRootValue}
                  </code>
                ) : (
                  <span className="settings-muted">未设置（使用默认 app data/bench/runs）</span>
                )}
              </div>
            </div>
            <div className="settings-item-actions">
              {artifactRootValue ? (
                <button
                  type="button"
                  className="ghost-button settings-action-btn"
                  onClick={() => void clearArtifactRoot()}
                  disabled={picking !== null}
                >
                  清除
                </button>
              ) : null}
              <button
                type="button"
                className="ghost-button settings-action-btn"
                onClick={() => void pickArtifactRoot()}
                disabled={picking !== null}
              >
                {artifactRootBusy ? "选择中…" : artifactRootValue ? "更换目录" : "选择目录"}
              </button>
            </div>
          </div>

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
    </div>
  );
}
