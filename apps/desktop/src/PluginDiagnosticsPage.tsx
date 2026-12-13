import { useEffect, useState } from "react";
import type { Platform } from "@app/platform";
import type { BenchmarkProfileInspect, PluginDiagnostics, PluginStatus } from "@app/shared";

interface PluginDiagnosticsPageProps {
  platform: Platform;
}

function pluginState(plugin: PluginStatus): {
  label: string;
  state: "ok" | "missing" | "unknown";
} {
  if (!plugin.configured) return { label: "未配置源码目录", state: "missing" };
  if (!plugin.directoryExists) return { label: "目录不存在", state: "missing" };
  if (!plugin.hasPackageJson) return { label: "缺少 package.json", state: "unknown" };
  return { label: "源码就绪", state: "ok" };
}

export function PluginDiagnosticsPage({ platform }: PluginDiagnosticsPageProps) {
  const [diagnostics, setDiagnostics] = useState<PluginDiagnostics | null>(null);
  const [profile, setProfile] = useState<BenchmarkProfileInspect | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [result, inspected] = await Promise.all([
        platform.rpc<PluginDiagnostics>("plugin_diagnostics"),
        platform.rpc<BenchmarkProfileInspect>("benchmark_profile_inspect", {
          sourceHome: null,
        }),
      ]);
      setDiagnostics(result);
      setProfile(inspected);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="settings-page">
      <header className="settings-header">
        <h2>插件诊断</h2>
        <p>检查 dsh-ops / dsh-live-compact 源码目录与当前 DSH profile。</p>
      </header>

      <section className="check-card" aria-label="插件源码目录">
        <header className="check-card-header">
          <div>
            <h3>插件源码目录</h3>
            <p className="check-card-subtitle">
              在设置页指定本地源码目录后，这里检查其可用性；目录内容不会被修改
            </p>
          </div>
          <button className="ghost-button" onClick={() => void load()} disabled={loading}>
            {loading ? "检测中…" : "重新检测"}
          </button>
        </header>

        {error ? <p className="check-error">检测失败：{error}</p> : null}

        {diagnostics ? (
          <>
            <ul className="check-list">
              {diagnostics.plugins.map((plugin) => {
                const state = pluginState(plugin);
                return (
                  <li key={plugin.id} className="check-row" title={plugin.sourceDir ?? undefined}>
                    <span className={`check-dot is-${state.state}`} />
                    <span className="check-name">{plugin.name}</span>
                    <span className="check-result">{state.label}</span>
                  </li>
                );
              })}
            </ul>
            {diagnostics.plugins
              .filter((plugin) => plugin.sourceDir !== null)
              .map((plugin) => (
                <p key={plugin.id} className="check-meta">
                  {plugin.name} 源码：<code>{plugin.sourceDir}</code>
                </p>
              ))}
          </>
        ) : loading ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>

      <section className="check-card" aria-label="DSH profile">
        <header className="check-card-header">
          <div>
            <h3>DSH profile</h3>
            <p className="check-card-subtitle">凭据来源 home 的桌面 profile 配置</p>
          </div>
        </header>

        {profile ? (
          <>
            <p className="check-meta">
              home：{profile.sourceHome} · {profile.exists ? "存在" : "不存在"} ·{" "}
              {profile.hasCredentials ? "凭据就绪" : "缺少 .credentials.yaml"}
            </p>
            <p className="check-meta">
              provider：{profile.provider ?? "—"} · model：{profile.model ?? "—"} · 预设：
              {profile.preset ?? "—"}
            </p>
            <p className="check-meta">
              cordis.patch.yml：{profile.profilePatchSha256 ?? "—"} · cordis.yml：
              {profile.profileCordisSha256 ?? "—"}
            </p>
          </>
        ) : loading ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>
    </div>
  );
}