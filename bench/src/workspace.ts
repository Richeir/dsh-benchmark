import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { normalizeRelative, resolveInside } from "./paths.ts";
import type { Fixture } from "./types.ts";

/**
 * Write a fixture into a workspace. A non-empty directory is refused unless
 * `force` is set, so a prepare command cannot silently overwrite a prior run.
 */
export function materializeFixture(
  root: string,
  fixture: Fixture,
  options: { force?: boolean } = {},
): string[] {
  const base = path.resolve(root);
  fs.mkdirSync(base, { recursive: true });
  if (!options.force && fs.readdirSync(base).length > 0) {
    throw new Error(`workspace is not empty: ${base} (use --force to overwrite)`);
  }
  const written: string[] = [];
  for (const file of fixture.files) {
    const relative = normalizeRelative(file.path, "fixture file");
    if (relative === "") throw new Error("fixture file path must not be empty");
    const target = resolveInside(base, relative, "fixture file");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, "utf8");
    written.push(relative);
  }
  return written;
}

/** Create a fresh workspace directory under the OS temp directory. */
export function createTempWorkspace(taskId: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-bench-${taskId}-`));
}
