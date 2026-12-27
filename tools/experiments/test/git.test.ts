import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { capturePatch, ensureMirror, prepareGitWorkspace, repoUrl } from "../git.ts";

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

test("repoUrl keeps local paths and expands SWE repo ids", () => {
  assert.equal(repoUrl("django/django"), "https://github.com/django/django.git");
  assert.equal(repoUrl("django/django", "https://example.test/"), "https://example.test/django/django.git");
  assert.equal(repoUrl("C:/tmp/repo"), "C:/tmp/repo");
});

test("mirror setup, base checkout and patch capture include untracked files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-exp-git-"));
  try {
    const origin = path.join(root, "origin");
    fs.mkdirSync(origin);
    git(origin, "init", "-q");
    fs.writeFileSync(path.join(origin, "app.txt"), "one\n");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "base");
    const base = git(origin, "rev-parse", "HEAD");
    const mirror = ensureMirror(origin, path.join(root, "cache"));
    const workspace = path.join(root, "workspace");
    prepareGitWorkspace(mirror, base, workspace);
    assert.equal(fs.readFileSync(path.join(workspace, "app.txt"), "utf8"), "one\n");
    fs.writeFileSync(path.join(workspace, "app.txt"), "two\n");
    fs.writeFileSync(path.join(workspace, "new-file.txt"), "new\n");
    const patch = capturePatch(workspace, base);
    assert.match(patch, /app\.txt/);
    assert.match(patch, /new-file\.txt/);
    assert.match(patch, /\+two/);
    assert.match(patch, /\+new/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
