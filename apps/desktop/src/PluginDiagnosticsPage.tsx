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

function shortenHash(hash: string | null): string {
  if (!hash) return "—";
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 12)}…${hash.slice(-6)}`;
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

      <section className="check-card diag-card" aria-label="插件源码目录">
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
                </li>
              );
            })}
          </ul>
        ) : loading ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>

      <section className="check-card diag-card" aria-label="DSH profile">
        <header className="check-card-header">
          <div>
            <h3>DSH profile</h3>
            <p className="check-card-subtitle">凭据来源 home 的桌面 profile 配置</p>
          </div>
          {profile ? (
            <div className="diag-profile-badges">
              <span className={`diag-state-pill ${profile.exists ? "is-ok" : "is-missing"}`}>
                {profile.exists ? "Home 存在" : "Home 不存在"}
              </span>
              <span className={`diag-state-pill ${profile.hasCredentials ? "is-ok" : "is-missing"}`}>
                {profile.hasCredentials ? "凭据就绪" : "缺少 .credentials.yaml"}
              </span>
            </div>
          ) : null}
        </header>

        {profile ? (
          <div className="profile-grid">
            <div className="profile-kv is-wide">
              <span className="profile-k">Source Home</span>
              <code className="profile-v" title={profile.sourceHome}>
                {profile.sourceHome}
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
        ) : loading ? (
          <p className="check-meta">正在检测…</p>
        ) : null}
      </section>
    </div>
  );
}