/**
 * The fixture gate: deterministic bytes, computed expectations, the seeded
 * decoys, and the migration hashes that prove this port still produces exactly
 * the corpus it replaced.
 */
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import test from "node:test";

import {
  configTree,
  deepModule,
  deriveConfigTree,
  deriveDeepModule,
  deriveLargeCsv,
  deriveNoisySuite,
  deriveSymbolTree,
  gatePipeline,
  generate,
  GENERATORS,
  largeCsv,
  mulberry32,
  noisySuite,
  symbolTree,
} from "../src/fixtures/index.ts";
import { fingerprintFiles } from "../src/hash.ts";
import { normalizeRelative } from "../src/paths.ts";
import { loadTasks } from "../src/tasks.ts";
import { withTempDir, writeFiles } from "./helpers.ts";

/** Cheap parameters with the same shapes as the shipped corpus. */
const SMALL: Record<string, Record<string, unknown>> = {
  largeCsv: { seed: 7, rows: 200, targetRegion: "EU", regions: ["EU", "US", "APAC", "LATAM"] },
  configTree: { seed: 21, packages: 3, env: "production" },
  deepModule: { seed: 23, lines: 400, env: "staging" },
  symbolTree: { seed: 31, files: 6 },
  noisySuite: { seed: 29, tests: 200 },
  gatePipeline: { seed: 53, gates: 4, probes: 3, linesPerGate: 4 },
};

const ALL_GENERATORS = ["configTree", "deepModule", "gatePipeline", "largeCsv", "noisySuite", "symbolTree"];

/** The exact hashes the dsh-ops corpus produced for the six shipped tasks. */
const MIGRATION_HASHES: Record<string, string> = {
  "api-rename": "2870df6a5c44f049b9ed81e74f378f9943990bf72df9b423f47b61dc9514749d",
  "big-file-paging": "2d857429d50e01357b299faa9dcf6f21892a12b4d4e57fb30362d46b9b951bb3",
  "config-hunt": "b708648e0c08c139958db6a7140b0fbfdeaa5e33e566c9cbebc9d34e293719f9",
  "csv-sum": "c7e38646668a4fe0fd1e318025ddf1b4e423b2359316e15dde64974da03b4a95",
  "gate-repair-loop": "b444bf5300a4bc1f3711e3969c00f5aa79b8549a024382dd8206f0d9723adb3e",
  "noisy-test-triage": "768d5b183526134f813655a9bdaf9a149e7868d9a8d0729574163ae7b81609a9",
};

test("the PRNG is deterministic and in range", () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const values: number[] = [];
  for (let i = 0; i < 500; i += 1) {
    const value = a();
    values.push(value);
    assert.equal(value, b());
    assert.ok(value >= 0 && value < 1, `value ${value} out of range`);
  }
  assert.notEqual(mulberry32(43)(), values[0], "a different seed must produce a different stream");
});

test("every generator is byte-stable for one seed", () => {
  for (const [name, params] of Object.entries(SMALL)) {
    assert.deepEqual(generate(name, params), generate(name, params), `${name} changed between two runs`);
    assert.ok(generate(name, params).files.length > 0, `${name} produced no files`);
  }
});

test("generated paths are POSIX-relative and never escape the workspace", () => {
  for (const [name, params] of Object.entries(SMALL)) {
    for (const file of generate(name, params).files) {
      assert.doesNotThrow(() => normalizeRelative(file.path, `${name} path`));
      assert.ok(!file.path.includes("\\"), `${name}: backslash in ${file.path}`);
      assert.ok(!file.path.includes(".."), `${name}: escaping path ${file.path}`);
    }
  }
});

test("the migrated corpus still produces the exact dsh-ops bytes", () => {
  for (const task of loadTasks()) {
    const fixture = generate(task.fixture.generator, task.fixture.params);
    assert.equal(
      fingerprintFiles(fixture.files),
      MIGRATION_HASHES[task.id],
      `${task.id}: fixture bytes drifted from the corpus it was ported from`,
    );
  }
});

