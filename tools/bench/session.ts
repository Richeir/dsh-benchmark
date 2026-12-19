import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { readSessionFile, scanSession, sessionFiles } from "../spikes/session-reader.ts";
import type { SessionFileRef } from "../spikes/types.ts";
import { isRecord } from "../../bench/src/guards.ts";
import type { SessionMetrics } from "./types.ts";

/** Wait for the session file created for one workspace. */
export async function waitForSession(
  home: string,
  workspacePath: string,
  sinceMs: number,
  timeoutMs: number,
): Promise<SessionFileRef> {
  const slugFilter = path.basename(workspacePath);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const files = sessionFiles(home, { slugFilter }).filter((file) => file.mtimeMs >= sinceMs - 2_000);
    if (files.length > 0) return files[0];
    if (Date.now() > deadline) throw new Error(`no session file for ${workspacePath} under ${home}`);
    await delay(250);
  }
}

/** Poll the persisted session until a `turn/end` record appears. */
export async function waitForTurnEnd(
  sessionPath: string,
  timeoutMs: number,
  onPoll?: () => Promise<void>,
  signal?: AbortSignal,
): Promise<{ completed: boolean; timedOut: boolean; aborted: boolean }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) return { completed: false, timedOut: false, aborted: true };
    if (onPoll) await onPoll();
    const scan = scanSession(sessionPath);
    if ((scan.recordTypes["turn/end"] ?? 0) > 0) return { completed: true, timedOut: false, aborted: false };
    if (Date.now() > deadline) return { completed: false, timedOut: true, aborted: false };
    await delay(500);
  }
}

/** Read the benchmark-relevant metrics out of a finished session file. */
export function readMetrics(ref: SessionFileRef): SessionMetrics {
  const { records, frames, unparsable } = readSessionFile(ref.path);
  const recordTypes: Record<string, number> = {};
  let cwd: string | null = null;
  let agentPreset: string | null = null;
  let provider: string | null = null;
  let model: string | null = null;
  let turns = 0;
  let steps = 0;
  let toolCalls = 0;
  const toolCallsByName: Record<string, number> = {};
  let assistantMessages = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let totalTokens = 0;
  let turnStartMs: number | null = null;
  let turnEndMs: number | null = null;
  let turnReason: string | null = null;

  for (const record of records) {
    const type = record.type ?? record.kind ?? "?";
    recordTypes[type] = (recordTypes[type] ?? 0) + 1;
    const data = isRecord(record.data) ? record.data : undefined;
    const raw = record as Record<string, unknown>;

    if (type === "session") {
      if (typeof raw.cwd === "string") cwd = raw.cwd;
      if (typeof raw.agentPreset === "string") agentPreset = raw.agentPreset;
    }
    if (type === "agent-preset/selected" && typeof data?.agentPreset === "string") {
      agentPreset = data.agentPreset;
    }
    if (type === "turn/start") {
      turns += 1;
      if (typeof record.time === "number" && turnStartMs === null) turnStartMs = record.time;
    }
    if (type === "step/start") steps += 1;
    if (type === "tool/call") toolCalls += 1;
    if (type === "assistant/message") {
      assistantMessages += 1;
      const message = isRecord(data?.message) ? data.message : undefined;
      if (Array.isArray(message?.content)) {
        for (const part of message.content) {
          if (isRecord(part) && part.type === "tool-call" && typeof part.name === "string") {
            toolCallsByName[part.name] = (toolCallsByName[part.name] ?? 0) + 1;
          }
        }
      }
      const source = isRecord(message?.source) ? message.source : undefined;
      if (typeof source?.provider === "string") provider = source.provider;
      if (typeof source?.model === "string") model = source.model;
      const rawUsage = isRecord(raw.usage) ? raw.usage : undefined;
      const usage = isRecord(data?.usage) ? data.usage : rawUsage;
      if (typeof usage?.inputTokens === "number") inputTokens += usage.inputTokens;
      if (typeof usage?.outputTokens === "number") outputTokens += usage.outputTokens;
      if (typeof usage?.cacheReadTokens === "number") cacheReadTokens += usage.cacheReadTokens;
      if (typeof usage?.totalTokens === "number") totalTokens += usage.totalTokens;
    }
    if (type === "turn/end") {
      if (typeof record.time === "number") turnEndMs = record.time;
      const reason = isRecord(data?.reason) ? data.reason : undefined;
      if (typeof reason?.kind === "string") turnReason = reason.kind;
    }
  }

  if (totalTokens === 0) totalTokens = inputTokens + outputTokens;
  const durationMs = turnStartMs !== null && turnEndMs !== null ? Math.max(0, turnEndMs - turnStartMs) : null;
  return {
    slug: ref.slug,
    path: ref.path,
    cwd,
    agentPreset,
    provider,
    model,
    turns,
    steps,
    toolCalls,
    toolCallsByName,
    assistantMessages,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalTokens,
    turnReason,
    turnStartMs,
    turnEndMs,
    durationMs,
    recordTypes,
    records: records.length,
    frames,
    unparsable,
  };
}

