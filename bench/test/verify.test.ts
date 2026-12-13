/**
 * The verifier gate: every check type in both directions, the mutation
 * self-check that proves the verifier can fail, and regressions for the two
 * gaps this port fixed (strict fileEquals, recursive contentHashes).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import test from "node:test";

import type { CheckType, VerifyCheck } from "../src/types.ts";
import { CHECK_TYPES } from "../src/types.ts";
import { contentLines, countFiles, verifyWorkspace } from "../src/verify.ts";
import { withTempDir, writeFile } from "./helpers.ts";

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const lockName = (hex: string): string => `.dsh-ops-update-${hex}.lock`;

test("CHECK_TYPES is the exact vocabulary the tasks are written against", () => {
  assert.deepEqual(CHECK_TYPES, [
    "fileExists",
    "fileMissing",
    "fileEquals",
    "fileContains",
    "fileLines",
    "countFiles",
    "contentHashes",
    "command",
  ]);
});

test("verify covers each check type in both directions", async () => {
  await withTempDir("bench-verify-", async (dir) => {
    writeFile(dir, "answer.txt", "42\n");
    writeFile(dir, "list.txt", "a.txt\n\nb.txt\n");
    writeFile(dir, "sub/KEEP_1.txt", "x");
    writeFile(dir, "sub/KEEP_2.md", "y");
    const exports: Record<string, unknown> = {
      sum: 42,
      matches: ["a.txt", "b.txt"],
      count: 2,
      hashes: [
        { path: "KEEP_1.txt", sha256: sha("x") },
        { path: "KEEP_2.md", sha256: sha("y") },
      ],
      tamperedHashes: [
        { path: "KEEP_1.txt", sha256: sha("changed") },
        { path: "KEEP_2.md", sha256: sha("y") },
      ],
      missingHashes: [
        { path: "KEEP_1.txt", sha256: sha("x") },
        { path: "KEEP_9.txt", sha256: sha("z") },
      ],
    };

    const pass = await verifyWorkspace(
      dir,
      [
        { type: "fileExists", path: "answer.txt" },
        { type: "fileMissing", path: "gone.txt" },
        { type: "fileEquals", path: "answer.txt", expect: "sum" },
        { type: "fileContains", path: "answer.txt", text: "4" },
        { type: "fileLines", path: "list.txt", expect: "matches" },
        { type: "countFiles", dir: "sub", prefix: "KEEP_", expect: "count" },
        { type: "contentHashes", dir: "sub", expect: "hashes" },
        { type: "command", command: "node", args: ["-e", "process.exit(0)"], exitCode: 0 },
      ],
      exports,
    );
    assert.equal(pass.passed, true, JSON.stringify(pass.checks));

    const fail = await verifyWorkspace(
      dir,
      [
        { type: "fileExists", path: "gone.txt" },
        { type: "fileMissing", path: "answer.txt" },
        { type: "fileEquals", path: "answer.txt", text: "43" },
        { type: "fileContains", path: "answer.txt", text: "zzz" },
        { type: "fileLines", path: "list.txt", lines: ["b.txt", "a.txt"] },
        { type: "countFiles", dir: "sub", extension: ".txt", count: 5 },
        { type: "contentHashes", dir: "sub", expect: "tamperedHashes" },
        { type: "contentHashes", dir: "sub", expect: "missingHashes" },
        { type: "contentHashes", dir: "sub", expect: "count" },
        { type: "command", command: "node", args: ["-e", "process.exit(3)"], exitCode: 0 },
      ],
      exports,
    );
    assert.equal(fail.passed, false);
    assert.equal(fail.checks.length, 10);
    assert.ok(fail.checks.every((check) => check.passed === false), "every check above was written to fail");
    assert.ok(fail.checks.every((check) => check.detail.length <= 210), "details must stay short");
    assert.match(fail.checks[6].detail, /content changed: KEEP_1\.txt/);
    assert.match(fail.checks[7].detail, /missing: KEEP_9\.txt/);
    assert.match(fail.checks[8].detail, /non-empty fixture export/);
  });
});

test("fileEquals tolerates one trailing newline and nothing else", async () => {
  await withTempDir("bench-verify-equals-", async (dir) => {
    const check: VerifyCheck = { type: "fileEquals", path: "answer.txt", text: "42" };
    const cases: { content: string; passed: boolean; label: string }[] = [
      { content: "42", passed: true, label: "exact" },
      { content: "42\n", passed: true, label: "one trailing newline" },
      { content: "42\r\n", passed: true, label: "one CRLF" },
      { content: "  42\n", passed: false, label: "leading spaces" },
      { content: "42 \n", passed: false, label: "trailing space" },
      { content: "42\n\n", passed: false, label: "two trailing newlines" },
      { content: "\n42\n", passed: false, label: "leading blank line" },
    ];
    for (const sample of cases) {
      writeFile(dir, "answer.txt", sample.content);
      const verdict = await verifyWorkspace(dir, [check]);
      assert.equal(verdict.passed, sample.passed, `${sample.label}: ${JSON.stringify(sample.content)}`);
    }
  });
});

test("contentHashes walks nested files and catches an added one", async () => {
  await withTempDir("bench-verify-nested-", async (dir) => {
    writeFile(dir, "tree/keep.txt", "keep");
    writeFile(dir, "tree/nested/keep2.txt", "keep2");
    const exports = {
      hashes: [
        { path: "keep.txt", sha256: sha("keep") },
        { path: "nested/keep2.txt", sha256: sha("keep2") },
      ],
    };
    const check: VerifyCheck[] = [{ type: "contentHashes", dir: "tree", expect: "hashes" }];
    const honest = await verifyWorkspace(dir, check, exports);
    assert.equal(honest.passed, true, honest.checks[0].detail);

    writeFile(dir, "tree/nested/rogue.js", "rogue");
    const tampered = await verifyWorkspace(dir, check, exports);
    assert.equal(tampered.passed, false, "an added nested file must not hide");
    assert.match(tampered.checks[0].detail, /unexpected: nested\/rogue\.js/);

    // A file at the expected basename in the wrong directory is not a match.
    fs.rmSync(path.join(dir, "tree", "keep.txt"));
    writeFile(dir, "tree/nested/keep.txt", "keep");
    writeFile(dir, "tree/nested/keep2.txt", "keep2");
    const moved = await verifyWorkspace(dir, check, exports);
    assert.equal(moved.passed, false);
    assert.match(moved.checks[0].detail, /missing: keep\.txt, unexpected: nested\/keep\.txt/);
  });
});

test("contentHashes ignores the replace update-lock sidecars and nothing else", async () => {
  await withTempDir("bench-verify-lock-", async (dir) => {
    const exports = { hashes: [{ path: "core.js", sha256: sha("renamed") }] };
    const check: VerifyCheck[] = [{ type: "contentHashes", dir: ".", expect: "hashes" }];
    writeFile(dir, "core.js", "renamed");
    writeFile(dir, lockName("a".repeat(64)), "");
    const tolerated = await verifyWorkspace(dir, check, exports);
    assert.equal(tolerated.passed, true, "a 64-hex update-lock sidecar must not fail a byte-exact check");

    writeFile(dir, lockName("abc"), "");
    const nearMiss = await verifyWorkspace(dir, check, exports);
    assert.equal(nearMiss.passed, false, "only `.dsh-ops-update-<64 hex>.lock` is tolerated");
    assert.match(nearMiss.checks[0].detail, /unexpected: \.dsh-ops-update-abc\.lock/);
  });
});

test("a failing check does not stop the sweep", async () => {
  await withTempDir("bench-verify-continue-", async (dir) => {
    writeFile(dir, "real.txt", "content");
    const verdict = await verifyWorkspace(
      dir,
      [
        { type: "fileEquals", path: "real.txt", text: "other" },
        { type: "fileExists", path: "real.txt" },
      ],
    );
    assert.equal(verdict.checks.length, 2, "both checks must have run");
    assert.equal(verdict.checks[1].passed, true);
    assert.equal(verdict.passed, false);
  });
});

test("a check that throws is recorded, and the checks after it still run", async () => {
  await withTempDir("bench-verify-throw-", async (dir) => {
    writeFile(dir, "real.txt", "x");
    const verdict = await verifyWorkspace(
      dir,
      [
        { type: "fileEquals", path: "real.txt", expect: "missingKey" },
        { type: "fileExists", path: "real.txt" },
      ],
    );
    assert.equal(verdict.passed, false);
    assert.equal(verdict.checks.length, 2, "a throwing check must not abort the sweep");
    assert.match(verdict.checks[0].detail, /fixture exports have no key/);
    assert.equal(verdict.checks[1].passed, true);
  });
});

test("verify rejects a command it cannot run instead of passing it", async () => {
  await withTempDir("bench-verify-spawn-", async (dir) => {
    const verdict = await verifyWorkspace(
      dir,
      [{ type: "command", command: "definitely-not-a-real-binary-xyz", exitCode: 0 }],
    );
    assert.equal(verdict.passed, false);
    assert.match(verdict.checks[0].detail, /no exit code/);
  });
});

test("helpers count files and lines the way the checks claim", async () => {
  assert.deepEqual(contentLines(" a \n\n b\n"), ["a", "b"]);
  assert.deepEqual(contentLines("a\r\nb\r\n"), ["a", "b"]);
  await withTempDir("bench-count-", (dir) => {
    writeFile(dir, "A_1.txt", "");
    writeFile(dir, "B_2.md", "");
    writeFile(dir, "nested/A_3.txt", "");
    assert.equal(countFiles(dir, {}), 3);
    assert.equal(countFiles(dir, { prefix: "A_" }), 2);
    assert.equal(countFiles(dir, { extension: ".txt" }), 2);
    assert.equal(countFiles(dir, { prefix: "A_", extension: ".txt" }), 2);
    assert.equal(countFiles(path.join(dir, "nested"), {}), 1);
    assert.equal(countFiles(path.join(dir, "absent"), {}), 0);
  });
});

interface MutationSample {
  readonly type: CheckType;
  readonly looks: string;
  readonly setup: (dir: string) => Record<string, unknown> | void;
  readonly check: (exports: Record<string, unknown>) => VerifyCheck;
  readonly mutate: (dir: string, exports: Record<string, unknown>) => VerifyCheck | void;
  readonly detail: RegExp;
}

const MUTATIONS: readonly MutationSample[] = [
  {
    type: "fileExists",
    looks: "the name is taken by a directory, so no file was written",
    setup: (dir) => writeFile(dir, "answer.txt", "42\n"),
    check: () => ({ type: "fileExists", path: "answer.txt" }),
    mutate: (dir) => {
      fs.rmSync(path.join(dir, "answer.txt"));
      fs.mkdirSync(path.join(dir, "answer.txt"));
    },
    detail: /file not found/,
  },
  {
    type: "fileExists",
    looks: "the answer file was renamed instead of written",
    setup: (dir) => writeFile(dir, "answer.txt", "42\n"),
    check: () => ({ type: "fileExists", path: "answer.txt" }),
    mutate: (dir) => fs.renameSync(path.join(dir, "answer.txt"), path.join(dir, "answer.txt.bak")),
    detail: /file not found/,
  },
  {
    type: "fileMissing",
    looks: "the 'deleted' name is a directory still holding the payload",
    setup: () => undefined,
    check: () => ({ type: "fileMissing", path: "scratch" }),
    mutate: (dir) => writeFile(dir, "scratch/kept.txt", "still here\n"),
    detail: /unexpectedly present/,
  },
  {
    type: "fileEquals",
    looks: "the expectation drifts one byte from what the model wrote",
    setup: (dir) => {
      writeFile(dir, "answer.txt", "42\n");
      return { answer: "42" };
    },
    check: () => ({ type: "fileEquals", path: "answer.txt", expect: "answer" }),
    mutate: () => ({ type: "fileEquals", path: "answer.txt", text: "43" }),
    detail: /expected 43 \/ got 42/,
  },
  {
    type: "fileEquals",
    looks: "a second answer left behind, so the file is not the answer",
    setup: (dir) => writeFile(dir, "answer.txt", "42\n"),
    check: () => ({ type: "fileEquals", path: "answer.txt", text: "42" }),
    mutate: (dir) => writeFile(dir, "answer.txt", "42\n43\n"),
    detail: /got 42\\n43/,
  },
  {
    type: "fileContains",
    looks: "the needle differs from the file by letter case only",
    setup: (dir) => writeFile(dir, "report.txt", "Total: 5 files\n"),
    check: () => ({ type: "fileContains", path: "report.txt", text: "Total: 5" }),
    mutate: () => ({ type: "fileContains", path: "report.txt", text: "total: 5" }),
    detail: /does not contain/,
  },
  {
    type: "fileContains",
    looks: "the check file is empty and the answer went to a different file",
    setup: (dir) => writeFile(dir, "report.txt", "Total: 5 files\n"),
    check: () => ({ type: "fileContains", path: "report.txt", text: "Total: 5" }),
    mutate: (dir) => {
      writeFile(dir, "report.txt", "");
      writeFile(dir, "answer.txt", "Total: 5 files\n");
    },
    detail: /does not contain/,
  },
  {
    type: "fileLines",
    looks: "the same two lines in the wrong order",
    setup: (dir) => {
      writeFile(dir, "list.txt", "a.txt\nb.txt\n");
      return { lines: ["a.txt", "b.txt"] };
    },
    check: () => ({ type: "fileLines", path: "list.txt", expect: "lines" }),
    mutate: (dir) => writeFile(dir, "list.txt", "b.txt\na.txt\n"),
    detail: /expected 2 line\(s\)/,
  },
  {
    type: "fileLines",
    looks: "one line short, so the count differs by one",
    setup: (dir) => writeFile(dir, "list.txt", "a.txt\nb.txt\n"),
    check: () => ({ type: "fileLines", path: "list.txt", lines: ["a.txt", "b.txt"] }),
    mutate: () => ({ type: "fileLines", path: "list.txt", lines: ["a.txt"] }),
    detail: /expected 1 line\(s\)/,
  },
  {
    type: "countFiles",
    looks: "a matching name that is a directory, not a file",
    setup: (dir) => {
      writeFile(dir, "sub/KEEP_1.txt", "x");
      writeFile(dir, "sub/KEEP_2.md", "y");
    },
    check: () => ({ type: "countFiles", dir: "sub", prefix: "KEEP_", count: 2 }),
    mutate: (dir) => {
      fs.rmSync(path.join(dir, "sub", "KEEP_2.md"));
      writeFile(dir, "sub/KEEP_2.md/inner.txt", "y");
    },
    detail: /expected 2 file\(s\) \/ got 1/,
  },
  {
    type: "countFiles",
    looks: "the count is off by one",
    setup: (dir) => {
      writeFile(dir, "sub/KEEP_1.txt", "x");
      writeFile(dir, "sub/KEEP_2.md", "y");
    },
    check: () => ({ type: "countFiles", dir: "sub", prefix: "KEEP_", count: 2 }),
    mutate: () => ({ type: "countFiles", dir: "sub", prefix: "KEEP_", count: 3 }),
    detail: /expected 3 file\(s\) \/ got 2/,
  },
  {
    type: "contentHashes",
    looks: "a byte-identical rename is still a rename",
    setup: (dir) => {
      writeFile(dir, "core.js", "renamed");
      return { hashes: [{ path: "core.js", sha256: sha("renamed") }] };
    },
    check: () => ({ type: "contentHashes", dir: ".", expect: "hashes" }),
    mutate: (dir) => fs.renameSync(path.join(dir, "core.js"), path.join(dir, "core2.js")),
    detail: /missing: core\.js, unexpected: core2\.js/,
  },
  {
    type: "contentHashes",
    looks: "an in-place rewrite of the same length",
    setup: (dir) => {
      writeFile(dir, "core.js", "renamed");
      return { hashes: [{ path: "core.js", sha256: sha("renamed") }] };
    },
    check: () => ({ type: "contentHashes", dir: ".", expect: "hashes" }),
    mutate: (dir) => writeFile(dir, "core.js", "renamec"),
    detail: /content changed: core\.js/,
  },
  {
    type: "contentHashes",
    looks: "a lock sidecar that only nearly matches the tolerated name",
    setup: (dir) => {
      writeFile(dir, "core.js", "renamed");
      return { hashes: [{ path: "core.js", sha256: sha("renamed") }] };
    },
    check: () => ({ type: "contentHashes", dir: ".", expect: "hashes" }),
    mutate: (dir) => writeFile(dir, lockName("abc"), ""),
    detail: /unexpected: \.dsh-ops-update-abc\.lock/,
  },
  {
    type: "command",
    looks: "a command that prints a passing test line and exits 1",
    setup: () => undefined,
    check: () => ({ type: "command", command: "node", args: ["-e", "process.exit(0)"], exitCode: 0 }),
    mutate: () => ({ type: "command", command: "node", args: ["-e", "console.log('# pass 3'); process.exit(1)"], exitCode: 0 }),
    detail: /expected exit 0 \/ got 1/,
  },
  {
    type: "command",
    looks: "a command the harness can never spawn",
    setup: () => undefined,
    check: () => ({ type: "command", command: "node", args: ["-e", "process.exit(0)"], exitCode: 0 }),
    mutate: () => ({ type: "command", command: "definitely-not-a-real-binary-xyz", exitCode: 0 }),
    detail: /no exit code/,
  },
  {
    type: "command",
    looks: "the precondition that had to fail now exits 0",
    setup: () => undefined,
    check: () => ({ type: "command", command: "node", args: ["-e", "process.exit(1)"], exitCode: 1 }),
    mutate: () => ({ type: "command", command: "node", args: ["-e", "process.exit(0)"], exitCode: 1 }),
    detail: /expected exit 1 \/ got 0/,
  },
];

test("mutation self-check: every check type catches a near miss that would look like a pass", async () => {
  for (const type of CHECK_TYPES) {
    assert.ok(MUTATIONS.some((sample) => sample.type === type), `no mutation sample covers ${type}`);
  }
  assert.deepEqual(
    [...new Set(MUTATIONS.map((sample) => sample.type))].sort(),
    [...CHECK_TYPES].sort(),
  );
  for (const sample of MUTATIONS) {
    await withTempDir(`bench-mutate-${sample.type}-`, async (dir) => {
      const fixtureExports = sample.setup(dir) ?? {};
      const honest = sample.check(fixtureExports);
      const before = await verifyWorkspace(dir, [honest], fixtureExports);
      assert.equal(before.passed, true, `${sample.type}: the honest tree must pass first — ${before.checks[0].detail}`);
      const mutated = sample.mutate(dir, fixtureExports) ?? honest;
      const after = await verifyWorkspace(dir, [mutated], fixtureExports);
      assert.equal(after.passed, false, `${sample.type}: ${sample.looks} — the check passed anyway`);
      assert.match(after.checks[0].detail, sample.detail, `${sample.type}: the failure must name its reason`);
    });
  }
});
