import fs from "node:fs";

export interface SelectionOptions {
  readonly ids?: readonly string[];
  readonly idsFile?: string;
  readonly filter?: string;
  readonly limit?: number;
  readonly all?: boolean;
}

function splitIds(values: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const value of values ?? []) {
    for (const part of value.split(",")) {
      const id = part.trim();
      if (id !== "") out.push(id);
    }
  }
  return out;
}

/** Resolve --id / --ids / --ids-file / --filter / --limit / --all against a corpus. */
export function selectItems<T extends { readonly id: string }>(items: readonly T[], options: SelectionOptions): T[] {
  let wanted = splitIds(options.ids);
  if (options.idsFile !== undefined) {
    const lines = fs.readFileSync(options.idsFile, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const id = line.trim();
      if (id !== "" && !id.startsWith("#")) wanted.push(id);
    }
  }
  wanted = [...new Set(wanted)];

  const hasFilter = options.filter !== undefined && options.filter !== "";
  if (wanted.length === 0 && !hasFilter && options.all !== true) {
    throw new Error("no instances selected: pass --all, --id <id>, --ids <a,b>, --ids-file <file>, or --filter <text>");
  }
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit <= 0)) {
    throw new Error("--limit must be a positive integer");
  }

  let selected = [...items];
  if (wanted.length > 0) {
    const known = new Set(items.map((item) => item.id));
    const missing = wanted.filter((id) => !known.has(id));
    if (missing.length > 0) throw new Error(`unknown instance id(s): ${missing.join(", ")}`);
    const wantedSet = new Set(wanted);
    selected = selected.filter((item) => wantedSet.has(item.id));
  }
  if (hasFilter) {
    let re: RegExp;
    try {
      re = new RegExp(options.filter as string, "i");
    } catch (error) {
      throw new Error(`invalid --filter regular expression: ${error instanceof Error ? error.message : String(error)}`);
    }
    selected = selected.filter((item) => re.test(item.id) || ("repo" in item && re.test(String((item as { repo?: unknown }).repo ?? ""))));
  }
  if (options.limit !== undefined) selected = selected.slice(0, options.limit);
  if (selected.length === 0) throw new Error("selection matched no instances");
  return selected;
}
