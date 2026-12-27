import type { BenchmarkRun, TestPreset } from "@app/shared";

/** Built-in baseline preset names recognized even before presets finish loading. */
export const KNOWN_BASELINE_PRESET_NAMES: ReadonlySet<string> = new Set([
  "DSH 默认",
  "DSH（PTC）",
  "DSH (PTC)",
  "默认预设",
  "默认 PTC",
  "PTC 模式",
]);

/** Collects every preset name treated as a baseline (known defaults + `isDefault` presets). */
export function collectBaselineNames(presets: readonly TestPreset[]): Set<string> {
  const names = new Set<string>(KNOWN_BASELINE_PRESET_NAMES);
  for (const preset of presets) {
    if (preset.isDefault) {
      names.add(preset.name.trim());
    }
  }
  return names;
}

/** Returns whether a benchmark run belongs to a baseline preset. */
export function isBaselineRun(run: BenchmarkRun, baselineNames: ReadonlySet<string>): boolean {
  const name = run.preset?.trim() ?? "";
  if (name === "") return true;
  return baselineNames.has(name);
}

/** Returns enabled plugin tags for a run based on its preset (with fallback for historical runs). */
export function runPluginTags(run: BenchmarkRun, presets: readonly TestPreset[]): string[] {
  const name = run.preset?.trim() ?? "";
  if (name === "") return [];
  const matched = presets.find((preset) => preset.name.trim() === name);
  if (matched) return [...matched.plugins];
  if (/dsh-ops|\bops\b/i.test(name)) return ["dsh-ops"];
  return [];
}

export type RunSuiteId = "builtin" | "swebench" | "terminal-bench";

/** Returns the display badge metadata for a run's benchmark suite. */
export function runSuiteTag(run: BenchmarkRun): {
  id: RunSuiteId;
  label: string;
  className: string;
} {
  if (run.suite === "swebench") {
    return { id: "swebench", label: "SWE-bench", className: "is-swebench" };
  }
  if (run.suite === "terminal-bench") {
    return { id: "terminal-bench", label: "Terminal-Bench", className: "is-terminal-bench" };
  }
  return { id: "builtin", label: "内置任务", className: "is-builtin" };
}

/** Display name for a run's preset. */
export function runPresetDisplayName(run: BenchmarkRun): string {
  const name = run.preset?.trim() ?? "";
  return name === "" ? "DSH 默认" : name;
}

/**
 * Builds consistent linked column/card labels using real preset names.
 * Disambiguates duplicate preset names using a short run ID suffix.
 */
export function buildLinkedRunLabels(
  base: BenchmarkRun,
  candidates: readonly BenchmarkRun[],
): { baseLabel: string; candidateLabels: string[] } {
  const baseName = runPresetDisplayName(base);
  const baseLabel = `${baseName} (Base)`;

  const nameCounts = new Map<string, number>();
  nameCounts.set(baseName, 1);
  for (const cand of candidates) {
    const name = runPresetDisplayName(cand);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }

  const candidateLabels = candidates.map((cand) => {
    const name = runPresetDisplayName(cand);
    if ((nameCounts.get(name) ?? 0) > 1) {
      return `${name} · ${cand.id.slice(0, 6)}`;
    }
    return name;
  });

  return { baseLabel, candidateLabels };
}
