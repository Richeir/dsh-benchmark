/**
 * The fixture registry. Only generators used by a shipped task are registered;
 * an unreferenced family is not ported.
 */
import type { Fixture, FixtureBuilder } from "../types.ts";
import { largeCsv } from "./csv.ts";
import { deepModule } from "./deep.ts";
import { noisySuite } from "./log.ts";
import { gatePipeline } from "./repair.ts";
import { symbolTree } from "./symbol.ts";
import { configTree } from "./tree.ts";

export const GENERATORS = {
  largeCsv,
  configTree,
  deepModule,
  symbolTree,
  noisySuite,
  gatePipeline,
} as const satisfies Record<string, FixtureBuilder>;

/** Run a generator by name. */
export function generate(name: string, params: Record<string, unknown> = {}): Fixture<Record<string, unknown>> {
  const builder = (GENERATORS as Record<string, FixtureBuilder>)[name];
  if (!builder) {
    throw new Error(
      `unknown fixture generator "${name}" (known: ${Object.keys(GENERATORS).sort().join(", ")})`,
    );
  }
  const fixture = builder(params);
  if (!Array.isArray(fixture?.files)) throw new Error(`generator "${name}" returned no file list`);
  if (fixture.files.some((file) => typeof file?.path !== "string" || typeof file?.content !== "string")) {
    throw new Error(`generator "${name}" returned a file entry without string path/content`);
  }
  return { files: fixture.files, exports: fixture.exports as Record<string, unknown> };
}

export { deriveLargeCsv, largeCsv } from "./csv.ts";
export { deepModule, deriveDeepModule } from "./deep.ts";
export { noisySuite, deriveNoisySuite } from "./log.ts";
export { gatePipeline } from "./repair.ts";
export { deriveSymbolTree, symbolTree } from "./symbol.ts";
export { configTree, deriveConfigTree } from "./tree.ts";
export { drawIndices, hexRun, mulberry32, pad, pick, randInt, WORDS } from "./internal.ts";
export type { LargeCsvExports } from "./csv.ts";
export type { DeepModuleExports } from "./deep.ts";
export type { NoisySuiteExports } from "./log.ts";
export type { GatePipelineExports } from "./repair.ts";
export type { SymbolTreeExports, SymbolTreeHash } from "./symbol.ts";
export type { ConfigTreeExports } from "./tree.ts";
