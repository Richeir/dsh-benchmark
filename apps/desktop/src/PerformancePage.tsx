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

  return (
    <div className="settings-page">
      <header className="settings-header">
        <h2>性能测试</h2>
        <p>历史运行聚合：每个任务的通过率、平均耗时与 token 用量。</p>
      </header>

      <section className="check-card" aria-label="任务性能">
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

        {performance && performance.tasks.length > 0 ? (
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
              {performance.tasks.map((task) => (
                <tr key={task.taskId}>
                  <td>{task.taskId}</td>
                  <td>{task.runs}</td>
                  <td>{task.passed}</td>
                  <td>{Math.round(task.passRate * 100)}%</td>
                  <td>{formatMs(task.avgElapsedMs)}</td>
                  <td>{formatTokens(task.avgTotalTokens)}</td>
                </tr>
              ))}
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