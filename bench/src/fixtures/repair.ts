import type { Fixture, FixtureFile } from "../types.ts";
import { hexRun, mulberry32, pad, pick, randInt, readInteger, WORDS } from "./internal.ts";

type GateKind = "addScaleMod" | "scaleAddMod" | "twistMod";
type GateField = "a" | "b" | "c" | "span";

interface GateSpec {
  readonly kind: GateKind;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly span: number;
}

interface GateTemplate {
  readonly fields: readonly GateField[];
  readonly contract: (spec: GateSpec) => string;
  readonly bindings: (spec: GateSpec) => readonly (readonly [string, number])[];
  readonly expression: string;
  readonly reference: (spec: GateSpec) => (value: number) => number;
}

export interface GatePipelineExports {
  readonly answer: string;
  readonly final: number;
  readonly checkSource: string;
  readonly manifestSource: string;
  readonly gates: number;
  readonly probes: readonly number[];
  readonly fixes: readonly FixtureFile[];
}

/**
 * The arithmetic templates a pipeline stage may use. `contract`, `bindings`,
 * `expression` and `reference` describe the same transform, so one stage can be
 * rendered twice from one spec: once as the true implementation and once with
 * exactly one bound constant changed.
 */
const GATE_TEMPLATES: Record<GateKind, GateTemplate> = {
  addScaleMod: {
    fields: ["a", "b", "span"],
    contract: (spec) => `add ${spec.a} to the accumulator, multiply the sum by ${spec.b}, then reduce modulo ${spec.span}`,
    bindings: (spec) => [["offset", spec.a], ["scale", spec.b], ["span", spec.span]],
    expression: "((value + offset) * scale) % span",
    reference: (spec) => (value) => ((value + spec.a) * spec.b) % spec.span,
  },
  scaleAddMod: {
    fields: ["a", "b", "span"],
    contract: (spec) => `multiply the accumulator by ${spec.a}, add ${spec.b}, then reduce modulo ${spec.span}`,
    bindings: (spec) => [["factor", spec.a], ["offset", spec.b], ["span", spec.span]],
    expression: "((value * factor) + offset) % span",
    reference: (spec) => (value) => ((value * spec.a) + spec.b) % spec.span,
  },
  twistMod: {
    fields: ["a", "b", "c", "span"],
    contract: (spec) => `add ${spec.a} to the accumulator, multiply the sum by ${spec.b}, add ${spec.c}, then reduce modulo ${spec.span}`,
    bindings: (spec) => [["offset", spec.a], ["scale", spec.b], ["twist", spec.c], ["span", spec.span]],
    expression: "(((value + offset) * scale) + twist) % span",
    reference: (spec) => (value) => (((value + spec.a) * spec.b) + spec.c) % spec.span,
  },
};

/**
 * One inert scaffolding line. Every identifier carries the gate and line index,
 * so two filler lines can never collide into a duplicate declaration.
 */
function gateFillerLine(next: () => number, gateIndex: number, lineIndex: number): string {
  const ident = `${pick(next, WORDS)}_${hexRun(next, 4).toLowerCase()}_${gateIndex}_${lineIndex}`;
  const kind = randInt(next, 0, 3);
  if (kind === 0) return `// ${ident} ${pick(next, WORDS)} ${pick(next, WORDS)} - inert scaffolding`;
  if (kind === 1) return `const ${ident} = ${randInt(next, 1, 9999)}`;
  if (kind === 2) return `function ${ident}(input) { return input ${pick(next, ["+", "-", "*"])} ${randInt(next, 1, 99)} }`;
  return `const ${ident} = (input) => input ${pick(next, [">=", "<=", "==="])} ${randInt(next, 0, 9)}`;
}

interface GateStageRender {
  readonly name: string;
  readonly index: number;
  readonly template: GateTemplate;
  readonly spec: GateSpec;
  readonly codeSpec: GateSpec;
  readonly filler: readonly string[];
}

