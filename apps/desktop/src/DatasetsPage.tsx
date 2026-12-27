import { useCallback, useEffect, useMemo, useState } from "react";
import type { Platform } from "@app/platform";
import type {
  BenchmarkDatasetCatalogItem,
  BenchmarkDatasetCatalogRes,
  TestPreset,
} from "@app/shared";

export interface DatasetBatchStartPayload {
  suite: "swebench";
  datasetPath: string;
  swebenchDataset: string;
  swebenchPython: string | null;
  noGrade: boolean;
  tasks: string[];
  presets: string[];
  timeoutMs: number | null;
  retries: number;
  minimize: boolean;
}

interface DatasetsPageProps {
  platform: Platform;
  active?: boolean;
  batchBusy?: boolean;
  onStartBatch: (payload: DatasetBatchStartPayload) => Promise<void>;
}

const AGENT_LABELS: Record<string, string> = {
  standard: "标准模式",
  ptc: "PTC 模式",
  "ops-ptc": "OPS (PTC)",
};

const PERMISSION_LABELS: Record<string, string> = {
  workspace: "工作区修改",
  full: "完全权限",
};

const TERMINAL_LABELS: Record<string, string> = {
  powershell5: "PowerShell 5",
  powershell7: "PowerShell 7",
  niubash: "niubash",
};

function presetSummary(preset: TestPreset): string {
  return [
    AGENT_LABELS[preset.agentMode] ?? preset.agentMode,
    PERMISSION_LABELS[preset.permission] ?? preset.permission,
    TERMINAL_LABELS[preset.terminalVersion] ?? preset.terminalVersion,
  ].join(" · ");
}