export interface TranscriptEntry {
  readonly type: "user" | "assistant" | "tool_call" | "tool_result";
  readonly at: number | null;
  readonly text: string;
  readonly name?: string;
  readonly arguments?: string;
}

/** Flatten the session into the messages a result page should show. */
export function buildTranscript(sessionPath: string, taskId: string): {
  taskId: string;
  sessionPath: string;
  entries: TranscriptEntry[];
} {
  const { records } = readSessionFile(sessionPath);
  const entries: TranscriptEntry[] = [];
  const textOf = (content: unknown): string => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        const record = part as Record<string, unknown>;
        return typeof record.text === "string" ? record.text : "";
      })
      .filter(Boolean)
      .join("\n");
  };
  for (const record of records) {
    const data = isRecord(record.data) ? record.data : undefined;
    if (record.type === "user/message") {
      const source = isRecord(data?.source) ? data.source : undefined;
      if (source?.kind !== "user") continue;
      const text = textOf(data?.content);
      if (text) entries.push({ type: "user", at: record.time ?? null, text: text.slice(0, 8_000) });
    }
    if (record.type === "assistant/message") {
      const message = isRecord(data?.message) ? data.message : undefined;
      const content = message?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!isRecord(part)) continue;
        if (part.type === "text" && typeof part.text === "string") {
          entries.push({ type: "assistant", at: record.time ?? null, text: part.text.slice(0, 8_000) });
        }
        if (part.type === "tool-call" && typeof part.name === "string") {
          entries.push({
            type: "tool_call",
            at: record.time ?? null,
            text: "",
            name: part.name,
            arguments: typeof part.arguments === "string" ? part.arguments.slice(0, 4_000) : "",
          });
        }
      }
    }
    if (record.type === "tool/result") {
      const message = isRecord(data?.message) ? data.message : undefined;
      const text = textOf(message?.content);
      if (text) {
        entries.push({
          type: "tool_result",
          at: record.time ?? null,
          text: text.slice(0, 8_000),
          name: typeof message?.toolCallId === "string" ? message.toolCallId : undefined,
        });
      }
    }
  }
  return { taskId, sessionPath, entries };
}

/** Write the transcript JSON next to the task result. */
export function writeTranscript(sessionPath: string, taskId: string, outputPath: string): void {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(buildTranscript(sessionPath, taskId), null, 2));
}

/** A metrics value for a run that never produced a session file. */
export function emptyMetrics(): SessionMetrics {
  return {
    slug: null,
    path: null,
    cwd: null,
    agentPreset: null,
    provider: null,
    model: null,
    turns: 0,
    steps: 0,
    toolCalls: 0,
    toolCallsByName: {},
    assistantMessages: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    turnReason: null,
    turnStartMs: null,
    turnEndMs: null,
    durationMs: null,
    recordTypes: {},
    records: 0,
    frames: 0,
    unparsable: 0,
  };
}
