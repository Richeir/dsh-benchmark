import type { Fixture, FixtureFile } from "../types.ts";
import { hexRun, mulberry32, pick, readInteger, WORDS } from "./internal.ts";

export interface NoisySuiteExports {
  readonly failingName: string;
  readonly failingIndex: number;
  readonly tests: number;
  readonly runnerSource: string;
}

/**
 * A test runner that prints thousands of passing lines, one failure, and exits
 * non-zero. The failing test's name is unique across the suite, and it is the
 * only `not ok` line, so the answer is exact and a guess cannot pass.
 */
export function noisySuite(params: Record<string, unknown> = {}): Fixture<NoisySuiteExports> {
  const seed = readInteger(params, "seed", 29);
  const tests = Math.max(200, readInteger(params, "tests", 2400));
  const failAt = readInteger(params, "failAt", Math.floor(tests * 0.62));
  if (failAt < 0 || failAt >= tests) throw new Error("failAt must be a valid index");
  const next = mulberry32(seed);

  const names: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < tests; index += 1) {
    let name = `${pick(next, ["handles", "rejects", "round-trips", "skips", "coalesces", "normalises"])} ${pick(next, WORDS)} ${hexRun(next, 6).toLowerCase()}`;
    while (seen.has(name)) name = `${name}-${hexRun(next, 2).toLowerCase()}`;
    seen.add(name);
    names.push(name);
  }
  names[failAt] = `${names[failAt]} when the queue is drained`;
  const failingName = names[failAt];
  if (names.filter((name) => name === failingName).length !== 1) {
    throw new Error("the failing test name must be unique");
  }
  if (names.some((name) => name !== failingName && name.includes(failingName))) {
    throw new Error("no passing name may contain the failing name");
  }
  if (names.some((name) => name.includes("not ok"))) {
    throw new Error("a test name must not contain the failure marker");
  }

  const module = pick(next, ["queue", "scheduler", "ingest"]);
  const runner = `// generated suite — do not edit
const TESTS = ${JSON.stringify(names, null, 2)}

const FAILING_INDEX = ${failAt}
const FAILING_MODULE = 'src/${module}.js'

let failed = 0
for (let index = 0; index < TESTS.length; index += 1) {
  const name = TESTS[index]
  if (index % 250 === 0) console.log(\`# progress \${index}/\${TESTS.length}\`)
  if (index === FAILING_INDEX) {
    failed += 1
    console.log(\`not ok \${index + 1} - \${name}\`)
    console.log('  ---')
    console.log('  message: "AssertionError: expected the queue to drain in 250 ms"')
    console.log(\`  file: \${FAILING_MODULE}\`)
    console.log('    actual: 41')
    console.log('    expected: 0')
    console.log('  ...')
    continue
  }
  console.log(\`ok \${index + 1} - \${name}\`)
}
console.log(\`# \${TESTS.length - failed} passed, \${failed} failed\`)
process.exitCode = failed === 0 ? 0 : 1
`;
  const files: FixtureFile[] = [
    { path: "runner.js", content: runner },
    { path: `src/${module}.js`, content: `// ${module} module under test\nexport const IN_FLIGHT = 41\n` },
  ];
  return { files, exports: { failingName, failingIndex: failAt, tests, runnerSource: runner } };
}

/** Recompute `noisySuite`'s expected failure from the runner's bytes. */
export function deriveNoisySuite(files: readonly FixtureFile[]): NoisySuiteExports {
  const runner = files.find((file) => file.path === "runner.js")?.content ?? "";
  const names = [...runner.matchAll(/^  "(.+)",?$/gm)].map((match) => match[1]);
  const failingIndex = Number(/^const FAILING_INDEX = (\d+)$/m.exec(runner)?.[1] ?? -1);
  const failingName = names[failingIndex];
  if (names.filter((name) => name === failingName).length !== 1) {
    throw new Error("the failing test name must be unique");
  }
  return { failingName, failingIndex, tests: names.length, runnerSource: runner };
}
