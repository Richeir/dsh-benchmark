import path from "node:path";

/**
 * Reject a task- or fixture-supplied relative path that could leave the
 * workspace. Backslashes are rejected rather than normalized so a task file
 * cannot smuggle a platform-specific escape past the POSIX spelling checks.
 */
export function normalizeRelative(relative: string, what = "path"): string {
  if (relative === "" || relative === ".") return "";
  if (relative.includes("\\") || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) {
    throw new Error(`${what} must be POSIX-relative: "${relative}"`);
  }
  const normalized = path.posix.normalize(relative);
  if (normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
    throw new Error(`${what} escapes its root: "${relative}"`);
  }
  return normalized === "." ? "" : normalized;
}

/** Resolve a relative path inside `root`; `""` and `"."` mean the root itself. */
export function resolveInside(root: string, relative: string, what = "path"): string {
  const normalized = normalizeRelative(relative, what);
  const base = path.resolve(root);
  if (normalized === "") return base;
  return path.join(base, ...normalized.split("/"));
}
