import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export interface GitOptions {
  readonly gitBinary?: string;
}

function git(args: readonly string[], options: GitOptions, cwd?: string, maxBuffer = 64 * 1024 * 1024): { stdout: string; stderr: string } {
  // Keep worktree bytes identical to the committed blobs regardless of the host's
  // core.autocrlf setting (Windows Git installs default it to true).
  const result = spawnSync(options.gitBinary ?? "git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error) throw new Error(`git ${args[0] ?? ""} failed to start: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed (exit ${String(result.status)}): ${(result.stderr || result.stdout || "").trim().slice(0, 2_000)}`);
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function safeRepoName(repo: string): string {
  return repo.replace(/^[A-Za-z]:[\\/]/, "").replace(/^[\\/]/, "").replace(/[^A-Za-z0-9._-]+/g, "__").replace(/__+$/g, "") || "repo";
}

/** Resolve a SWE-bench repo id to a clone URL while allowing local paths in tests/mirrors. */
export function repoUrl(repo: string, repoBaseUrl = "https://github.com"): string {
  if (/^[A-Za-z]:[\\/]/.test(repo) || repo.startsWith("/") || repo.startsWith(".") || repo.includes("://")) return repo;
  return `${repoBaseUrl.replace(/\/+$/, "")}/${repo}.git`;
}

/** Reuse one mirror per repo in the shared cache; clone it on first use. */
export function ensureMirror(repo: string, cacheDir: string, repoBaseUrl = "https://github.com", options: GitOptions = {}): string {
  fs.mkdirSync(cacheDir, { recursive: true });
  const mirror = path.join(cacheDir, `${safeRepoName(repo)}.git`);
  if (fs.existsSync(path.join(mirror, "HEAD"))) return mirror;
  const tmp = `${mirror}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    git(["clone", "--mirror", "--quiet", "--", repoUrl(repo, repoBaseUrl), tmp], options);
    fs.renameSync(tmp, mirror);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return mirror;
}

/** Create a fresh detached worktree-like clone at the instance base commit. */
export function prepareGitWorkspace(mirror: string, baseCommit: string, destination: string, options: GitOptions = {}): void {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  git(["clone", "--no-checkout", "--quiet", "--", mirror, destination], options);
  git(["checkout", "--detach", "--quiet", baseCommit], options, destination);
}

/** Produce the model patch from the final workspace state, including untracked files. */
export function capturePatch(workspace: string, baseCommit: string, options: GitOptions = {}): string {
  // Intent-to-add makes new text files appear in the diff without committing them.
  git(["add", "-A", "-N", "--", "."], options, workspace);
  const result = git(["diff", "--binary", "--no-color", "--no-ext-diff", baseCommit, "--", "."], options, workspace, 256 * 1024 * 1024);
  return result.stdout;
}