test("largeCsv exports the sum recomputed from its own bytes", () => {
  const fixture = largeCsv(SMALL.largeCsv);
  const exports = fixture.exports;
  const lines = fixture.files[0].content.trim().split("\n");
  assert.equal(lines[0], "id,region,amount");
  assert.equal(lines.length - 1, SMALL.largeCsv.rows);
  assert.deepEqual(deriveLargeCsv(fixture.files, exports.targetRegion), exports);
  assert.ok(exports.hits > 0, "a fixture nobody matches is not a test");
});

test("configTree separates the winning layer from every look-alike", () => {
  const fixture = configTree(SMALL.configTree);
  const exports = fixture.exports;
  const read = (name: string): string => fixture.files.find((file) => file.path === name)?.content ?? "";
  const layers = Object.values(exports.layers);
  assert.equal(new Set(layers).size, layers.length, "every layer must carry a different number");
  assert.deepEqual(deriveConfigTree(fixture.files, { key: exports.key, env: exports.env }), exports);
  assert.match(
    read("README.md"),
    /config\/defaults\.json[\s\S]*config\/production\.json[\s\S]*config\/production\.local\.json/,
  );
  assert.ok(fixture.files.some((file) => file.path.startsWith("packages/") && file.path.endsWith("config.json")));
  assert.throws(
    () => deriveConfigTree(configTree({ seed: 21, packages: 0 }).files, { key: exports.key, env: exports.env }),
    /cannot be derived/,
  );
});

test("deepModule puts the table and the function far apart, with wrong decoys", () => {
  const fixture = deepModule(SMALL.deepModule);
  const exports = fixture.exports;
  const lines = fixture.files[0].content.replace(/\n$/, "").split("\n");
  assert.equal(lines.length, exports.lines);
  const tableAt = lines.findIndex((line) => line.startsWith(`const ${exports.tableName} =`));
  const fnAt = lines.findIndex((line) => line.startsWith(`export function ${exports.fnName}(`));
  assert.ok(tableAt > lines.length * 0.4 && tableAt < lines.length * 0.7, `table at ${tableAt}`);
  assert.ok(fnAt > lines.length - 20, `function at ${fnAt}`);
  assert.ok(fnAt - tableAt > lines.length / 3, "the two ranges must be genuinely distant");
  assert.deepEqual(deriveDeepModule(fixture.files, { env: exports.env }), exports);
  assert.notEqual(exports.value, exports.stale);
  assert.notEqual(exports.value, exports.legacy);
});

test("noisySuite fails once, names it uniquely, and exits non-zero", async () => {
  const fixture = noisySuite(SMALL.noisySuite);
  const exports = fixture.exports;
  const runner = fixture.files.find((file) => file.path === "runner.js")?.content ?? "";
  assert.equal(runner.split("`not ok ").length, 2, "the runner must print exactly one not-ok line");
  assert.equal(exports.runnerSource, runner, "runnerSource must be the shipped runner.js");
  assert.deepEqual(deriveNoisySuite(fixture.files), exports);
  await withTempDir("bench-fixtures-noisy-", (dir) => {
    writeFiles(dir, fixture.files);
    const outcome = spawnSync(process.execPath, ["runner.js"], {
      cwd: dir,
      stdio: "ignore",
      timeout: 60_000,
    });
    assert.equal(outcome.status, 1, "the generated suite must exit non-zero");
  });
});

