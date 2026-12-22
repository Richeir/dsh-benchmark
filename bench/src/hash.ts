import { createHash } from "node:crypto";
import type { FixtureFile } from "./types.ts";

/**
 * Canonical fixture fingerprint: path, NUL, content, NUL for every file, in the
 * order the generator emitted them. Used to prove a port still produces the
 * exact bytes of the corpus it replaced.
 */
export function fingerprintFiles(files: readonly FixtureFile[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.path);
    hash.update("\u0000");
    hash.update(file.content);
    hash.update("\u0000");
  }
  return hash.digest("hex");
}
