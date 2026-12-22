import { createHash } from "node:crypto";
import type { Fixture, FixtureFile } from "../types.ts";
import { mulberry32, pad, pick, readInteger, readString } from "./internal.ts";

export interface SymbolTreeHash {
  /** Path relative to the checked directory (`src`): `core.js`, `reader_000.js`, ... */
  readonly path: string;
  readonly sha256: string;
}

export interface SymbolTreeExports {
  readonly final: readonly SymbolTreeHash[];
  readonly fixedFiles: readonly FixtureFile[];
  readonly checkSource: string;
  readonly from: string;
  readonly to: string;
  readonly files: number;
}

/**
 * One exported function used from many files, with two look-alike exports that
 * must survive the rename untouched (`…Legacy` and `…Async` share the prefix).
 * The verdict is the byte-exact final content of every file in `src/`, so both a
 * rename that catches a look-alike and one that misses a call site fail.
 */
export function symbolTree(params: Record<string, unknown> = {}): Fixture<SymbolTreeExports> {
  const seed = readInteger(params, "seed", 31);
  const fileCount = Math.max(3, readInteger(params, "files", 40));
  const from = readString(params, "from", "parsePayload");
  const to = readString(params, "to", "decodePayload");
  if (from === to) throw new Error("from and to must differ");
  const legacy = `${from}Legacy`;
  const asyncName = `${from}Async`;
  const next = mulberry32(seed);

  const core = (renamed: boolean): string => `// core: payload decoding
export function ${renamed ? to : from}(raw) {
  if (typeof raw !== 'string') {
    return []
  }
  return raw.split(',').map((part) => part.trim()).filter((part) => part !== '')
}

export function ${legacy}(raw) {
  return String(raw).split(',')
}

export function ${asyncName}(raw) {
  return Promise.resolve(${renamed ? to : from}(raw))
}
`;

  interface Module {
    readonly path: string;
    readonly render: (renamed: boolean) => string;
    readonly touched: boolean;
  }

  const modules: Module[] = [];
  for (let index = 0; index < fileCount; index += 1) {
    const kind = index % 5;
    const name = `${pick(next, ["reader", "writer", "mapper", "sorter", "joiner"])}_${pad(index, 3)}`;
    const body = kind === 4
      ? (_call: string): string => `  return ${legacy}(input).length`
      : (call: string): string => `  return { parts: ${call}(input), legacy: ${legacy}(input).length }`;
    modules.push({
      path: `src/${name}.js`,
      render: (renamed: boolean): string => {
        const call = renamed ? to : from;
        const imports = kind === 4
          ? `import { ${legacy} } from './core.js'`
          : `import { ${call}, ${legacy} } from './core.js'`;
        return `${imports}

export function ${name}(input) {
${body(call)}
}
`;
      },
      touched: kind !== 4,
    });
  }

  const broken: Record<string, string> = { "src/core.js": core(false) };
  const fixed: Record<string, string> = { "src/core.js": core(true) };
  for (const module of modules) {
    broken[module.path] = module.render(false);
    fixed[module.path] = module.render(true);
  }

  if (!broken["src/core.js"].includes(legacy) || !broken["src/core.js"].includes(asyncName)) {
    throw new Error("the look-alike exports must exist");
  }
  const untouched = Object.keys(broken).filter((file) => broken[file] === fixed[file]);
  if (untouched.length < 1) throw new Error("at least one file must be unaffected by the rename");
  for (const file of modules.filter((module) => module.touched).map((module) => module.path)) {
    if (broken[file] === fixed[file]) throw new Error(`the rename must change ${file}`);
  }
  if (fixed["src/core.js"].includes(`export function ${from}(`)) {
    throw new Error("the renamed definition must be gone");
  }

  const final: SymbolTreeHash[] = Object.keys(fixed).sort().map((file) => ({
    path: file.startsWith("src/") ? file.slice("src/".length) : file,
    sha256: createHash("sha256").update(fixed[file], "utf8").digest("hex"),
  }));
  const checkSource = `import assert from 'node:assert/strict'
import { ${to} } from './src/core.js'

assert.deepEqual(${to}(' a, b ,c '), ['a', 'b', 'c'])
assert.deepEqual(${to}(''), [])
assert.deepEqual(${to}(null), [])
console.log('ok')
`;

  const files: FixtureFile[] = [
    ...Object.keys(broken).map((file) => ({ path: file, content: broken[file] })),
    { path: "check.mjs", content: checkSource },
  ];
  return {
    files,
    exports: {
      final,
      fixedFiles: Object.keys(fixed).sort().map((file) => ({ path: file, content: fixed[file] })),
      checkSource,
      from,
      to,
      files: fileCount,
    },
  };
}

/** Recompute `symbolTree`'s expected tree by renaming `from` -> `to` on word boundaries. */
export function deriveSymbolTree(
  files: readonly FixtureFile[],
  spec: { from: string; to: string },
): { final: readonly SymbolTreeHash[]; fixedFiles: readonly FixtureFile[]; files: number } {
  const pattern = new RegExp(`\\b${spec.from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
  const fixedFiles = files
    .filter((file) => file.path.startsWith("src/"))
    .map((file) => ({ path: file.path, content: file.content.replace(pattern, spec.to) }))
    .sort((left, right) => (left.path < right.path ? -1 : 1));
  const final = fixedFiles.map((file) => ({
    path: file.path.startsWith("src/") ? file.path.slice("src/".length) : file.path,
    sha256: createHash("sha256").update(file.content, "utf8").digest("hex"),
  }));
  return { final, fixedFiles, files: fixedFiles.length - 1 };
}
