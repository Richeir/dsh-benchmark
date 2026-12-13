/**
 * The benchmark vocabulary: fixtures, task files, check descriptors and verdicts.
 *
 * Task files are JSON because they are edited by hand; everything else in this
 * package is TypeScript. The types here are the contract the loader validates
 * and the verifier executes.
 */

export const CHECK_TYPES = [
  "fileExists",
  "fileMissing",
  "fileEquals",
  "fileContains",
  "fileLines",
  "countFiles",
  "contentHashes",
  "command",
] as const;

export type CheckType = (typeof CHECK_TYPES)[number];

/** One file a fixture writes into a benchmark workspace. */
export interface FixtureFile {
  readonly path: string;
  readonly content: string;
}

/** What a fixture builder returns: the files plus the values checks compare against. */
export interface Fixture<TExports extends object = Record<string, unknown>> {
  readonly files: FixtureFile[];
  readonly exports: TExports;
}

export type FixtureBuilder = (params: Record<string, unknown>) => Fixture<object>;

/** One verification step; which fields are required depends on `type`. */
export interface VerifyCheck {
  readonly type: CheckType;
  readonly path?: string;
  readonly dir?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly exitCode?: number;
  /** `countFiles`: basename filters. */
  readonly prefix?: string;
  readonly suffix?: string;
  readonly extension?: string;
  /** At most one expectation: a fixture export key, or a literal. */
  readonly expect?: string;
  readonly text?: string;
  readonly lines?: readonly string[];
  readonly count?: number;
}

export interface TaskFixture {
  readonly generator: string;
  readonly params: Record<string, unknown>;
}

/** A validated task. `repeat` and `timeoutMs` are always materialized. */
export interface Task {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly fixture: TaskFixture;
  readonly verify: readonly VerifyCheck[];
  readonly repeat: number;
  readonly timeoutMs: number;
}

export interface CheckResult {
  type: string;
  path?: string;
  passed: boolean;
  detail: string;
}

export interface VerifyResult {
  readonly passed: boolean;
  readonly checks: CheckResult[];
}

export interface VerifyOptions {
  /** Defaults to `process.execPath`; tests override it to pin a node binary. */
  readonly execPath?: string;
  /** Defaults to 120 s. */
  readonly commandTimeoutMs?: number;
}