/**
 * The contract line always describes the *true* spec; only the bound constants
 * come from `codeSpec`. That is how a stage carries exactly one defect while
 * still documenting the behavior it is supposed to have.
 */
function renderGateModule(stage: GateStageRender): string {
  return [
    `// ${stage.name} - stage ${stage.index} of the release pipeline.`,
    "//",
    `// Contract: ${stage.template.contract(stage.spec)}.`,
    "// The stage is pure: it returns the new accumulator and touches no other state.",
    "",
    ...stage.filler,
    "",
    "export function run(value) {",
    ...stage.template.bindings(stage.codeSpec).map(([binding, value]) => `  const ${binding} = ${value}`),
    `  return ${stage.template.expression}`,
    "}",
    "",
  ].join("\n");
}

/**
 * Draw a one-constant variant of a stage spec that really disagrees with the true
 * spec on at least one probe. Fields are tried in a fixed order, so the defect a
 * given seed produces is stable.
 */
function breakGateConstant(
  next: () => number,
  spec: GateSpec,
  template: GateTemplate,
  probes: readonly number[],
): GateSpec {
  const reference = template.reference(spec);
  for (const field of template.fields) {
    const delta = field === "span" ? randInt(next, 11, 97) : randInt(next, 1, 9);
    const candidate: GateSpec = { ...spec, [field]: spec[field] + delta };
    if (probes.some((probe) => template.reference(candidate)(probe) !== reference(probe))) return candidate;
  }
  throw new Error(`gatePipeline: could not break a ${spec.kind} stage`);
}

/**
 * A fail-fast release gate over many stage modules, each carrying exactly one
 * defect. `check.js` loads the stages in order, validates each against golden
 * values, and stops at the first disagreement; the chain seed is never one of
 * the probes, so a stage that hardcodes the golden values still produces the
 * wrong final value.
 */
