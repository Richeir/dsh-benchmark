import type { SessionMetrics, UiEvidence } from "../bench/types.ts";

export type DatasetKind = "swebench" | "terminal-bench";
export type ArmId = "official-ptc" | "ops-ptc";

/** The two arms differ only by the DSH preset/plugin treatment. */
export interface ArmSpec {
  readonly id: ArmId;
  readonly label: string;
  /** Seat label selected through the Desktop composer. */
  readonly presetLabel: string;
  /** Agent-preset id used by headless profiles. */
  readonly selectedDefault: string;
  readonly plugins: readonly string[];
}

export const ARMS: Readonly<Record<ArmId, ArmSpec>> = {
  "official-ptc": {
    id: "official-ptc",
    label: "PTC (official)",
    presetLabel: "PTC 模式",
    selectedDefault: "ptc",
    plugins: [],
  },
  "ops-ptc": {
    id: "ops-ptc",
    label: "OPS-PTC",
    presetLabel: "OPS (PTC)",
    selectedDefault: "ops-ptc",
    plugins: ["dsh-ops"],
  },
};

export interface SwebenchInstance {
  readonly kind: "swebench";
  readonly id: string;
  readonly repo: string;
  readonly baseCommit: string;
  readonly problemStatement: string;
  readonly testPatch: string | null;
  readonly failToPass: readonly string[];
  readonly passToPass: readonly string[];
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface TerminalBenchTask {
  readonly kind: "terminal-bench";
  readonly id: string;
  readonly dir: string;
  readonly instruction: string;
  readonly difficulty: string;
  readonly parserName: string;
  readonly maxAgentTimeoutSec: number;
  readonly maxTestTimeoutSec: number;
  readonly runTestsInSameShell: boolean;
}

export type BenchmarkInstance = SwebenchInstance | TerminalBenchTask;

export type GradeStatus = "resolved" | "unresolved" | "empty_patch" | "not_graded" | "error";

export interface GradeRecord {
  readonly resolved: boolean;
  readonly status: GradeStatus;
  readonly detail: string;
  readonly reportPath?: string;
  readonly testExitCode?: number | null;
  readonly tests?: Readonly<Record<string, string>>;
}

export interface AgentRunRecord {
  readonly driver: string;
  readonly completed: boolean;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly elapsedMs: number;
  readonly metrics: SessionMetrics | null;
  readonly transcriptPath: string | null;
  readonly ui?: UiEvidence;
  readonly error?: string;
}

export interface AttemptRecord {
  readonly armId: ArmId;
  readonly instanceId: string;
  readonly attempt: number;
  readonly dataset: DatasetKind;
  readonly prompt: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly elapsedMs: number;
  readonly workspace?: string;
  readonly agent: AgentRunRecord;
  readonly patchPath?: string;
  readonly patchBytes?: number;
  readonly predictionsPath?: string;
  readonly grade: GradeRecord;
}

export interface ExperimentManifest {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly createdAt: string;
  readonly dataset: DatasetKind;
  readonly dataPath: string;
  readonly arms: readonly ArmId[];
  readonly attempts: number;
  readonly instanceIds: readonly string[];
  readonly timeoutSec: number | null;
  readonly settings: Readonly<Record<string, unknown>>;
}
