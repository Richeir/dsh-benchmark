import { useEffect, useRef, useState } from "react";
import type { Platform } from "@app/platform";
import type { TestPreset, TestPresetInput } from "@app/shared";

interface TestPresetsProps {
  platform: Platform;
}

const AGENT_OPTIONS = [
  { value: "standard", title: "标准模式", description: "按通用流程执行测试任务" },
  { value: "ptc", title: "PTC 模式", description: "使用 PTC 流程执行测试任务" },
  { value: "ops-ptc", title: "OPS (PTC)", description: "使用 OPS 插件提供的 PTC 预设执行测试任务" },
] as const;

const PERMISSION_OPTIONS = [
  { value: "workspace", title: "工作区修改", description: "仅允许修改工作区内的文件" },
  { value: "full", title: "完全权限", description: "允许访问系统全部资源" },
] as const;

const TERMINAL_OPTIONS = [
  { value: "powershell5", title: "PowerShell 5", description: "Windows PowerShell 5.1" },
  { value: "powershell7", title: "PowerShell 7", description: "跨平台 PowerShell 7（pwsh）" },
] as const;

const NIUBASH_OPTION = {
  value: "niubash",
  title: "niubash",
  description: "dsh-ops 插件要求，自动选中",
} as const;

/// Enabling dsh-ops forces the niubash terminal; the default preset is exempt.
function locksTerminalToNiuBash(preset: TestPreset): boolean {
  return preset.plugins.includes("dsh-ops") && !preset.isDefault;
}

const RUN_MODE_OPTIONS = [
  { value: "headless", title: "Headless", description: "无界面运行，适合机器判分与批处理" },
  { value: "web", title: "Web", description: "以 Web 形态运行，浏览器里操作" },
  { value: "desktop", title: "Desktop", description: "以桌面应用形态运行" },
] as const;

const PLUGIN_OPTIONS = [
  { value: "dsh-ops", title: "dsh-ops", description: "启用 dsh-ops 插件" },
  { value: "dsh-live-compact", title: "dsh-live-compact", description: "启用 dsh-live-compact 插件" },
] as const;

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

function PencilIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

function newPreset(count: number): TestPreset {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name: `预设 ${count + 1}`,
    agentMode: "standard",
    permission: "workspace",
    terminalVersion: "powershell7",
    isDefault: false,
    plugins: [],
    runMode: "desktop",
    createdAt: now,
    updatedAt: now,
  };
}

