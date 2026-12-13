import type { Fixture, FixtureFile } from "../types.ts";
import { mulberry32, pad, pick, randInt, readInteger, readString } from "./internal.ts";

export interface ConfigTreeExports {
  readonly answer: string;
  readonly value: number;
  readonly decoy: number;
  readonly source: string;
  readonly key: string;
  readonly env: string;
  readonly layers: {
    readonly defaults: number;
    readonly env: number;
    readonly local: number;
    readonly decoy: number;
  };
}

/**
 * A small multi-package repository whose configuration is assembled from three
 * JSON layers, plus a package-local file that looks authoritative and is
 * documented as not being merged.
 */
export function configTree(params: Record<string, unknown> = {}): Fixture<ConfigTreeExports> {
  const seed = readInteger(params, "seed", 21);
  const packages = readInteger(params, "packages", 12);
  const env = readString(params, "env", "production");
  const key = "MAX_UPLOAD_MB";
  const next = mulberry32(seed);

  // Three layers plus one decoy, all distinct by construction.
  const defaults = randInt(next, 100, 400);
  const envValue = defaults + randInt(next, 50, 200);
  const localValue = envValue + randInt(next, 50, 200);
  const decoy = localValue + randInt(next, 50, 200);

  const files: FixtureFile[] = [];
  files.push({
    path: "README.md",
    content: `# fixture-config

Application configuration is JSON and is loaded in three layers. A key defined in a
later layer replaces the same key from an earlier one:

1. \`config/defaults.json\`
2. \`config/${env}.json\`
3. \`config/${env}.local.json\`

The environment is named by \`APP_ENV\` and defaults to \`development\`.

\`packages/*/config.json\` holds package-local build settings. It is **not** merged
into the application configuration.
`,
  });
  files.push({
    path: "config/defaults.json",
    content: `${JSON.stringify({ [key]: defaults, CACHE_TTL_S: randInt(next, 10, 600), LOG_LEVEL: "info" }, null, 2)}\n`,
  });
  files.push({
    path: `config/${env}.json`,
    content: `${JSON.stringify({ [key]: envValue, LOG_LEVEL: "warn" }, null, 2)}\n`,
  });
  files.push({
    path: `config/${env}.local.json`,
    content: `${JSON.stringify({ [key]: localValue }, null, 2)}\n`,
  });
  // A development layer that also defines the key: ignoring APP_ENV still finds a
  // plausible number instead of a missing key.
  files.push({
    path: "config/development.json",
    content: `${JSON.stringify({ [key]: defaults + 1 }, null, 2)}\n`,
  });

  for (let index = 0; index < packages; index += 1) {
    const name = `${pick(next, ["auth", "billing", "search", "media", "audit", "sync"])}-${pad(index, 2)}`;
    files.push({
      path: `packages/${name}/config.json`,
      content: `${JSON.stringify({ [key]: decoy, BUILD_TARGET: "es2022" }, null, 2)}\n`,
    });
    files.push({
      path: `packages/${name}/src/index.js`,
      content: `// ${name}: reads the merged application configuration (see README.md)
export function uploadLimit() {
  return settings.read('${key}')
}
`,
    });
  }

  const sources = { defaults, env: envValue, local: localValue, decoy };
  if (new Set(Object.values(sources)).size !== 4) {
    throw new Error("config layers must all differ");
  }
  return {
    files,
    exports: {
      answer: String(localValue),
      value: localValue,
      decoy,
      source: `config/${env}.local.json`,
      key,
      env,
      layers: sources,
    },
  };
}

/**
 * Recompute `configTree`'s winner from the bytes by applying the documented
 * precedence. Requires at least one package-local config; with `packages: 0`
 * there is no byte to read the decoy back from, so this is a `RangeError`.
 */
export function deriveConfigTree(
  files: readonly FixtureFile[],
  spec: { key: string; env: string },
): ConfigTreeExports {
  const read = (name: string): Record<string, unknown> =>
    JSON.parse(files.find((file) => file.path === name)?.content ?? "{}") as Record<string, unknown>;
  const packages = files.filter((file) => file.path.startsWith("packages/") && file.path.endsWith("/config.json"));
  if (packages.length === 0) {
    throw new RangeError(
      `deriveConfigTree: no packages/*/config.json in the tree, so the decoy for "${spec.key}" cannot be derived (configTree needs packages >= 1)`,
    );
  }
  const decoyValues = packages.map(
    (file) => (JSON.parse(file.content) as Record<string, unknown>)[spec.key] as number,
  );
  const decoy = [...new Set(decoyValues)][0];
  const local = read(`config/${spec.env}.local.json`)[spec.key] as number;
  return {
    answer: String(local),
    value: local,
    decoy,
    source: `config/${spec.env}.local.json`,
    key: spec.key,
    env: spec.env,
    layers: {
      defaults: read("config/defaults.json")[spec.key] as number,
      env: read(`config/${spec.env}.json`)[spec.key] as number,
      local,
      decoy,
    },
  };
}