export function gatePipeline(params: Record<string, unknown> = {}): Fixture<GatePipelineExports> {
  const seed = readInteger(params, "seed", 53);
  const gateCount = Math.max(2, readInteger(params, "gates", 24));
  const probeCount = Math.max(2, readInteger(params, "probes", 12));
  const fillerLines = Math.max(0, readInteger(params, "linesPerGate", 70));
  const seedValue = readInteger(params, "seedValue", 7);
  const next = mulberry32(seed);
  const width = String(gateCount - 1).length;

  // The chain input is never a probe: a stage that memorises golden outputs fails
  // the final value instead of sneaking through the per-stage checks.
  const probes: number[] = [];
  const probeTaken = new Set<number>([seedValue]);
  while (probes.length < probeCount) {
    const value = randInt(next, 2, 97);
    if (probeTaken.has(value)) continue;
    probeTaken.add(value);
    probes.push(value);
  }

  const kinds: readonly GateKind[] = ["addScaleMod", "scaleAddMod", "twistMod"];
  interface Gate {
    readonly name: string;
    readonly spec: GateSpec;
    readonly broken: string;
    readonly fixed: string;
  }
  const gates: Gate[] = [];
  for (let index = 0; index < gateCount; index += 1) {
    const kind = kinds[index % kinds.length];
    const template = GATE_TEMPLATES[kind];
    const spec: GateSpec = {
      kind,
      a: randInt(next, 3, 41),
      b: randInt(next, 2, 9),
      c: randInt(next, 2, 61),
      span: randInt(next, 900, 9000),
    };
    const filler: string[] = [];
    for (let line = 0; line < fillerLines; line += 1) filler.push(gateFillerLine(next, index, line));
    const codeSpec = breakGateConstant(next, spec, template, probes);
    const name = `gate_${pad(index, width)}`;
    const fixed = renderGateModule({ name, index, template, spec, codeSpec: spec, filler });
    const broken = renderGateModule({ name, index, template, spec, codeSpec, filler });
    const fixedLines = fixed.split("\n");
    const brokenLines = broken.split("\n");
    const changed = fixedLines.filter((line, at) => line !== brokenLines[at]);
    if (changed.length !== 1) throw new Error(`${name}: expected exactly one changed line, got ${changed.length}`);
    if (!/^  const \w+ = \d+$/.test(changed[0])) {
      throw new Error(`${name}: the defect must be a bound constant, got "${changed[0]}"`);
    }
    gates.push({ name, spec, broken, fixed });
  }

  const golden = gates.map((gate) =>
    probes.map((probe) => GATE_TEMPLATES[gate.spec.kind].reference(gate.spec)(probe)),
  );
  let value = seedValue;
  for (const gate of gates) value = GATE_TEMPLATES[gate.spec.kind].reference(gate.spec)(value);
  if (probes.includes(seedValue)) throw new Error("gatePipeline: the chain seed must not be a probe");

  const imports = gates.map((gate) => `import { run as ${gate.name} } from './gates/${gate.name}.js'`);
  const checkSource = [
    "// release gate - generated file, do not edit",
    ...imports,
    "",
    `const PROBES = ${JSON.stringify(probes)}`,
    `const GOLDEN = ${JSON.stringify(golden)}`,
    `const SEED = ${seedValue}`,
    `const NAMES = ${JSON.stringify(gates.map((gate) => gate.name))}`,
    `const GATES = [${gates.map((gate) => gate.name).join(", ")}]`,
    "",
    "console.log('# release gate')",
    `console.log('# ${gates.length} stage(s), ${probes.length} probe(s) each, chain seed ' + SEED)`,
    "console.log('# every stage must match its golden values before the next stage runs')",
    "",
    "let value = SEED",
    "let stoppedAt = null",
    "outer: for (let index = 0; index < GATES.length; index += 1) {",
    "  const name = NAMES[index]",
    "  for (let probeIndex = 0; probeIndex < PROBES.length; probeIndex += 1) {",
    "    const probe = PROBES[probeIndex]",
    "    const actual = GATES[index](probe)",
    "    const expected = GOLDEN[index][probeIndex]",
    "    if (actual !== expected) {",
    "      console.log(`not ok ${index + 1} - ${name} probe ${probe}`)",
    "      console.log('  ---')",
    '      console.log(`  message: "AssertionError: ${name}(${probe}) returned ${actual}, expected ${expected}"`)',
    "      console.log(`  file: gates/${name}.js`)",
    "      console.log(`    actual: ${actual}`)",
    "      console.log(`    expected: ${expected}`)",
    "      console.log('  ...')",
    "      stoppedAt = name",
    "      break outer",
    "    }",
    "    console.log(`ok ${index + 1} - ${name} probe ${probe}`)",
    "  }",
    "  value = GATES[index](value)",
    "}",
    "if (stoppedAt !== null) {",
    "  console.log(`# stopped at ${stoppedAt}`)",
    "  process.exitCode = 1",
    "} else {",
    "  console.log(`# ${GATES.length} stage(s) passed`)",
    "  console.log(`# final value ${value}`)",
    "}",
    "",
  ].join("\n");

  const manifest = {
    name: "fixture-gate-pipeline",
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: { gate: "node check.js" },
  };
  const manifestSource = `${JSON.stringify(manifest, null, 2)}\n`;

  const files: FixtureFile[] = [
    ...gates.map((gate) => ({ path: `gates/${gate.name}.js`, content: gate.broken })),
    { path: "check.js", content: checkSource },
    { path: "package.json", content: manifestSource },
  ];
  return {
    files,
    exports: {
      answer: String(value),
      final: value,
      checkSource,
      manifestSource,
      gates: gateCount,
      probes,
      fixes: gates.map((gate) => ({ path: `gates/${gate.name}.js`, content: gate.fixed })),
    },
  };
}