export function DatasetsPage({
  platform,
  active = true,
  batchBusy = false,
  onStartBatch,
}: DatasetsPageProps) {
  const enabled = platform.capabilities.benchmark;

  const [dataPath, setDataPath] = useState("");
  const [resolvedPath, setResolvedPath] = useState<string | null>(null);
  const [swebenchDataset, setSwebenchDataset] = useState("SWE-bench/SWE-bench_Lite");
  const [swebenchPython, setSwebenchPython] = useState("");
  const [noGrade, setNoGrade] = useState(false);

  const [items, setItems] = useState<BenchmarkDatasetCatalogItem[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedTasks, setSelectedTasks] = useState<string[]>([]);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const [presets, setPresets] = useState<TestPreset[]>([]);
  const [selectedPresets, setSelectedPresets] = useState<string[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(false);

  const [timeoutSeconds, setTimeoutSeconds] = useState("");
  const [retries, setRetries] = useState(0);
  const [minimize, setMinimize] = useState(true);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadCatalog = useCallback(
    async (overridePath?: string) => {
      if (!enabled) return;
      setLoadingCatalog(true);
      setCatalogError(null);
      try {
        const target = (overridePath ?? dataPath).trim();
        const res = await platform.rpc<BenchmarkDatasetCatalogRes>("benchmark_dataset_catalog", {
          suite: "swebench",
          dataPath: target === "" ? null : target,
        });
        setItems(res.items);
        setResolvedPath(res.dataPath);
        if (res.dataPath && target === "") {
          setDataPath(res.dataPath);
        }
        const validIds = new Set(res.items.map((item) => item.id));
        setSelectedTasks((prev) => {
          const kept = prev.filter((id) => validIds.has(id));
          if (kept.length > 0) return kept;
          return res.items.map((item) => item.id);
        });
      } catch (error) {
        setCatalogError(error instanceof Error ? error.message : String(error));
      } finally {
        setLoadingCatalog(false);
      }
    },
    [enabled, dataPath, platform],
  );

  const loadPresets = useCallback(async () => {
    if (!enabled) return;
    setLoadingPresets(true);
    try {
      const list = await platform.rpc<TestPreset[]>("test_preset_list");
      setPresets(list);
      const validNames = new Set(list.map((p) => p.name));
      setSelectedPresets((prev) => prev.filter((name) => validNames.has(name)));
    } catch {
      // Ignore preset refresh failure here; user will see empty preset list.
    } finally {
      setLoadingPresets(false);
    }
  }, [enabled, platform]);

  useEffect(() => {
    if (!enabled || !active) return;
    void loadPresets();
  }, [enabled, active, loadPresets]);

  useEffect(() => {
    if (!enabled) return;
    void loadCatalog("");
    // Load the default dataset catalog once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return items;
    return items.filter(
      (item) =>
        item.id.toLowerCase().includes(query) ||
        (item.repo ?? "").toLowerCase().includes(query) ||
        item.problemStatement.toLowerCase().includes(query),
    );
  }, [items, search]);

  function toggleTask(id: string) {
    setSelectedTasks((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function selectAllFilteredTasks() {
    const next = new Set(selectedTasks);
    for (const item of filteredItems) next.add(item.id);
    setSelectedTasks(Array.from(next));
  }

  function clearTasks() {
    setSelectedTasks([]);
  }

  function togglePreset(name: string) {
    setSelectedPresets((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }

  function selectAllPresets() {
    setSelectedPresets(presets.map((p) => p.name));
  }

  function clearPresets() {
    setSelectedPresets([]);
  }

  async function handleStart() {
    if (starting || batchBusy) return;
    setActionError(null);
    const effectivePath = (dataPath.trim() || resolvedPath || "").trim();
    if (!effectivePath) {
      setActionError("请先填写并加载 SWE-bench 题库 JSON/JSONL 文件路径。");
      return;
    }
    if (selectedTasks.length === 0) {
      setActionError("请至少选择一道 SWE-bench 题目。");
      return;
    }
    if (selectedPresets.length === 0) {
      setActionError("请至少选择一个测试预设。");
      return;
    }
    let timeoutMs: number | null = null;
    const rawTimeout = timeoutSeconds.trim();
    if (rawTimeout !== "") {
      const parsed = Number(rawTimeout);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setActionError("超时时间必须是大于 0 的秒数。");
        return;
      }
      timeoutMs = Math.round(parsed * 1000);
    }

    setStarting(true);
    try {
      await onStartBatch({
        suite: "swebench",
        datasetPath: effectivePath,
        swebenchDataset: swebenchDataset.trim() || "SWE-bench/SWE-bench_Lite",
        swebenchPython: swebenchPython.trim() === "" ? null : swebenchPython.trim(),
        noGrade,
        tasks: selectedTasks,
        presets: selectedPresets,
        timeoutMs,
        retries,
        minimize,
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setStarting(false);
    }
  }

  if (!enabled) {
    return (
      <div className="settings-page">
        <header className="settings-header">
          <h2>数据集评测</h2>
          <p>在桌面端按多个预设顺序运行 SWE-bench 与 Terminal-Bench，并在运行记录与测试报告中查看对比。</p>
        </header>
        <section className="check-card">
          <p className="check-meta">
            浏览器预览不支持读取本地题库或启动评测；请使用 Tauri 桌面宿主（<code>npm run tauri:dev</code>）。
          </p>
        </section>
      </div>
    );
  }

  return (
    <section className="bench-workbench datasets-page">
      <header className="bench-header">
        <div className="settings-header">
          <h2>SWE-bench</h2>
          <p>内置 SWE-bench_Lite 前 4 题示例，支持多选题目与多选预设按顺序自动运行，结果统一进入「运行记录」与「测试报告」。</p>
        </div>
      </header>

      <div className="dataset-layout">
          <section className="check-card bench-card">
            <header className="check-card-header">
              <div>
                <h3>题库与判卷配置</h3>
                <p className="check-card-subtitle">
                  使用本地导出的 JSON / JSONL 题库；做题阶段走本机 DSH Desktop，判卷阶段使用 Podman / Docker 运行官方 swebench harness。
                </p>
              </div>
              <button
                type="button"
                className="ghost-button"
                onClick={() => void loadCatalog()}
                disabled={loadingCatalog}
              >
                {loadingCatalog ? "加载中…" : "加载题库"}
              </button>
            </header>

            <div className="dataset-config-grid">
              <label className="bench-field dataset-field-wide">
                <span className="bench-label">题库文件路径（.jsonl / .json）</span>
                <input
                  type="text"
                  placeholder="例如 D:/dev/github/dsh-benchmark/target/experiments/data/swebench-lite-first4.jsonl"
                  value={dataPath}
                  onChange={(event) => setDataPath(event.target.value)}
                />
              </label>

              <label className="bench-field">
                <span className="bench-label">官方判卷 Dataset 名称</span>
                <input
                  type="text"
                  placeholder="SWE-bench/SWE-bench_Lite"
                  value={swebenchDataset}
                  onChange={(event) => setSwebenchDataset(event.target.value)}
                />
              </label>

              <label className="bench-field">
                <span className="bench-label">Python 可执行文件（留空自动探测 target/swebench-venv）</span>
                <input
                  type="text"
                  placeholder="留空自动探测"
                  value={swebenchPython}
                  onChange={(event) => setSwebenchPython(event.target.value)}
                />
              </label>
            </div>

            <div className="dataset-options-row">
              <label className="dataset-checkbox-inline">
                <input
                  type="checkbox"
                  checked={noGrade}
                  onChange={(event) => setNoGrade(event.target.checked)}
                />
                <span>跳过官方判卷（仅提取 patch.diff 并统计 Token/耗时）</span>
              </label>
              <label className="dataset-checkbox-inline">
                <input
                  type="checkbox"
                  checked={minimize}
                  onChange={(event) => setMinimize(event.target.checked)}
                />
                <span>运行时最小化 DSH 窗口</span>
              </label>
              <label className="dataset-mini-field">
                <span>单题超时（秒）</span>
                <input
                  type="number"
                  min="1"
                  placeholder="1800"
                  value={timeoutSeconds}
                  onChange={(event) => setTimeoutSeconds(event.target.value)}
                />
              </label>
              <label className="dataset-mini-field">
                <span>失败重试</span>
                <select value={retries} onChange={(event) => setRetries(Number(event.target.value))}>
                  <option value={0}>0</option>
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                  <option value={3}>3</option>
                </select>
              </label>
            </div>

            {catalogError ? <p className="check-error">{catalogError}</p> : null}
          </section>

          <div className="dataset-dual-grid">
            <section className="check-card bench-card">
              <header className="check-card-header">
                <div>
                  <h3>选择题目（已选 {selectedTasks.length} / {items.length}）</h3>
                  <p className="check-card-subtitle">支持搜索筛选与多选，按勾选顺序执行。</p>
                </div>
                <div className="bench-inline-actions">
                  <button type="button" className="ghost-button" onClick={selectAllFilteredTasks} disabled={filteredItems.length === 0}>
                    全选
                  </button>
                  <button type="button" className="ghost-button" onClick={clearTasks} disabled={selectedTasks.length === 0}>
                    清空
                  </button>
                </div>
              </header>

              <input
                type="search"
                className="dataset-search"
                placeholder="搜索 instance_id、仓库或问题描述…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />

              <div className="dataset-select-list">
                {items.length === 0 ? (
                  <p className="bench-empty">
                    暂无题库数据。请先导出 SWE-bench JSONL 文件并点击「加载题库」（参考 <code>docs/EXPERIMENTS.md</code>）。
                  </p>
                ) : filteredItems.length === 0 ? (
                  <p className="bench-empty">没有匹配当前搜索词的题目。</p>
                ) : (
                  filteredItems.map((item) => {
                    const checked = selectedTasks.includes(item.id);
                    const expanded = expandedTaskId === item.id;
                    return (
                      <div key={item.id} className={checked ? "dataset-item is-selected" : "dataset-item"}>
                        <label className="dataset-item-row">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTask(item.id)}
                          />
                          <div className="dataset-item-body">
                            <div className="dataset-item-head">
                              <strong className="mono">{item.id}</strong>
                              {item.repo ? <span className="dataset-meta-pill">{item.repo}</span> : null}
                              {item.baseCommit ? (
                                <span className="dataset-meta-pill mono">{item.baseCommit.slice(0, 10)}</span>
                              ) : null}
                            </div>
                          </div>
                        </label>
                        {item.problemStatement ? (
                          <button
                            type="button"
                            className="dataset-expand-btn"
                            onClick={() => setExpandedTaskId(expanded ? null : item.id)}
                          >
                            {expanded ? "收起题干" : "预览题干"}
                          </button>
                        ) : null}
                        {expanded ? (
                          <pre className="dataset-problem-preview">{item.problemStatement}</pre>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            <section className="check-card bench-card">
              <header className="check-card-header">
                <div>
                  <h3>选择预设（已选 {selectedPresets.length} / {presets.length}）</h3>
                  <p className="check-card-subtitle">多个预设将按列表顺序依次自动运行。</p>
                </div>
                <div className="bench-inline-actions">
                  <button type="button" className="ghost-button" onClick={selectAllPresets} disabled={presets.length === 0}>
                    全选
                  </button>
                  <button type="button" className="ghost-button" onClick={clearPresets} disabled={selectedPresets.length === 0}>
                    清空
                  </button>
                </div>
              </header>

              <div className="dataset-select-list">
                {loadingPresets && presets.length === 0 ? (
                  <p className="bench-empty">加载预设中…</p>
                ) : presets.length === 0 ? (
                  <p className="bench-empty">暂无预设，请先在「测试预设」页面创建。</p>
                ) : (
                  presets.map((preset) => {
                    const checked = selectedPresets.includes(preset.name);
                    return (
                      <label key={preset.id} className={checked ? "dataset-item dataset-preset-item is-selected" : "dataset-item dataset-preset-item"}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePreset(preset.name)}
                        />
                        <div className="dataset-item-body">
                          <div className="dataset-item-head">
                            <strong>{preset.name}</strong>
                            {preset.isDefault ? <span className="baseline-tag">基准测试</span> : null}
                            {preset.plugins.map((plugin) => (
                              <span key={plugin} className="plugin-tag">
                                {plugin}
                              </span>
                            ))}
                          </div>
                          <span className="check-meta">{presetSummary(preset)}</span>
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </section>
          </div>

          <section className="check-card bench-card dataset-footer-bar">
            <div className="dataset-footer-summary">
              <strong>
                计划：{selectedPresets.length} 个预设 × {selectedTasks.length} 道题
              </strong>
              <span className="check-meta">
                {noGrade ? "仅生成 patch.diff（跳过判卷）" : "完成后将自动调用 swebench harness 判卷"}
              </span>
              {actionError ? <span className="check-error">{actionError}</span> : null}
            </div>
            <button
              type="button"
              className="primary-button"
              onClick={() => void handleStart()}
              disabled={starting || batchBusy || selectedTasks.length === 0 || selectedPresets.length === 0}
            >
              {batchBusy
                ? "队列运行中…"
                : starting
                  ? "正在启动…"
                  : `开始按顺序运行（${selectedPresets.length} 个预设 × ${selectedTasks.length} 道题）`}
            </button>
          </section>
      </div>
    </section>
  );
}
