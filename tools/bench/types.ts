import type { VerifyResult } from "../../bench/src/types.ts";

export interface PermissionPromptRecord {
  readonly at: string;
  readonly label: string;
  readonly clicked: boolean;
}

export interface SessionMetrics {
  readonly slug: string | null;
  readonly path: string | null;
  readonly cwd: string | null;
  readonly agentPreset: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly turns: number;
  readonly steps: number;
  readonly toolCalls: number;
  readonly toolCallsByName?: Record<string, number>;
  readonly assistantMessages: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly totalTokens: number;
  readonly turnReason: string | null;
  readonly turnStartMs: number | null;
  readonly turnEndMs: number | null;
  readonly durationMs: number | null;
  readonly recordTypes: Record<string, number>;
  readonly records: number;
  readonly frames: number;
  readonly unparsable: number;
}

export interface UiEvidence {
  readonly seatBefore: string | null;
  readonly seatAfter: string | null;
  readonly modelLabel: string | null;
  readonly answerTail: string;
  readonly bodyTail: string;
  readonly permissionPrompts: readonly PermissionPromptRecord[];
}

export interface AppIdentity {
  readonly appVersion: string | null;
  readonly dshBuildCommit: string | null;
  readonly updateChannel: string | null;
  readonly electronBrowser: string | null;
  readonly userAgent: string | null;
  readonly profilePatchSha256: string | null;
  readonly profileCordisSha256: string | null;
}

/** One attempt of a repeated task; the task-level result aggregates these. */
export interface AttemptResult {
  readonly attempt: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly elapsedMs: number;
  readonly completed: boolean;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly workspaceCwdMatches: boolean;
  readonly session: SessionMetrics;
  readonly ui: UiEvidence;
  readonly verify: VerifyResult;
  readonly ok: boolean;
  readonly transcriptPath: string;
  readonly error?: string;
}

/**
 * Task-level result. Aggregate fields describe the last attempt; `ok` is
 * strict (every planned attempt must run and pass), while `passedCount` and
 * `passRate` expose the pass@N fraction across `repeat` attempts.
 */
export interface TaskRunResult {
  readonly taskId: string;
  readonly title: string;
  readonly prompt: string;
  readonly workspace: string;
  readonly workspaceTitle: string;
  readonly fixtureSha256: string;
  readonly transcriptPath: string;
  readonly repeat: number;
  readonly attempts: readonly AttemptResult[];
  readonly passedCount: number;
  readonly passRate: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly elapsedMs: number;
  readonly completed: boolean;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly workspaceCwdMatches: boolean;
  readonly session: SessionMetrics;
  readonly ui: UiEvidence;
  readonly verify: VerifyResult;
  readonly ok: boolean;
  readonly error?: string;
}

export interface SweepSummary {
  readonly name: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly sourceHome: string;
  readonly runHome: string;
  readonly artifacts: string;
  readonly app: AppIdentity;
  readonly tasks: readonly TaskRunResult[];
  readonly passed: number;
  readonly failed: number;
  readonly cancelled: boolean;
  readonly ok: boolean;
  readonly error?: string;
}