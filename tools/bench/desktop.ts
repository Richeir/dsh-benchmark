import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";

import { setTimeout as delay } from "node:timers/promises";

import type { CdpEvent, CdpTarget, CdpVersion, EvalEnvelope } from "../spikes/types.ts";
import type { PermissionPromptRecord, UiEvidence } from "./types.ts";

type WindowMode = "focus" | "minimize";

export interface DesktopUi {
  readonly targetUrl: string;
  readonly version: CdpVersion;
  cmd<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  wait(expression: string, timeoutMs: number, label: string): Promise<number>;
  close(): void;
}

export interface LaunchOptions {
  readonly repoRoot: string;
  readonly sweepDir: string;
  readonly runName: string;
  readonly port: number;
  readonly home: string;
  readonly userData: string;
  readonly exe?: string;
  /** Bring the app to the foreground. Off by default: a benchmark run should not steal focus. */
  readonly focus?: boolean;
  /** Minimize the app window after CDP is ready. On by default unless `focus` is set. */
  readonly minimize?: boolean;
}

/**
 * Control the one window this launch owns, by pid. The old focus.ps1 matched
 * every `DeepSeek*` process and grabbed the first one, which can be the user's
 * own running desktop instead of the benchmark instance.
 */
function controlWindow(pid: number, mode: WindowMode): void {
  if (process.platform !== "win32") return;
  const action = mode === "minimize"
    ? "[Native.Win]::ShowWindowAsync($process.MainWindowHandle, 6) | Out-Null"
    : "[Native.Win]::ShowWindowAsync($process.MainWindowHandle, 9) | Out-Null; [Native.Win]::SetForegroundWindow($process.MainWindowHandle) | Out-Null";
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace Native -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
'@
$process = Get-Process -Id ${pid}
if ($process -and $process.MainWindowHandle -ne 0) { ${action} }
`;
  spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { windowsHide: true, stdio: "ignore" });
}

interface PendingEntry {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** Launch the installed desktop app with an isolated home/userData and attach CDP. */
export async function launchDesktop(options: LaunchOptions): Promise<DesktopUi> {
  const launchScript = path.join(options.repoRoot, "tools/spikes/launch.ts");
  const runRoot = path.join(options.sweepDir, "spike");
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_RUNS_DIR: runRoot };
  if (options.exe) env.DSH_EXE = options.exe;
  const launched = spawnSync(
    process.execPath,
    [
      launchScript,
      "--name",
      options.runName,
      "--port",
      String(options.port),
      "--home",
      options.home,
      "--userdata",
      options.userData,
    ],
    { cwd: options.repoRoot, env, encoding: "utf8", timeout: 120_000 },
  );
  if (launched.status !== 0 || !launched.stdout.includes("cdpReady=true")) {
    throw new Error(`desktop launch failed: ${launched.stderr || launched.stdout || launched.error?.message || "unknown"}`);
  }
  if (process.platform === "win32") {
    const metaPath = path.join(runRoot, options.runName, "meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { pid?: number };
    if (typeof meta.pid === "number") {
      await delay(1_000);
      const mode: WindowMode | null = options.focus
        ? "focus"
        : options.minimize
          ? "minimize"
          : null;
      if (mode) controlWindow(meta.pid, mode);
    }
  }
  return connect(options.port, path.join(options.sweepDir, "cdp.ndjson"));
}

async function connect(port: number, eventsPath: string): Promise<DesktopUi> {
  const base = `http://127.0.0.1:${port}`;
  const version = (await (await fetch(`${base}/json/version`)).json()) as CdpVersion;
  const targets = (await (await fetch(`${base}/json/list`)).json()) as CdpTarget[];
  const pages = targets.filter((target) => target.type === "page");
  const target = pages.find((page) => page.url.includes("dsh-app://app/")) ?? pages[0];
  if (!target?.webSocketDebuggerUrl) {
    throw new Error(`no CDP page target; have: ${pages.map((page) => page.url).join(", ")}`);
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const { promise: opened, resolve: onOpen, reject: onError } = Promise.withResolvers<void>();
  socket.onopen = () => onOpen();
  socket.onerror = () => onError(new Error("CDP websocket failed to open"));
  await opened;

  let messageId = 0;
  const pending = new Map<number, PendingEntry>();
  const cmd = async <T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> => {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const id = ++messageId;
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value as T);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    socket.send(JSON.stringify({ id, method, params }));
    return promise;
  };

  socket.onmessage = (message) => {
    const event = JSON.parse(message.data as string) as CdpEvent;
    const handler = event.id === undefined ? undefined : pending.get(event.id);
    if (event.id === undefined || !handler) {
      if (event.method) appendFileSync(eventsPath, `${JSON.stringify({ t: new Date().toISOString(), ...event })}\n`);
      return;
    }
    pending.delete(event.id);
    if (event.error) handler.reject(new Error(JSON.stringify(event.error)));
    else handler.resolve(event.result);
  };

  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const reply = await cmd<EvalEnvelope<T>>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (reply.exceptionDetails) {
      throw new Error(`eval failed: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`);
    }
    return reply.result?.value as T;
  };

  const wait = async (expression: string, timeoutMs: number, label: string): Promise<number> => {
    const startedAt = Date.now();
    for (;;) {
      if (await evaluate<boolean>(`(() => { try { return Boolean(${expression}) } catch { return false } })()`)) {
        return Date.now() - startedAt;
      }
      if (Date.now() - startedAt > timeoutMs) throw new Error(`timeout waiting for ${label} (${timeoutMs}ms)`);
      await delay(250);
    }
  };

  await cmd("Runtime.enable");
  await cmd("Page.enable");
  try {
    await cmd("Log.enable");
  } catch {
    // Log domain is optional; Runtime/Page are enough to drive the UI.
  }

  return {
    targetUrl: target.url,
    version,
    cmd,
    evaluate,
    wait,
    close: () => socket.close(),
  };
}