test("symbolTree renames one symbol and leaves its look-alikes alone", () => {
  const fixture = symbolTree(SMALL.symbolTree);
  const exports = fixture.exports;
  const broken = new Map(
    fixture.files.filter((file) => file.path.startsWith("src/")).map((file) => [file.path, file.content]),
  );
  const fixed = new Map(exports.fixedFiles.map((file) => [file.path, file.content]));
  assert.equal(broken.size, fixed.size);
  const coreAfter = fixed.get("src/core.js") ?? "";
  assert.ok((broken.get("src/core.js") ?? "").includes(`export function ${exports.from}(`));
  assert.equal(coreAfter.includes(`export function ${exports.from}(`), false, "the old definition must be gone");
  assert.ok(coreAfter.includes(`export function ${exports.to}(`));
  for (const lookAlike of [`${exports.from}Legacy`, `${exports.from}Async`]) {
    assert.ok(coreAfter.includes(`export function ${lookAlike}(`), `${lookAlike} must survive`);
  }
  assert.ok(coreAfter.includes(`Promise.resolve(${exports.to}(raw))`), "a call site inside a look-alike must be renamed");
  const untouched = [...broken.keys()].filter((name) => broken.get(name) === fixed.get(name));
  assert.ok(untouched.length > 0, "at least one file must not mention the symbol");
  for (const name of untouched) assert.ok(!(broken.get(name) ?? "").includes(`${exports.from}(`));

  assert.deepEqual(deriveSymbolTree(fixture.files, { from: exports.from, to: exports.to }), {
    final: exports.final,
    fixedFiles: exports.fixedFiles,
    files: exports.files,
  });
  const alt = symbolTree({ seed: 32, files: 5, from: "loadThing", to: "fetchThing" });
  const altExports = alt.exports;
  assert.deepEqual(
    deriveSymbolTree(alt.files, { from: altExports.from, to: altExports.to }).fixedFiles,
    altExports.fixedFiles,
  );
  assert.ok(fixture.files.some((file) => file.path === "check.mjs"), "the smoke check must ship");
  assert.equal(
    fixture.files.find((file) => file.path === "check.mjs")?.content,
    exports.checkSource,
    "checkSource must be the shipped check.mjs",
  );
  for (const entry of exports.final) assert.ok(!entry.path.startsWith("src/"), "hash paths are relative to src/");
  assert.throws(() => symbolTree({ seed: 31, files: 3 }), /at least one file must be unaffected/);
});

test("gatePipeline breaks exactly one constant per stage and its repairs green the gate", async () => {
  const fixture = gatePipeline(SMALL.gatePipeline);
  const exports = fixture.exports;
  const broken = new Map(fixture.files.map((file) => [file.path, file.content]));
  assert.equal(exports.fixes.length, exports.gates, "every stage needs a repair");
  for (const fix of exports.fixes) {
    const before = (broken.get(fix.path) ?? "").split("\n");
    const after = fix.content.split("\n");
    assert.equal(before.length, after.length, `${fix.path}: a repair may not change the shape`);
    assert.equal(before.filter((line, at) => line !== after[at]).length, 1, `${fix.path}: exactly one line may differ`);
  }
  assert.ok(!exports.probes.includes(7), "the chain seed must not be one of the probes");
  assert.equal(
    fixture.files.find((file) => file.path === "check.js")?.content,
    exports.checkSource,
    "checkSource must be the shipped check.js",
  );
  assert.equal(
    fixture.files.find((file) => file.path === "package.json")?.content,
    exports.manifestSource,
    "manifestSource must be the shipped package.json",
  );

  await withTempDir("bench-fixtures-gate-", (dir) => {
    writeFiles(dir, fixture.files);
    const runGate = (): SpawnSyncReturns<string> =>
      spawnSync(process.execPath, ["check.js"], { cwd: dir, encoding: "utf8", timeout: 120_000 });
    const untouched = runGate();
    assert.equal(untouched.status, 1, "the gate must fail before any repair");
    assert.match(String(untouched.stdout), /not ok 1 - gate_0/, "the gate must stop at the first stage");
    writeFiles(dir, exports.fixes);
    const repaired = runGate();
    assert.equal(repaired.status, 0, `the repaired gate must pass: ${String(repaired.stdout).slice(-400)}`);
    assert.ok(String(repaired.stdout).includes(`# final value ${exports.answer}`));
  });
});

test("generate rejects an unknown generator by name", () => {
  assert.throws(() => generate("nope", {}), /unknown fixture generator/);
  assert.deepEqual(Object.keys(GENERATORS).sort(), ALL_GENERATORS);
  assert.deepEqual(Object.keys(SMALL).sort(), ALL_GENERATORS, "the small-parameter table must cover every generator");
});
