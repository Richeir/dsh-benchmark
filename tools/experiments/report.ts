import fs from "node:fs";
import path from "node:path";

import type { ArmId, AttemptRecord, ExperimentManifest } from "./types.ts";
import { ARMS } from "./types.ts";

export interface ArmSummary {
  readonly armId: ArmId;
  readonly label: string;
  readonly attempts: number;
  readonly graded: number;
  readonly resolved: number;
  readonly unresolved: number;
  readonly emptyPatch: number;
  readonly errors: number;
  readonly notGraded: number;
  readonly resolvedRate: number;
  readonly avgElapsedMs: number;
  readonly avgTokens: number | null;
  readonly avgToolCalls: number | null;
}

export interface InstanceComparison {
  readonly instanceId: string;
  readonly arms: Readonly<Record<string, { readonly attempts: number; readonly graded: number; readonly resolved: number; readonly resolvedRate: number }>>;
}

export interface ExperimentSummary {
  readonly runId: string;
  readonly dataset: string;
  readonly arms: readonly ArmSummary[];
  readonly instances: readonly InstanceComparison[];
  readonly wins: Readonly<Record<string, number>>;
  readonly ties: number;
}

function summarizeArm(armId: ArmId, records: readonly AttemptRecord[]): ArmSummary {
  const own = records.filter((record) => record.armId === armId);
  const count = (status: string): number => own.filter((record) => record.grade.status === status).length;
  const resolved = count("resolved");
  const unresolved = count("unresolved");
  const emptyPatch = count("empty_patch");
  const errors = count("error");
  const notGraded = count("not_graded");
  const graded = resolved + unresolved + emptyPatch;
  const metrics = own.map((record) => record.agent.metrics).filter((metric): metric is NonNullable<typeof metric> => metric !== null);
  const avg = (values: readonly number[]): number | null => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    armId,
    label: ARMS[armId].label,
    attempts: own.length,
    graded,
    resolved,
    unresolved,
    emptyPatch,
    errors,
    notGraded,
    resolvedRate: graded === 0 ? 0 : resolved / graded,
    avgElapsedMs: own.length === 0 ? 0 : own.reduce((sum, record) => sum + record.elapsedMs, 0) / own.length,
    avgTokens: avg(metrics.map((metric) => metric.totalTokens)),
    avgToolCalls: avg(metrics.map((metric) => metric.toolCalls)),
  };
}

export function summarizeExperiment(manifest: ExperimentManifest, records: readonly AttemptRecord[]): ExperimentSummary {
  const arms = manifest.arms.map((armId) => summarizeArm(armId, records));
  const instances: InstanceComparison[] = manifest.instanceIds.map((instanceId) => {
    const armMap: Record<string, { attempts: number; graded: number; resolved: number; resolvedRate: number }> = {};
    for (const armId of manifest.arms) {
      const own = records.filter((record) => record.armId === armId && record.instanceId === instanceId);
      const graded = own.filter((record) => ["resolved", "unresolved", "empty_patch"].includes(record.grade.status)).length;
      const resolved = own.filter((record) => record.grade.resolved).length;
      armMap[armId] = { attempts: own.length, graded, resolved, resolvedRate: graded === 0 ? 0 : resolved / graded };
    }
    return { instanceId, arms: armMap };
  });
  const wins: Record<string, number> = {};
  let ties = 0;
  const [first, second] = manifest.arms;
  if (first !== undefined && second !== undefined) {
    wins[first] = 0;
    wins[second] = 0;
    for (const instance of instances) {
      const a = instance.arms[first]?.resolvedRate ?? 0;
      const b = instance.arms[second]?.resolvedRate ?? 0;
      if (a > b) wins[first] += 1;
      else if (b > a) wins[second] += 1;
      else ties += 1;
    }
  }
  return { runId: manifest.runId, dataset: manifest.dataset, arms, instances, wins, ties };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function renderReport(summary: ExperimentSummary): string {
  const lines: string[] = [];
  lines.push(`# DSH experiment report: ${summary.runId}`, "");
  lines.push(`Dataset: ${summary.dataset}`, "");
  lines.push("## Arms", "");
  lines.push("| Arm | Attempts | Graded | Resolved | Rate | Empty patch | Errors | Avg time (s) | Avg tokens | Avg tool calls |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const arm of summary.arms) {
    lines.push(
      `| ${arm.label} (${arm.armId}) | ${arm.attempts} | ${arm.graded} | ${arm.resolved} | ${percent(arm.resolvedRate)} | ${arm.emptyPatch} | ${arm.errors} | ${(arm.avgElapsedMs / 1000).toFixed(1)} | ${arm.avgTokens === null ? "n/a" : arm.avgTokens.toFixed(0)} | ${arm.avgToolCalls === null ? "n/a" : arm.avgToolCalls.toFixed(1)} |`,
    );
  }
  if (Object.keys(summary.wins).length > 0) {
    lines.push("", "## Paired comparison", "");
    const entries = Object.entries(summary.wins).map(([arm, count]) => `${ARMS[arm as ArmId].label} wins ${count}`).join(", ");
    lines.push(`${entries}, ties ${summary.ties} (per-instance resolved rate across attempts).`);
  }
  lines.push("", "## Per-instance results", "");
  const ids = summary.arms.map((arm) => arm.armId);
  lines.push(`| Instance | ${ids.map((id) => ARMS[id].label).join(" | ")} |`);
  lines.push(`| --- | ${ids.map(() => "---").join(" | ")} |`);
  for (const instance of summary.instances) {
    const cells = ids.map((id) => {
      const entry = instance.arms[id];
      if (entry === undefined) return "-";
      return `${entry.resolved}/${entry.graded} (${percent(entry.resolvedRate)})`;
    });
    lines.push(`| ${instance.instanceId} | ${cells.join(" | ")} |`);
  }
  lines.push("", "Resolved rate excludes agent/infrastructure errors and ungraded attempts; empty patches count as unresolved.", "");
  return lines.join("\n");
}

export function writeReports(manifest: ExperimentManifest, records: readonly AttemptRecord[], outDir: string): { summary: ExperimentSummary; markdown: string } {
  const summary = summarizeExperiment(manifest, records);
  const markdown = renderReport(summary);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, "report.md"), markdown);
  return { summary, markdown };
}