export function TestPresets({ platform }: TestPresetsProps) {
  const [presets, setPresets] = useState<TestPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const nameInputRef = useRef<HTMLInputElement>(null);
  const cancelNameRef = useRef(false);

  useEffect(() => {
    let active = true;

    setLoading(true);
    setLoadError(null);
    platform
      .rpc<TestPreset[]>("test_preset_list")
      .then((loaded) => {
        if (!active) return;
        setPresets(loaded);
        setActivePresetId((current) =>
          current && loaded.some((preset) => preset.id === current)
            ? current
            : (loaded[0]?.id ?? null),
        );
      })
      .catch((cause) => {
        if (active) setLoadError(String(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [platform]);

  const activePreset = presets.find((preset) => preset.id === activePresetId) ?? presets[0] ?? null;

  function selectPreset(id: string) {
    setActivePresetId(id);
    setEditingName(false);
    setConfirmingDelete(false);
    setSaveMessage(null);
    setSaveError(false);
  }

  function addPreset() {
    const preset = newPreset(presets.length);
    setPresets((current) => [...current, preset]);
    setActivePresetId(preset.id);
    setEditingName(false);
    setConfirmingDelete(false);
    setSaveMessage(null);
    setSaveError(false);
  }

  function updateActivePreset(
    patch: Partial<
      Pick<
        TestPreset,
        "agentMode" | "permission" | "terminalVersion" | "name" | "plugins" | "runMode"
      >
    >,
  ) {
    if (!activePreset || activePreset.isDefault) return;

    setPresets((current) =>
      current.map((preset) =>
        preset.id === activePreset.id ? { ...preset, ...patch } : preset,
      ),
    );
    setSaveMessage(null);
    setSaveError(false);
  }

  function togglePlugin(value: string) {
    if (!activePreset || activePreset.isDefault) return;

    const plugins = activePreset.plugins.includes(value)
      ? activePreset.plugins.filter((plugin) => plugin !== value)
      : [...activePreset.plugins, value];
    const locked = plugins.includes("dsh-ops") && !activePreset.isDefault;

    const patch: Partial<TestPreset> = { plugins };
    if (locked && activePreset.terminalVersion !== "niubash") {
      patch.terminalVersion = "niubash";
    } else if (!locked && activePreset.terminalVersion === "niubash") {
      patch.terminalVersion = "powershell5";
    }

    updateActivePreset(patch);
  }

  function startNameEdit() {
    if (!activePreset || activePreset.isDefault) return;
    cancelNameRef.current = false;
    setNameDraft(activePreset.name);
    setEditingName(true);
    setSaveMessage(null);
    setSaveError(false);
    requestAnimationFrame(() => nameInputRef.current?.focus());
  }

  async function commitName() {
    if (cancelNameRef.current) {
      cancelNameRef.current = false;
      return;
    }
    setEditingName(false);
    if (!activePreset) return;

    const name = nameDraft.trim();
    if (!name || name === activePreset.name) return;

    const next: TestPreset = { ...activePreset, name };
    setPresets((current) =>
      current.map((preset) => (preset.id === next.id ? next : preset)),
    );
    await persistPreset(next);
  }

  async function persistPreset(preset: TestPreset) {
    if (saving) return;

    setSaving(true);
    setSaveMessage(null);
    setSaveError(false);

    try {
      const input: TestPresetInput = {
        id: preset.id,
        name: preset.name,
        agentMode: preset.agentMode,
        permission: preset.permission,
        terminalVersion: locksTerminalToNiuBash(preset) ? "niubash" : preset.terminalVersion,
        plugins: preset.plugins,
        runMode: preset.runMode,
      };
      const saved = await platform.rpc<TestPreset>("test_preset_upsert", { preset: input });

      setPresets((current) =>
        current.map((candidate) => (candidate.id === saved.id ? saved : candidate)),
      );
      setActivePresetId(saved.id);
      setSaveMessage("已保存");
    } catch (cause) {
      setSaveError(true);
      setSaveMessage(`保存失败：${String(cause)}`);
    } finally {
      setSaving(false);
    }
  }

  async function saveActivePreset() {
    if (activePreset) await persistPreset(activePreset);
  }

  function requestDelete() {
    if (!activePreset || activePreset.isDefault || deleting) return;
    setConfirmingDelete(true);
  }

  function cancelDelete() {
    if (deleting) return;
    setConfirmingDelete(false);
  }

  async function deleteActivePreset() {
    if (!activePreset || activePreset.isDefault || deleting) return;

    const target = activePreset;
    setDeleting(true);
    setSaveMessage(null);
    setSaveError(false);

    try {
      await platform.rpc<null>("test_preset_delete", { id: target.id });

      const remaining = presets.filter((preset) => preset.id !== target.id);
      setPresets(remaining);
      setActivePresetId(remaining[0]?.id ?? null);
      setEditingName(false);
      setConfirmingDelete(false);
      setSaveMessage("已删除");
    } catch (cause) {
      setSaveError(true);
      setSaveMessage(`删除失败：${String(cause)}`);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="presets-page">
      <section className="preset-list-panel" aria-label="预设列表">
        <header className="preset-list-header">
          <h2>预设列表</h2>
          <button className="primary-button" onClick={addPreset} disabled={loading}>
            新增
          </button>
        </header>

        {loading ? (
          <p className="preset-placeholder">正在加载…</p>
        ) : presets.length === 0 ? (
          <p className="preset-placeholder">暂无预设</p>
        ) : (
          <ul className="preset-list">
            {presets.map((preset) => (
              <li key={preset.id}>
                <button
                  className={
                    preset.id === activePreset?.id ? "preset-button is-active" : "preset-button"
                  }
                  onClick={() => selectPreset(preset.id)}
                >
                  <span className="preset-item-head">
                    <span className="preset-name">{preset.name}</span>
                    {preset.isDefault || preset.plugins.length > 0 ? (
                      <span className="preset-item-badges">
                        {preset.isDefault ? (
                          <span className="preset-baseline-badge">基准</span>
                        ) : null}
                        {preset.plugins.map((plugin) => (
                          <span key={plugin} className="plugin-tag">
                            {plugin}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                  <span className="preset-summary">
                    {AGENT_LABELS[preset.agentMode] ?? preset.agentMode} ·{" "}
                    {PERMISSION_LABELS[preset.permission] ?? preset.permission} ·{" "}
                    {TERMINAL_LABELS[preset.terminalVersion] ?? preset.terminalVersion}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="preset-editor" aria-label="预设编辑">
        {loadError ? <p className="check-error">加载失败：{loadError}</p> : null}

        {activePreset ? (
          <>
            <header className="preset-editor-header">
              <div>
                <div className="preset-title">
                  {editingName ? (
                    <input
                      ref={nameInputRef}
                      className="preset-name-input"
                      value={nameDraft}
                      aria-label="预设名称"
                      onChange={(event) => setNameDraft(event.target.value)}
                      onBlur={() => void commitName()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void commitName();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          cancelNameRef.current = true;
                          setNameDraft(activePreset.name);
                          setEditingName(false);
                        }
                      }}
                    />
                  ) : (
                    <>
                      <h2>{activePreset.name}</h2>
                      {activePreset.isDefault ? (
                        <span className="preset-baseline-badge">基准</span>
                      ) : (
                        <button
                          type="button"
                          className="icon-button"
                          onClick={startNameEdit}
                          aria-label="编辑名称"
                          title="编辑名称"
                        >
                          <PencilIcon />
                        </button>
                      )}
                      {activePreset.plugins.map((plugin) => (
                        <span key={plugin} className="plugin-tag">
                          {plugin}
                        </span>
                      ))}
                    </>
                  )}
                </div>
                <p>配置测试 Agent 的运行方式、权限与终端版本。</p>
              </div>
              <div className="preset-editor-actions">
                {saveMessage ? (
                  <span className={saveError ? "save-status is-error" : "save-status"}>
                    {saveMessage}
                  </span>
                ) : null}
                {activePreset.isDefault ? (
                  <span className="preset-readonly-pill">内置基准 · 不可编辑</span>
                ) : (
                  <>
                    <button
                      className="primary-button"
                      onClick={() => void saveActivePreset()}
                      disabled={saving}
                    >
                      {saving ? "保存中…" : "保存"}
                    </button>
                    <button
                      className="danger-button"
                      onClick={requestDelete}
                      disabled={deleting}
                      aria-label={`删除预设 ${activePreset.name}`}
                    >
                      删除
                    </button>
                  </>
                )}
              </div>
            </header>

            <section className="preset-section">
              <h3>DeepSeek Harness 运行模式</h3>
              <div className="option-grid">
                {RUN_MODE_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    className={[
                      "option-card",
                      activePreset.runMode === option.value ? "is-selected" : "",
                      activePreset.isDefault ? "is-readonly" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <input
                      className="option-radio"
                      type="radio"
                      name="run-mode"
                      value={option.value}
                      checked={activePreset.runMode === option.value}
                      disabled={activePreset.isDefault}
                      onChange={() => updateActivePreset({ runMode: option.value })}
                    />
                    <span className="option-title">{option.title}</span>
                    <span className="option-description">{option.description}</span>
                  </label>
                ))}
              </div>
            </section>

            <section className="preset-section">
              <h3>Agent 预设</h3>
              <div className="option-grid">
                {AGENT_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    className={[
                      "option-card",
                      activePreset.agentMode === option.value ? "is-selected" : "",
                      activePreset.isDefault ? "is-readonly" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <input
                      className="option-radio"
                      type="radio"
                      name="agent-mode"
                      value={option.value}
                      checked={activePreset.agentMode === option.value}
                      disabled={activePreset.isDefault}
                      onChange={() => updateActivePreset({ agentMode: option.value })}
                    />
                    <span className="option-title">{option.title}</span>
                    <span className="option-description">{option.description}</span>
                  </label>
                ))}
              </div>
            </section>

            <section className="preset-section">
              <h3>权限</h3>
              <div className="option-grid">
                {PERMISSION_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    className={[
                      "option-card",
                      activePreset.permission === option.value ? "is-selected" : "",
                      activePreset.isDefault ? "is-readonly" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <input
                      className="option-radio"
                      type="radio"
                      name="permission-mode"
                      value={option.value}
                      checked={activePreset.permission === option.value}
                      disabled={activePreset.isDefault}
                      onChange={() => updateActivePreset({ permission: option.value })}
                    />
                    <span className="option-title">{option.title}</span>
                    <span className="option-description">{option.description}</span>
                  </label>
                ))}
              </div>
            </section>

            <section className="preset-section">
              <h3>终端版本</h3>
              <div className="option-grid">
                {(locksTerminalToNiuBash(activePreset)
                  ? [...TERMINAL_OPTIONS, NIUBASH_OPTION]
                  : TERMINAL_OPTIONS
                ).map((option) => {
                  const locked = locksTerminalToNiuBash(activePreset);
                  const forced = locked ? "niubash" : activePreset.terminalVersion;
                  const checked = forced === option.value;
                  const disabled = locked && option.value !== "niubash";

                  return (
                    <label
                      key={option.value}
                      className={[
                        "option-card",
                        checked ? "is-selected" : "",
                        disabled ? "is-locked" : "",
                        activePreset.isDefault ? "is-readonly" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <input
                        className="option-radio"
                        type="radio"
                        name="terminal-version"
                        value={option.value}
                        checked={checked}
                        disabled={activePreset.isDefault || disabled}
                        onChange={() => updateActivePreset({ terminalVersion: option.value })}
                      />
                      <span className="option-title">{option.title}</span>
                      <span className="option-description">{option.description}</span>
                    </label>
                  );
                })}
              </div>
            </section>

            <section className="preset-section">
              <h3>插件</h3>
              <div className="option-grid">
                {PLUGIN_OPTIONS.map((option) => {
                  const enabled = activePreset.plugins.includes(option.value);
                  return (
                    <label
                      key={option.value}
                      className={[
                        "option-card",
                        enabled ? "is-selected" : "",
                        activePreset.isDefault ? "is-readonly" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <input
                        className="option-radio"
                        type="checkbox"
                        name="plugins"
                        value={option.value}
                        checked={enabled}
                        disabled={activePreset.isDefault}
                        onChange={() => togglePlugin(option.value)}
                      />
                      <span className="option-title">{option.title}</span>
                      <span className="option-description">{option.description}</span>
                    </label>
                  );
                })}
              </div>
            </section>
          </>
        ) : loading ? (
          <p className="preset-placeholder">正在加载预设…</p>
        ) : loadError ? null : (
          <p className="preset-placeholder">暂无预设，点击左侧“新增”创建一个。</p>
        )}
      </section>

      {confirmingDelete && activePreset ? (
        <div
          className="confirm-backdrop"
          onClick={cancelDelete}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              cancelDelete();
            }
          }}
        >
          <div
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-preset-title"
            aria-describedby="delete-preset-body"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="delete-preset-title">删除预设</h3>
            <p id="delete-preset-body">
              确定删除预设「{activePreset.name}」吗？删除后无法恢复。
            </p>
            <div className="confirm-actions">
              <button
                className="ghost-button"
                onClick={cancelDelete}
                disabled={deleting}
                autoFocus
              >
                取消
              </button>
              <button
                className="danger-button"
                onClick={() => void deleteActivePreset()}
                disabled={deleting}
              >
                {deleting ? "删除中…" : "确定删除"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
