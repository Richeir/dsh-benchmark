import { useEffect, useState } from "react";
import { RpcError, type Platform } from "@app/platform";
import type { BenchmarkPerformance } from "@app/shared";

interface PerformancePageProps {
  platform: Platform;
}

function formatMs(value: number): string {
  if (value <= 0) return "—";
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function formatTokens(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(Math.round(value));
}

function passRateTone(rate: number): "is-high" | "is-mid" | "is-low" {
  if (rate >= 0.8) return "is-high";
  if (rate >= 0.5) return "is-mid";
  return "is-low";
}

export function PerformancePage({ platform }: PerformancePageProps) {
  const [performance, setPerformance] = useState<BenchmarkPerformance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    setUnsupported(false);
    try {
      setPerformance(await platform.rpc<BenchmarkPerformance>("benchmark_performance"));
    } catch (cause) {
      if (cause instanceof RpcError && cause.code === "unsupported") {
        setUnsupported(true);
      } else {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (unsupported) {
    return (
      <div className="settings-page">
        <header className="settings-header">
          <h2>性能测试</h2>
          <p>历史运行聚合：每个任务的通过率、平均耗时与 token 用量。</p>
        </header>
        <section className="check-card">
          <p className="check-meta">
            浏览器预览不读取运行历史；请使用 Tauri 桌面宿主（<code>npm run tauri:dev</code>）。
          </p>
        </section>
      </div>
    );
  }

  const tasks = performance?.tasks ?? [];
  const totalTaskRuns = tasks.reduce((sum, task) => sum + task.runs, 0);
  const totalTaskPassed = tasks.reduce((sum, task) => sum + task.passed, 0);
  const overallPassRate = totalTaskRuns > 0 ? Math.round((totalTaskPassed / totalTaskRuns) * 100) : 0;
  const avgElapsedAll =
    tasks.length > 0
      ? tasks.reduce((sum, task) => sum + task.avgElapsedMs, 0) / tasks.length
      : 0;
  const avgTokensAll =
    tasks.length > 0
      ? tasks.reduce((sum, task) => sum + task.avgTotalTokens, 0) / tasks.length
      : 0;
  const maxElapsed = Math.max(1, ...tasks.map((task) => task.avgElapsedMs));
  const maxTokens = Math.max(1, ...tasks.map((task) => task.avgTotalTokens));

  return (
    <div className="settings-page perf-page">
      <header className="settings-header">
        <h2>性能测试</h2>
        <p>历史运行聚合：每个任务的通过率、平均耗时与 token 用量。</p>
      </header>

      {performance && tasks.length > 0 ? (
        <>
          <div className="kpi-grid" aria-label="性能汇总指标">
            <article className="kpi-card">
              <span className="kpi-label">已完成运行</span>
              <div className="kpi-value">{performance.finishedRuns}</div>
              <p className="kpi-sub">覆盖 {tasks.length} 个评测任务</p>
            </article>
            <article className="kpi-card">
              <span className="kpi-label">综合通过率</span>
              <div className="kpi-value">{overallPassRate}%</div>
              <p className="kpi-sub">
                {totalTaskPassed} / {totalTaskRuns} 次任务通过
              </p>
            </article>
            <article className="kpi-card">
              <span className="kpi-label">平均任务耗时</span>
              <div className="kpi-value is-compact">{formatMs(avgElapsedAll)}</div>
              <p className="kpi-sub">各任务均值</p>
            </article>
            <article className="kpi-card">
              <span className="kpi-label">平均单任务 Tokens</span>
              <div className="kpi-value is-compact">{formatTokens(avgTokensAll)}</div>
              <p className="kpi-sub">各任务均值</p>
            </article>
          </div>

          <div className="perf-charts-grid">
            <section className="check-card perf-chart-card" aria-label="任务通过率分布">
              <header className="check-card-header">
                <div>
                  <h3>任务通过率分布</h3>
                  <p className="check-card-subtitle">按任务维度对比稳定性与 pass 占比</p>
                </div>
              </header>
              <div className="perf-bar-list">
                {tasks.map((task) => {
                  const pct = Math.round(task.passRate * 100);
                  const tone = passRateTone(task.passRate);
                  return (
                    <div key={task.taskId} className="perf-bar-row">
                      <div className="perf-bar-meta">
                        <span className="perf-bar-name">{task.taskId}</span>
                        <span className={`perf-rate-pill ${tone}`}>{pct}%</span>
                      </div>
                      <div className="perf-bar-track">
                        <span
                          className={`perf-bar-fill ${tone}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="check-card perf-chart-card" aria-label="耗时与 Token 开销对比">
              <header className="check-card-header">
                <div>
                  <h3>耗时与 Token 开销对比</h3>
                  <p className="check-card-subtitle">相对最大值归一化展示任务成本</p>
                </div>
                <div className="perf-legend">
                  <span>
                    <i className="perf-legend-dot is-latency" />
                    耗时
                  </span>
                  <span>
                    <i className="perf-legend-dot is-tokens" />
                    Tokens
                  </span>
                </div>
              </header>
              <div className="perf-bar-list">
                {tasks.map((task) => {
                  const elapsedPct = Math.round((task.avgElapsedMs / maxElapsed) * 100);
                  const tokensPct = Math.round((task.avgTotalTokens / maxTokens) * 100);
                  return (
                    <div key={task.taskId} className="perf-bar-row">
                      <div className="perf-bar-meta">
                        <span className="perf-bar-name">{task.taskId}</span>
                        <span className="perf-bar-values">
                          {formatMs(task.avgElapsedMs)} · {formatTokens(task.avgTotalTokens)}
                        </span>
                      </div>
                      <div className="perf-dual-bars">
                        <div className="perf-bar-track is-slim">
                          <span
                            className="perf-bar-fill is-latency"
                            style={{ width: `${elapsedPct}%` }}
                          />
                        </div>
                        <div className="perf-bar-track is-slim">
                          <span
                            className="perf-bar-fill is-tokens"
                            style={{ width: `${tokensPct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </>
      ) : null}

      <section className="check-card perf-table-card" aria-label="任务性能">
        <header className="check-card-header">
          <div>
            <h3>任务性能</h3>
            <p className="check-card-subtitle">
              {performance
                ? `${performance.finishedRuns} 次已完成运行`
                : "聚合所有非运行中的历史记录"}
            </p>
          </div>
          <button className="ghost-button" onClick={() => void load()} disabled={loading}>
            {loading ? "刷新中…" : "刷新"}
          </button>
        </header>

        {error ? <p className="check-error">加载失败：{error}</p> : null}

        {performance && tasks.length > 0 ? (
          <table className="bench-performance-table">
            <thead>
              <tr>
                <th>任务</th>
                <th>运行</th>
                <th>通过</th>
                <th>通过率</th>
                <th>平均耗时</th>
                <th>平均 tokens</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => {
                const pct = Math.round(task.passRate * 100);
                const tone = passRateTone(task.passRate);
                return (
                  <tr key={task.taskId}>
                    <td className="perf-cell-mono">{task.taskId}</td>
                    <td className="perf-cell-num">{task.runs}</td>
                    <td className="perf-cell-num">{task.passed}</td>
                    <td>
                      <div className="perf-table-rate">
                        <div className="perf-mini-track" aria-hidden="true">
                          <span
                            className={`perf-bar-fill ${tone}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className={`perf-rate-pill ${tone}`}>{pct}%</span>
                      </div>
                    </td>
                    <td className="perf-cell-num">{formatMs(task.avgElapsedMs)}</td>
                    <td className="perf-cell-num">{formatTokens(task.avgTotalTokens)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : performance ? (
          <p className="check-meta">
            还没有已完成的任务结果；发起一次基准运行后，这里会显示每个任务的聚合指标。
          </p>
        ) : loading ? (
          <p className="check-meta">正在读取…</p>
        ) : null}
      </section>
    </div>
  );
}