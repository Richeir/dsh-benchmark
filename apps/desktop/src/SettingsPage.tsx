import { useEffect, useState } from "react";
import type { Platform } from "@app/platform";
import type { DatabaseInfo, Settings } from "@app/shared";

interface SettingsPageProps {
  platform: Platform;
}

type SourceField = "dshOpsSourceDir" | "dshLiveCompactSourceDir";

interface SourceSelection {
  field: SourceField;
  heading: string;
  description: string;
  label: string;
  title: string;
}

const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  lastWorkspaceId: null,
  dshOpsSourceDir: null,
  dshLiveCompactSourceDir: null,
};

const SOURCE_SELECTIONS: readonly SourceSelection[] = [
  {
    field: "dshOpsSourceDir",
    heading: "dsh-ops",
    description: "指定本地 dsh-ops 源代码目录，供插件测试与诊断读取源码。",
    label: "本地 dsh-ops 源代码目录",
    title: "选择本地 dsh-ops 源代码目录",
  },
  {
    field: "dshLiveCompactSourceDir",
    heading: "dsh-live-compact",
    description: "指定本地 dsh-live-compact 源代码目录，供实时压缩流程读取源码。",
    label: "本地 dsh-live-compact 源代码目录",
    title: "选择本地 dsh-live-compact 源代码目录",
  },
];

interface PickResult {
  field: SourceField;
  text: string;
  error: boolean;
}

export function SettingsPage({ platform }: SettingsPageProps) {
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [openMessage, setOpenMessage] = useState<string | null>(null);
  const [openError, setOpenError] = useState(false);
  const [picking, setPicking] = useState<SourceField | null>(null);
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

  return (
    <div className="settings-page">
      <header className="settings-header">
        <h2>设置</h2>
        <p>查看应用配置与运行设置。</p>
      </header>

      {SOURCE_SELECTIONS.map((selection) => {
        const value = settings?.[selection.field];
        const busy = picking === selection.field;
        const result = pickResult?.field === selection.field ? pickResult : null;

        return (
          <section
            key={selection.field}
            className="settings-card"
            aria-label={`${selection.heading} 设置`}
          >
            <header className="settings-card-header">
              <div>
                <h3>{selection.heading}</h3>
                <p>{selection.description}</p>
              </div>
            </header>

            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-label">{selection.label}</span>
                {value ? (
                  <code className="settings-path" title={value}>
                    {value}
                  </code>
                ) : (
                  <span className="settings-muted">未设置</span>
                )}
              </div>
              <button
                className="primary-button"
                onClick={() => void pickSourceDir(selection)}
                disabled={picking !== null}
              >
                {busy ? "选择中…" : value ? "更换目录" : "选择目录"}
              </button>
            </div>

            {result ? (
              <p className={result.error ? "save-status is-error" : "save-status"}>
                {result.text}
              </p>
            ) : null}
          </section>
        );
      })}

      <section className="settings-card" aria-label="配置存储">
        <header className="settings-card-header">
          <div>
            <h3>配置存储</h3>
            <p>桌面宿主把配置持久化到用户主目录下的 JSON 文件。</p>
          </div>
        </header>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-label">配置目录</span>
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
          <button
            className="primary-button"
            onClick={() => void openDirectory()}
            disabled={!info?.directory || opening}
          >
            {opening ? "打开中…" : "打开目录"}
          </button>
        </div>

        {loadError ? <p className="check-error">读取失败：{loadError}</p> : null}
        {openMessage ? (
          <p className={openError ? "save-status is-error" : "save-status"}>{openMessage}</p>
        ) : null}
      </section>
    </div>
  );
}
