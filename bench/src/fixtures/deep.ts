import type { Fixture, FixtureFile } from "../types.ts";
import { hexRun, mulberry32, pick, randInt, readInteger, readString, WORDS } from "./internal.ts";

export interface DeepModuleExports {
  readonly answer: string;
  readonly value: number;
  readonly stale: number;
  readonly legacy: number;
  readonly fnName: string;
  readonly env: string;
  readonly tableName: string;
  readonly lines: number;
}

/**
 * One long source file whose answer needs two distant ranges: a lookup table in
 * the middle and the function that reads it at the very end. A stale comment and
 * a superseded table carry wrong numbers, so a single grep still leaves a
 * decision to make.
 */
export function deepModule(params: Record<string, unknown> = {}): Fixture<DeepModuleExports> {
  const seed = readInteger(params, "seed", 23);
  const lines = Math.max(400, readInteger(params, "lines", 4200));
  const env = readString(params, "env", "staging");
  const fnName = readString(params, "fnName", "auditLimit");
  const tableName = "LIMIT_TABLE";
  const legacyTable = "LEGACY_LIMIT_TABLE";
  const envs = ["dev", "staging", "prod"];
  const next = mulberry32(seed);

  const values: Record<string, number> = {
    dev: randInt(next, 10, 90),
    staging: randInt(next, 100, 190),
    prod: randInt(next, 200, 290),
  };
  const legacy: Record<string, number> = {
    dev: values.dev + 1,
    staging: values.staging + 1,
    prod: values.prod + 1,
  };
  const stale = values[env] + 7;

  const tableAt = Math.floor(lines * 0.55);
  const fnAt = lines - 12;
  const body: (string | null)[] = [];
  for (let line = 0; line < lines; line += 1) body.push(null);

  const renderTable = (name: string, table: Record<string, number>): string[] => [
    `const ${name} = Object.freeze({`,
    ...envs.map((envName) => `  ${envName}: ${table[envName]},`),
    "})",
  ];
  const put = (at: number, block: string[]): void => {
    for (let offset = 0; offset < block.length; offset += 1) {
      if (at + offset >= body.length) throw new Error(`${tableName}: block overflows the file`);
      body[at + offset] = block[offset];
    }
  };

  // Every filler line is a complete statement, so the generated module is valid
  // JavaScript a model can actually run if it wants to.
  const filler = (): string => {
    const kind = randInt(next, 0, 3);
    const ident = `${pick(next, WORDS)}_${hexRun(next, 4).toLowerCase()}`;
    if (kind === 0) return `// ${ident} ${pick(next, WORDS)} ${pick(next, WORDS)}`;
    if (kind === 1) return `export function ${ident}(input) { return input ${pick(next, ["+", "-", "*"])} ${randInt(next, 1, 99)} }`;
    if (kind === 2) return `export const ${ident} = (input) => input.length ${pick(next, [">=", "<=", "==="])} ${randInt(next, 0, 9)}`;
    return `const ${ident} = ${randInt(next, 1, 9999)}`;
  };

  for (let line = 0; line < lines; line += 1) {
    if (body[line] === null) body[line] = filler();
  }
  put(0, ["// src/pipeline.js — generated module", "// Mechanical filler only: the interesting parts are marked.", ""]);
  put(4, [
    `// Historical note: ${env} used to allow ${stale} concurrent uploads per`,
    "// account. The number below is the one that is actually read at start-up.",
  ]);
  put(tableAt, [
    `// Superseded by ${tableName}; kept because the migration tool still reads it.`,
    ...renderTable(legacyTable, legacy),
    "",
    `// The table ${fnName}() reads.`,
    ...renderTable(tableName, values),
  ]);
  put(fnAt, [
    "/**",
    " * The per-account upload limit for one environment.",
    " * @param {string} environment - dev, staging or prod.",
    " * @returns {number} the limit, or undefined for an unknown environment.",
    " */",
    `export function ${fnName}(environment) {`,
    `  return ${tableName}[environment]`,
    "}",
    "",
  ]);

  const content = `${body.join("\n")}\n`;
  const value = values[env];
  if (content.split(`const ${tableName} = Object.freeze({`).length !== 2) {
    throw new Error(`${tableName} must be defined exactly once`);
  }
  if (!content.includes(`export function ${fnName}(environment) {\n  return ${tableName}[environment]`)) {
    throw new Error(`${fnName} must read ${tableName}`);
  }
  if (!content.includes(`  ${env}: ${value},\n`)) throw new Error(`the live table is missing ${env}`);
  if (new Set([value, legacy[env], stale]).size !== 3) throw new Error("the answer and both decoys must differ");

  const files: FixtureFile[] = [{ path: "src/pipeline.js", content }];
  return {
    files,
    exports: { answer: String(value), value, stale, legacy: legacy[env], fnName, env, tableName, lines: body.length },
  };
}

/** Recompute `deepModule`'s answer and both decoys from the module's bytes. */
export function deriveDeepModule(files: readonly FixtureFile[], spec: { env: string }): DeepModuleExports {
  const content = files.find((file) => file.path === "src/pipeline.js")?.content ?? "";
  const lines = content.replace(/\n$/, "").split("\n");
  const table = (name: string): Record<string, number> => {
    const values: Record<string, number> = {};
    const at = lines.indexOf(`const ${name} = Object.freeze({`);
    for (let index = at + 1; index < lines.length && lines[index] !== "})"; index += 1) {
      const match = /^  (\w+): (\d+),$/.exec(lines[index]);
      if (match) values[match[1]] = Number(match[2]);
    }
    return values;
  };
  const value = table("LIMIT_TABLE")[spec.env];
  return {
    answer: String(value),
    value,
    stale: Number(/Historical note: \w+ used to allow (\d+) concurrent uploads/.exec(content)?.[1]),
    legacy: table("LEGACY_LIMIT_TABLE")[spec.env],
    fnName: /^export function (\w+)\(environment\) \{$/m.exec(content)?.[1] ?? "",
    env: spec.env,
    tableName: "LIMIT_TABLE",
    lines: lines.length,
  };
}
