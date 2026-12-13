/**
 * The fixture scaffold every family shares: a seeded PRNG, draw helpers and the
 * filler pools. No imports, so the graph stays a DAG: barrel -> family -> here.
 */

export type Random = () => number;

/**
 * mulberry32: a 32-bit seeded PRNG. Stable across engines because it only uses
 * `Math.imul` and integer shifts.
 */
export function mulberry32(seed: number): Random {
  let state = seed >>> 0;
  return function next(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Inclusive integer draw. */
export function randInt(next: Random, min: number, max: number): number {
  return min + Math.floor(next() * (max - min + 1));
}

/** Uniform element draw. */
export function pick<T>(next: Random, from: readonly T[]): T {
  return from[Math.floor(next() * from.length)];
}

/** Zero-padded decimal. */
export function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/**
 * Draw `count` distinct indices from `[0, total)` with a partial Fisher-Yates
 * shuffle, so the cost is proportional to `count`, not to `total`.
 */
export function drawIndices(next: Random, total: number, count: number): Set<number> {
  if (count > total) throw new RangeError(`cannot draw ${count} of ${total} items`);
  const pool = Array.from({ length: total }, (_unused, index) => index);
  const drawn = new Set<number>();
  for (let i = 0; i < count; i += 1) {
    const j = i + Math.floor(next() * (total - i));
    const swap = pool[i];
    pool[i] = pool[j];
    pool[j] = swap;
    drawn.add(pool[i]);
  }
  return drawn;
}

/** Lowercase identifier pool for filler text; never contains an uppercase token. */
export const WORDS: readonly string[] = [
  "alpha", "bravo", "cache", "delta", "entry", "final", "graph", "host", "index",
  "json", "kernel", "link", "map", "node", "queue", "route", "scope", "token",
  "utf", "value", "width", "yield", "zero", "atlas", "cipher", "shard", "vector",
];

/** A run of uppercase hex digits, e.g. `4F2A9C`. */
export function hexRun(next: Random, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += "0123456789ABCDEF"[randInt(next, 0, 15)];
  return out;
}

/** Read an optional integer parameter, rejecting mistyped values loudly. */
export function readInteger(params: Record<string, unknown>, key: string, fallback: number): number {
  const value = params[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new TypeError(`fixture param "${key}" must be an integer`);
  }
  return value;
}

/** Read an optional string parameter. */
export function readString(params: Record<string, unknown>, key: string, fallback: string): string {
  const value = params[key];
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`fixture param "${key}" must be a non-empty string`);
  }
  return value;
}

/** Read an optional string array parameter. */
export function readStringArray(
  params: Record<string, unknown>,
  key: string,
  fallback: readonly string[],
): string[] {
  const value = params[key];
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new TypeError(`fixture param "${key}" must be an array of strings`);
  }
  return [...(value as string[])];
}
