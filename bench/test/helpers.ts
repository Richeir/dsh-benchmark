import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { FixtureFile } from "../src/types.ts";

/** Run `fn` in a fresh temp directory and always remove it afterwards. */
export async function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Write one workspace file, creating its parents. */
export function writeFile(dir: string, relative: string, text: string): void {
  const target = path.join(dir, ...relative.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, "utf8");
}

/** Write a fixture's files into a workspace. */
export function writeFiles(dir: string, files: readonly FixtureFile[]): void {
  for (const file of files) writeFile(dir, file.path, file.content);
}