/** Close the app through CDP and verify no process of this run survives. */
export function stopDesktop(options: {
  readonly repoRoot: string;
  readonly sweepDir: string;
  readonly runName: string;
}): { clean: boolean; output: string } {
  const stopScript = path.join(options.repoRoot, "tools/spikes/stop.ts");
  const runRoot = path.join(options.sweepDir, "spike");
  const stopped = spawnSync(
    process.execPath,
    [stopScript, "--name", options.runName],
    { cwd: options.repoRoot, env: { ...process.env, DSH_RUNS_DIR: runRoot }, encoding: "utf8", timeout: 90_000 },
  );
  return {
    clean: stopped.status === 0,
    output: `${stopped.stdout ?? ""}${stopped.stderr ?? ""}`.trim(),
  };
}

/** Click the sidebar's "new session in this workspace" control. */
export async function openWorkspaceSession(ui: DesktopUi, title: string): Promise<void> {
  const titleJson = JSON.stringify(title);
  const findExpr = `(() => {
    const title = ${titleJson};
    const labels = ["在“" + title + "”中新建会话", "在\\"" + title + "\\"中新建会话"];
    return [...document.querySelectorAll("button,[role=button]")].some((element) => {
      const label = element.getAttribute("aria-label") || "";
      return labels.some((candidate) => label.includes(candidate)) ||
        (label.includes(title) && /新建会话|new session/i.test(label));
    });
  })()`;
  await ui.wait(findExpr, 30_000, `workspace "${title}"`);

  const clicked = await ui.evaluate<boolean>(`(() => {
    const title = ${titleJson};
    const labels = ["在“" + title + "”中新建会话", "在\\"" + title + "\\"中新建会话"];
    const button = [...document.querySelectorAll("button,[role=button]")].find((element) => {
      const label = element.getAttribute("aria-label") || "";
      return labels.some((candidate) => label.includes(candidate)) ||
        (label.includes(title) && /新建会话|new session/i.test(label));
    });
    if (!button) return false;
    button.scrollIntoView({ block: "center" });
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`workspace "${title}" button disappeared before click`);

  const deadline = Date.now() + 45_000;
  for (;;) {
    const state = await ui.evaluate<{ ready: boolean; error: string | null }>(`(() => {
      const text = document.body.innerText || "";
      const errorLine = text.split("\\n").find((line) => line.includes("新建会话失败") || /attach.*failed/i.test(line));
      const box = document.querySelector('[role="textbox"]');
      const ready = text.includes("描述你想要构建的内容") || text.includes("发消息或创建任务") ||
        text.includes("Describe what you want") || (text.includes("对话") && text.includes("轨迹"));
      return { ready: Boolean(box) && ready, error: errorLine || null };
    })()`);
    if (state.error) throw new Error(state.error);
    if (state.ready) break;
    if (Date.now() > deadline) throw new Error(`session for workspace "${title}" did not mount`);
    await delay(250);
  }
  await delay(1_500);
}

const seatSelector = '[class*="_seat"]';
const findSeat = `[...document.querySelectorAll(${JSON.stringify(seatSelector)})].find((element) => element.tagName === "BUTTON" && element.offsetParent !== null)`;
const seatText = `(() => { const button = ${findSeat}; return button ? (button.innerText || "").trim() : null })()`;

/** The visible seat/preset button text beside the composer. */
export function readSeat(ui: DesktopUi): Promise<string | null> {
  return ui.evaluate<string | null>(seatText);
}

/** Select an agent preset through the seat menu. */
export async function selectPreset(
  ui: DesktopUi,
  preset: string,
): Promise<{ before: string | null; after: string | null; attempts: number; item: string }> {
  await ui.wait(`(() => Boolean(${findSeat}))()`, 20_000, "preset seat button");
  const before = await readSeat(ui);
  let item: string | null = null;
  let applied = false;
  let attempts = 0;
  for (attempts = 1; attempts <= 4 && !applied; attempts += 1) {
    await ui.evaluate(`(() => {
      const button = ${findSeat};
      if (button && !document.querySelector('[role="menu"]')) button.click();
      return true;
    })()`);
    await ui.wait('document.querySelectorAll("[role=menu] [role=menuitem]").length > 0', 10_000, `preset menu (attempt ${attempts})`);
    await delay(600);
    item = await ui.evaluate<string | null>(`(() => {
      const want = ${JSON.stringify(preset)}.toLowerCase();
      const entry = [...document.querySelectorAll('[role="menu"] [role=menuitem]')]
        .find((element) => (element.innerText || "").trim().toLowerCase().startsWith(want));
      if (!entry) return null;
      entry.click();
      return (entry.innerText || "").trim().slice(0, 60);
    })()`);
    if (!item) {
      const available = await ui.evaluate<string[]>('[...document.querySelectorAll(\'[role="menu"] [role=menuitem]\')].map((element) => (element.innerText || "").trim())');
      throw new Error(`preset "${preset}" not found; menu has: ${available.join(" | ")}`);
    }
    await ui.wait('!document.querySelector("[role=menu]")', 8_000, "preset menu close");
    for (let poll = 0; poll < 20 && !applied; poll += 1) {
      const current = await readSeat(ui);
      applied = current !== null && current.toLowerCase().includes(preset.toLowerCase());
      if (!applied) await delay(250);
    }
  }
  if (!applied) throw new Error(`preset "${preset}" not applied after ${attempts - 1} attempts; seat shows ${await readSeat(ui)}`);
  return { before, after: await readSeat(ui), attempts: attempts - 1, item: item ?? "" };
}

/** Type the task into the composer and submit it. */
export async function sendPrompt(ui: DesktopUi, text: string): Promise<void> {
  let focused = false;
  for (let attempt = 0; attempt < 24 && !focused; attempt += 1) {
    const state = await ui.evaluate<{ focused: boolean; skipped: boolean }>(`(() => {
      // OPS-PTC can show a one-time "tool catalog changed" notice after selecting
      // the preset. Its "skip for this session" button takes focus and keeps the
      // composer from accepting text, so dismiss it before focusing the input.
      const skip = [...document.querySelectorAll('button,[role=button]')].find((element) =>
        (element.innerText || '').trim() === '本会话跳过' && element.offsetParent !== null);
      if (skip) {
        skip.click();
        return { focused: false, skipped: true };
      }
      const boxes = [...document.querySelectorAll('[role="textbox"]')];
      const box = boxes.find((element) => element.offsetParent !== null) ?? boxes[0];
      if (!box) return { focused: false, skipped: false };
      box.focus();
      if (document.activeElement !== box) box.click();
      return { focused: document.activeElement === box, skipped: false };
    })()`);
    focused = state.focused;
    if (!focused) await delay(250);
  }
  if (!focused) throw new Error("composer [role=textbox] not focusable");
  await ui.cmd("Input.insertText", { text });
  await ui.wait(
    `(() => [...document.querySelectorAll('[role="textbox"]')].some((element) => (element.innerText || "").includes(${JSON.stringify(text.slice(0, 12))})))()`,
    15_000,
    "composer text",
  );
  const sent = await ui.evaluate<boolean>(`(() => {
    const button = [...document.querySelectorAll("button")].find((element) => {
      const label = element.getAttribute("aria-label") || "";
      return (label.includes("发送") || label.toLowerCase().includes("send")) && !element.disabled;
    });
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!sent) throw new Error("send button not found or disabled");
}

/** Click one visible allow/approve control, if any. */
export async function autoApprove(ui: DesktopUi): Promise<PermissionPromptRecord | null> {
  const label = await ui.evaluate<string | null>(`(() => {
    const button = [...document.querySelectorAll("button,[role=button]")].find((element) =>
      /^(允许|本次允许|允许一次|批准|同意|Allow|Approve)/i.test((element.getAttribute("aria-label") || element.innerText || "").trim()));
    if (!button) return null;
    const text = (button.getAttribute("aria-label") || button.innerText || "").trim();
    button.click();
    return text;
  })()`);
  if (!label) return null;
  return { at: new Date().toISOString(), label, clicked: true };
}

/** Click the stop/interrupt control when a task times out. */
export async function clickStop(ui: DesktopUi): Promise<boolean> {
  return ui.evaluate<boolean>(`(() => {
    const button = [...document.querySelectorAll("button,[role=button]")].find((element) =>
      /停止|中断|取消任务|stop|interrupt/i.test((element.getAttribute("aria-label") || "") + (element.innerText || "")));
    if (!button) return false;
    button.click();
    return true;
  })()`);
}

/** Capture the UI evidence a result file needs. */
export async function readUiEvidence(
  ui: DesktopUi,
  seatBefore: string | null,
  permissionPrompts: readonly PermissionPromptRecord[],
): Promise<UiEvidence> {
  const body = await ui.evaluate<string>("document.body.innerText");
  const seatAfter = await readSeat(ui);
  const modelLabel = await ui.evaluate<string | null>(`(() => {
    const labelled = [...document.querySelectorAll("[aria-label]")]
      .map((element) => element.getAttribute("aria-label") || "")
      .find((label) => /选择模型|model/i.test(label));
    if (labelled) return labelled;
    const match = (document.body.innerText || "").match(/^deepseek[^\\n]*$/mi);
    return match ? match[0] : null;
  })()`);
  return {
    seatBefore,
    seatAfter,
    modelLabel,
    answerTail: body.slice(-1_200),
    bodyTail: body.slice(-1_500),
    permissionPrompts,
  };
}
