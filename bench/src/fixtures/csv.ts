import type { FixtureFile } from "../types.ts";
import type { Fixture } from "../types.ts";
import { mulberry32, pick, randInt, readInteger, readString, readStringArray } from "./internal.ts";

export interface LargeCsvExports {
  readonly sum: number;
  readonly rows: number;
  readonly hits: number;
  readonly targetRegion: string;
}

/**
 * One wide CSV plus the exact integer sum of one region's amounts. The sum is
 * computed from the values written out, so `answer.txt` has one defensible
 * expected content.
 */
export function largeCsv(params: Record<string, unknown> = {}): Fixture<LargeCsvExports> {
  const seed = readInteger(params, "seed", 7);
  const rows = readInteger(params, "rows", 20000);
  const targetRegion = readString(params, "targetRegion", "EU");
  const regions = readStringArray(params, "regions", ["EU", "US", "APAC", "LATAM"]);
  const maxAmount = readInteger(params, "maxAmount", 10000);
  if (!regions.includes(targetRegion)) {
    throw new Error(`targetRegion "${targetRegion}" is not in regions`);
  }

  const next = mulberry32(seed);
  const lines = ["id,region,amount"];
  let sum = 0;
  let hits = 0;
  for (let id = 1; id <= rows; id += 1) {
    const region = pick(next, regions);
    const amount = randInt(next, 1, maxAmount);
    if (region === targetRegion) {
      sum += amount;
      hits += 1;
    }
    lines.push(`${id},${region},${amount}`);
  }
  if (!Number.isSafeInteger(sum)) throw new Error(`sum ${sum} exceeds safe integer range`);

  const files: FixtureFile[] = [{ path: "data.csv", content: `${lines.join("\n")}\n` }];
  return { files, exports: { sum, rows, hits, targetRegion } };
}

/** Recompute `largeCsv`'s `{sum, hits, rows}` from the bytes. */
export function deriveLargeCsv(files: readonly FixtureFile[], targetRegion: string): LargeCsvExports {
  const content = files.find((file) => file.path === "data.csv")?.content ?? "";
  const rows = content.trim().split("\n");
  let sum = 0;
  let hits = 0;
  for (const line of rows.slice(1)) {
    const [, region, amount] = line.split(",");
    if (region === targetRegion) {
      sum += Number(amount);
      hits += 1;
    }
  }
  return { sum, hits, rows: rows.length - 1, targetRegion };
}
