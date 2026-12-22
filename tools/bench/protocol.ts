/**
 * The App-facing protocol pieces of the runner: the NDJSON event writer, the
 * control file, and the merged transcript `--transcript` writes. The supervisor
 * in `crates/bench-runner` tails the event file and reads the control file, so
 * these shapes are the contract (`docs/BENCHMARK_APP_INTEGRATION.md` §5).
 */
import fs from "node:fs";
import path from "node:path";

export type EventEmit = (kind: string, data?: Record<string, unknown>) => void;

/**
 * NDJSON event writer. Each call appends exactly one complete JSON line with a
 * monotonic `seq`; the tailer consumes complete lines only, so a reader never
 * sees a half event.
 */
export function createEventWriter(eventsPath: string, runId: string): EventEmit {
  let seq = 0;
  return (kind: string, data: Record<string, unknown> = {}): void => {
    seq += 1;
    fs.appendFileSync(
      eventsPath,
      `${JSON.stringify({ seq, at: new Date().toISOString(), kind, runId, ...data })}\n`,
    );
  };
}

export interface ControlFileFields {
  runId: string;
  runHome: string;
  userData: string;
  cdpPort: number;
  eventsPath: string;
  spikeMeta: string;
  [key: string]: unknown;
}

export function writeControlFile(controlPath: string, fields: ControlFileFields): void {
  fs.mkdirSync(path.dirname(controlPath), { recursive: true });
  fs.writeFileSync(controlPath, JSON.stringify(fields, null, 2));
}

export interface TranscriptSource {
  taskId: string;
  transcriptPath: string;
}

export interface MergedTranscriptTask {
  taskId: string;
  entries: unknown;
}

export interface MergedTranscript {
  runId: string;
  tasks: MergedTranscriptTask[];
}

/**
 * Merge the per-task transcript JSON files into the run-level file
 * `--transcript` asks for. Tasks without a written transcript are skipped: a
 * missing transcript is a diagnostic, not a reason to fail a finished run.
 */
export function mergeTranscripts(
  runId: string,
  tasks: readonly TranscriptSource[],
  outputPath: string,
): MergedTranscript {
  const merged: MergedTranscript = { runId, tasks: [] };
  for (const task of tasks) {
    if (task.transcriptPath === "" || !fs.existsSync(task.transcriptPath)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(task.transcriptPath, "utf8")) as { entries?: unknown };
      merged.tasks.push({ taskId: task.taskId, entries: doc.entries ?? [] });
    } catch {
      // Torn or unreadable transcript files are skipped as well.
    }
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(merged, null, 2));
  return merged;
}
