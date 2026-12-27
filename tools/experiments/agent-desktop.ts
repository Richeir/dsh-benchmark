import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import {
  autoApprove,
  clickStop,
  launchDesktop,
  openWorkspaceSession,
  readSeat,
  readUiEvidence,
  selectPreset,
  sendPrompt,
  stopDesktop,
} from "../bench/desktop.ts";
import type { DesktopUi } from "../bench/desktop.ts";
import { createIsolatedHome, removeProfileModules, removeSecrets } from "../bench/home.ts";
import { emptyMetrics, readMetrics, waitForSession, waitForTurnEnd, writeTranscript } from "../bench/session.ts";
import type { PermissionPromptRecord } from "../bench/types.ts";
import type { AgentRunRecord, ArmSpec } from "./types.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function safeTitle(armId: string, instanceId: string, attempt: number): string {
  const compact = instanceId.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 28);
  return `exp-${armId}-${compact}-a${attempt}`;
}

export interface DesktopAgentOptions {
  readonly arm: ArmSpec;
  readonly presetLabel?: string;
  readonly instanceId: string;
  readonly attempt: number;
  readonly workspacePath: string;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly attemptDir: string;
  readonly sourceHome: string;
  readonly repoRoot?: string;
  readonly exe?: string;
  readonly port?: number;
  readonly minimize?: boolean;
}

/**
 * Run one attempt through the installed DSH Desktop app using the project's
 * existing CDP automation. Each attempt gets a throwaway DSH_HOME containing
 * only the selected arm's preset/plugin surface.
 */
export async function runDesktopAttempt(options: DesktopAgentOptions): Promise<AgentRunRecord> {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const startedAt = Date.now();
  const title = safeTitle(options.arm.id, options.instanceId, options.attempt);
  const dshDir = path.join(options.attemptDir, "dsh");
  fs.mkdirSync(dshDir, { recursive: true });
  const homeDir = path.join(dshDir, "home");
  const userData = path.join(dshDir, "userdata");
  const runName = "desktop";
  let ui: DesktopUi | null = null;
  let isolated: ReturnType<typeof createIsolatedHome> | null = null;
  let completed = false;
  let timedOut = false;
  let metrics = null as AgentRunRecord["metrics"];
  let transcriptPath: string | null = null;
  let error: string | undefined;
  const permissionPrompts: PermissionPromptRecord[] = [];

  try {
    isolated = createIsolatedHome({
      sweepDir: dshDir,
      sourceHome: path.resolve(options.sourceHome),
      workspaces: [{ id: randomUUID(), path: options.workspacePath, title }],
      homeDir,
      enabledPlugins: options.arm.plugins,
    });
    ui = await launchDesktop({
      repoRoot,
      sweepDir: dshDir,
      runName,
      port: options.port ?? 9240,
      home: isolated.home,
      userData,
      exe: options.exe,
      focus: false,
      minimize: options.minimize ?? true,
    });
    await ui.wait(
      `(() => [...document.querySelectorAll("button,[role=button]")].some((element) => /在[“"]${title}|new session in/i.test(element.getAttribute("aria-label") || "")))()`,
      90_000,
      "workspace sidebar",
    );
    await openWorkspaceSession(ui, title);
    const seatBefore = await readSeat(ui);
    await selectPreset(ui, options.presetLabel ?? options.arm.presetLabel);
    const sessionFile = await waitForSession(isolated.home, options.workspacePath, startedAt - 5_000, 30_000);
    await sendPrompt(ui, options.prompt);
    const completion = await waitForTurnEnd(sessionFile.path, options.timeoutMs, async () => {
      const prompt = await autoApprove(ui as DesktopUi);
      if (prompt) permissionPrompts.push(prompt);
    });
    completed = completion.completed;
    timedOut = completion.timedOut;
    if (completion.aborted || completion.timedOut) {
      await clickStop(ui);
      await delay(2_000);
    } else {
      await delay(300);
    }
    metrics = readMetrics(sessionFile);
    transcriptPath = path.join(options.attemptDir, "transcript.json");
    writeTranscript(sessionFile.path, `${options.arm.id}:${options.instanceId}:${options.attempt}`, transcriptPath);
    const uiEvidence = await readUiEvidence(ui, seatBefore, permissionPrompts);
    return {
      driver: "dsh-desktop",
      completed,
      timedOut,
      cancelled: false,
      elapsedMs: Date.now() - startedAt,
      metrics,
      transcriptPath,
      ui: uiEvidence,
    };
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    return {
      driver: "dsh-desktop",
      completed,
      timedOut,
      cancelled: false,
      elapsedMs: Date.now() - startedAt,
      metrics: metrics ?? emptyMetrics(),
      transcriptPath,
      ...(error === undefined ? {} : { error }),
    };
  } finally {
    if (ui !== null) {
      try {
        stopDesktop({ repoRoot, sweepDir: dshDir, runName });
      } catch {
        // Best-effort shutdown; the dedicated runName keeps this process tree isolated.
      }
      try {
        ui.close();
      } catch {
        // Socket may already be closed by stopDesktop.
      }
    }
    if (isolated !== null) {
      try {
        removeProfileModules(isolated.home);
      } catch {
        // Artifacts can be pruned later; never fail a run over scratch cleanup.
      }
      try {
        removeSecrets(isolated.home);
      } catch {
        // Credentials may already be gone after a failed launch.
      }
    }
  }
}
