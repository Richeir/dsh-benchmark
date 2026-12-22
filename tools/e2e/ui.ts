#!/usr/bin/env node
/**
 * Headless UI E2E against the Vite dev server (memory host).
 *
 *   npm run e2e
 *
 * Drives the real React app in Edge/Chromium headless: boot, navigation
 * across every menu page, and the theme toggle round trip. The Tauri window
 * itself is not covered here; this validates the UI shell and the
 * host-agnostic paths. Set E2E_EXE to point at a different browser.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEV_URL = "http://127.0.0.1:1420";

function findBrowser(): string {
  if (process.env.E2E_EXE) return process.env.E2E_EXE;
  const candidates = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/microsoft-edge",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("no Edge/Chromium found; set E2E_EXE");
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The server is not up yet.
    }
    if (Date.now() > deadline) throw new Error(`dev server did not start at ${url}`);
    await delay(250);
  }
}

interface StepResult {
  name: string;
  ok: boolean;
  detail: string;
}

async function main(): Promise<number> {
  const exe = findBrowser();
  // Node >= 22 refuses to spawn .cmd shims without a shell; cmd.exe carries
  // the npm invocation on Windows and `taskkill /T` below cleans the tree.
  const isWindows = process.platform === "win32";
  const dev = spawn(
    isWindows ? "cmd.exe" : "npm",
    isWindows ? ["/c", "npm", "run", "dev"] : ["run", "dev"],
    { cwd: repoRoot, stdio: "ignore" },
  );

  const results: StepResult[] = [];
  let exitCode = 0;
  const record = (name: string, ok: boolean, detail: string): void => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) exitCode = 1;
  };

  try {
    await waitForServer(DEV_URL, 60_000);
    const browser = await chromium.launch({ executablePath: exe, headless: true });
    const page = await browser.newPage();
    await page.goto(DEV_URL, { waitUntil: "domcontentloaded" });

    // Boot: the shell renders against the memory host.
    await page.waitForSelector(".topbar-title", { timeout: 20_000 });
    const title = await page.textContent(".topbar-title");
    record("boot", title?.includes("dsh-benchmark") === true, String(title));

    // The overview page is the default page and shows the recent runs card.
    const overview = await page.locator("text=最近运行").count();
    record("overview", overview > 0, "最近运行 card");

    // Every menu navigates (breadcrumb) and renders its page.
    const pages: readonly (readonly [string, string])[] = [
      ["测试预设", "DSH 默认"],
      ["性能测试", "基准运行需要 Tauri 桌面宿主"],
      ["环境诊断", "系统测试状态"],
      ["运行记录", "浏览器预览不读取运行历史"],
      ["测试报告", "浏览器预览不读取运行历史"],
      ["设置", "配置存储"],
    ];
    for (const [label, expected] of pages) {
      await page.locator(`button[title="${label}"]`).click();
      await page.waitForFunction(
        `document.querySelector(".breadcrumb-current")?.textContent === ${JSON.stringify(label)}`,
        undefined,
        { timeout: 5_000 },
      );
      // Lazy pages render after the breadcrumb switches; wait for content.
      const target = page.locator(`text=${expected}`);
      try {
        await target.first().waitFor({ timeout: 5_000 });
        record(`menu:${label}`, true, expected);
      } catch {
        record(`menu:${label}`, false, `${expected} did not render`);
      }
    }

    // Theme toggle: dark -> light -> dark, applied through model_writes.
    await page.waitForFunction(
      `document.documentElement.dataset.theme === "dark"`,
      undefined,
      { timeout: 5_000 },
    );
    await page.locator("button.theme-button").click();
    await page.waitForFunction(
      `document.documentElement.dataset.theme === "light"`,
      undefined,
      { timeout: 5_000 },
    );
    await page.locator("button.theme-button").click();
    await page.waitForFunction(
      `document.documentElement.dataset.theme === "dark"`,
      undefined,
      { timeout: 5_000 },
    );
    record("theme-toggle", true, "light then dark");

    await browser.close();
  } catch (error) {
    record("e2e", false, error instanceof Error ? error.message : String(error));
  } finally {
    if (dev.pid && isWindows) {
      spawnSync("taskkill", ["/PID", String(dev.pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 15_000,
      });
    } else {
      dev.kill("SIGTERM");
    }
  }

  const failed = results.filter((result) => !result.ok).length;
  console.log(`${results.length - failed}/${results.length} steps passed`);
  return exitCode;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`e2e: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);