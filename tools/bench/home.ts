import fs from "node:fs";
import path from "node:path";

export interface WorkspaceSeed {
  readonly id: string;
  readonly path: string;
  readonly title: string;
}

export interface IsolatedHome {
  readonly home: string;
  readonly sourceHome: string;
  readonly workspaces: readonly WorkspaceSeed[];
  readonly profilePatchPath: string;
  readonly profileCordisPath: string;
}

const PROFILE_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "cordis.yml",
  "cordis.patch.yml",
];

const MANAGED_PLUGINS = ["dsh-ops", "dsh-live-compact"] as const;

function isCorePackage(name: string): boolean {
  return name.startsWith("@deepseek-ai/");
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function matchesRemovedPlugin(value: string, removedPlugins: ReadonlySet<string>): boolean {
  for (const pluginId of removedPlugins) {
    if (value === pluginId || value.startsWith(`${pluginId}/`)) return true;
  }
  return false;
}

/**
 * Filter `profiles/desktop/package.json` so only core `@deepseek-ai/*` bundles
 * and explicitly allowed plugins remain active in the isolated run home.
 */
export function filterProfilePackageJson(
  rawJson: string,
  allowed: ReadonlySet<string>,
): { content: string; removedPlugins: Set<string> } {
  const removedPlugins = new Set<string>();
  for (const pluginId of MANAGED_PLUGINS) {
    if (!allowed.has(pluginId)) removedPlugins.add(pluginId);
  }

  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  const dsh = parsed.dsh;
  if (dsh && typeof dsh === "object" && !Array.isArray(dsh)) {
    const profile = (dsh as Record<string, unknown>).profile;
    if (profile && typeof profile === "object" && !Array.isArray(profile)) {
      const profileObj = profile as Record<string, unknown>;
      if (Array.isArray(profileObj.bundles)) {
        profileObj.bundles = profileObj.bundles.filter((item) => {
          if (typeof item !== "string") return true;
          if (isCorePackage(item) || allowed.has(item)) return true;
          removedPlugins.add(item);
          return false;
        });
      }
    }
  }

  const dependencies = parsed.dependencies;
  if (dependencies && typeof dependencies === "object" && !Array.isArray(dependencies)) {
    const depsObj = dependencies as Record<string, unknown>;
    for (const key of Object.keys(depsObj)) {
      if (!isCorePackage(key) && !allowed.has(key)) {
        removedPlugins.add(key);
        delete depsObj[key];
      }
    }
  }

  return {
    content: `${JSON.stringify(parsed, null, 2)}\n`,
    removedPlugins,
  };
}

/**
 * Remove top-level YAML list entries from `cordis.yml` / `cordis.patch.yml`
 * whose `id:` or `name:` belongs to a disabled plugin, and clear any
 * `agent-preset-registry.selectedDefault` pointing at an ops preset when
 * `dsh-ops` is disabled.
 */
export function stripDisabledCordisEntries(
  yamlText: string,
  removedPlugins: ReadonlySet<string>,
): string {
  if (removedPlugins.size === 0) return yamlText;

  const lines = yamlText.split(/\r?\n/);
  const leadingComments: string[] = [];
  const entries: string[][] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    if (line.startsWith("- ")) {
      if (current) entries.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    } else if (line.trim() === "" || line.trim().startsWith("#")) {
      leadingComments.push(line);
    } else {
      // Non-list top-level YAML (e.g. `[]`), keep untouched.
      return yamlText;
    }
  }
  if (current) entries.push(current);

  if (entries.length === 0) return yamlText;

  const disableOps = removedPlugins.has("dsh-ops");
  const keptEntries: string[][] = [];

  for (const entryLines of entries) {
    let shouldDrop = false;
    let isPresetRegistry = false;

    for (const line of entryLines) {
      const idMatch = line.match(/^(?:-\s+)?id:\s*(.+)$/);
      if (idMatch) {
        const idValue = unquoteYamlScalar(idMatch[1]);
        if (matchesRemovedPlugin(idValue, removedPlugins)) {
          shouldDrop = true;
          break;
        }
        if (idValue === "agent-preset-registry") isPresetRegistry = true;
      }
      const nameMatch = line.match(/^(?:-\s+)?name:\s*(.+)$/);
      if (nameMatch) {
        const nameValue = unquoteYamlScalar(nameMatch[1]);
        if (matchesRemovedPlugin(nameValue, removedPlugins)) {
          shouldDrop = true;
          break;
        }
      }
    }

    if (shouldDrop) continue;

    if (disableOps && isPresetRegistry) {
      const filteredEntryLines = entryLines.filter((line) => {
        const match = line.match(/^\s*selectedDefault:\s*(.+)$/);
        if (!match) return true;
        return !/ops/i.test(unquoteYamlScalar(match[1]));
      });
      keptEntries.push(filteredEntryLines);
    } else {
      keptEntries.push(entryLines);
    }
  }

  const prefix = leadingComments.length > 0 ? `${leadingComments.join("\n")}\n` : "";
  if (keptEntries.length === 0) {
    return `${prefix}[]\n`;
  }
  return `${prefix}${keptEntries.map((entry) => entry.join("\n")).join("\n")}\n`;
}

/**
 * Create a throwaway DSH_HOME that carries the desktop app's model credentials
 * and profile patch, plus one workspace per benchmark task.
 *
 * The model config is copied, not recreated: `.credentials.yaml` supplies the
 * account/model catalog and `cordis.patch.yml` holds the provider/model and
 * preset registry overrides. When `enabledPlugins` is provided, non-core
 * plugins outside that allowlist are stripped from the isolated profile; when
 * it is empty, `pnpm-lock.yaml` and `node_modules` are omitted as well. When
 * `enabledPlugins` is omitted, the source profile is copied verbatim.
 */
export function createIsolatedHome(options: {
  readonly sweepDir: string;
  readonly sourceHome: string;
  readonly workspaces: readonly WorkspaceSeed[];
  readonly homeDir?: string;
  readonly enabledPlugins?: readonly string[];
}): IsolatedHome {
  const { sweepDir, sourceHome, workspaces, enabledPlugins } = options;
  const filterPlugins = enabledPlugins !== undefined;
  const allowedPlugins = new Set(
    (enabledPlugins ?? []).map((id) => id.trim()).filter(Boolean),
  );
  const home = options.homeDir ?? path.join(sweepDir, "home");
  fs.mkdirSync(home, { recursive: true });

  const credentials = path.join(sourceHome, ".credentials.yaml");
  if (!fs.existsSync(credentials)) {
    throw new Error(
      `source DSH_HOME has no .credentials.yaml: ${sourceHome}; log into the desktop app once or pass --source-home`,
    );
  }
  fs.copyFileSync(credentials, path.join(home, ".credentials.yaml"));
  const anonymous = path.join(sourceHome, ".anonymous-user-id");
  if (fs.existsSync(anonymous)) fs.copyFileSync(anonymous, path.join(home, ".anonymous-user-id"));

  try {
    const sourceProfile = path.join(sourceHome, "profiles/desktop");
    const targetProfile = path.join(home, "profiles/desktop");
    fs.mkdirSync(targetProfile, { recursive: true });
    const removedPlugins = new Set<string>();
    if (filterPlugins) {
      for (const pluginId of MANAGED_PLUGINS) {
        if (!allowedPlugins.has(pluginId)) removedPlugins.add(pluginId);
      }
    }

    for (const name of PROFILE_FILES) {
      const from = path.join(sourceProfile, name);
      const to = path.join(targetProfile, name);
      if (!fs.existsSync(from)) continue;

      if (filterPlugins && name === "pnpm-lock.yaml" && allowedPlugins.size === 0) {
        continue;
      }

      if (filterPlugins && name === "package.json") {
        const filtered = filterProfilePackageJson(fs.readFileSync(from, "utf8"), allowedPlugins);
        for (const removed of filtered.removedPlugins) removedPlugins.add(removed);
        fs.writeFileSync(to, filtered.content);
        continue;
      }

      if (filterPlugins && (name === "cordis.yml" || name === "cordis.patch.yml")) {
        const rawYaml = fs.readFileSync(from, "utf8");
        fs.writeFileSync(to, stripDisabledCordisEntries(rawYaml, removedPlugins));
        continue;
      }

      fs.copyFileSync(from, to);
    }

    const linkModules = !filterPlugins || allowedPlugins.size > 0;
    const sourceModules = path.join(sourceProfile, "node_modules");
    const targetModules = path.join(targetProfile, "node_modules");
    if (linkModules && fs.existsSync(sourceModules) && !fs.existsSync(targetModules)) {
      // DSH resolves profile plugins through the profile directory; a Windows
      // junction to the source node_modules is not followed for plugin loading,
      // so make a real copy (roughly 50 MB for the Desktop OPS profile).
      fs.cpSync(sourceModules, targetModules, { recursive: true, dereference: false, preserveTimestamps: true });
    }

    const now = new Date().toISOString();
    const store = {
      unit: { name: "workspace", version: 2 },
      global: {
        initialized: true,
        workspaceIds: workspaces.map((workspace) => workspace.id),
        archivedSessionIds: [],
        pinnedSessionIds: [],
      },
      tables: {
        workspaces: Object.fromEntries(
          workspaces.map((workspace) => [
            workspace.id,
            {
              path: workspace.path,
              title: workspace.title,
              sessionIds: [],
              createdAt: now,
              updatedAt: now,
            },
          ]),
        ),
      },
    };
    fs.mkdirSync(path.join(home, "storages"), { recursive: true });
    fs.writeFileSync(path.join(home, "storages/workspace.json"), JSON.stringify(store, null, 2));
  } catch (error) {
    removeSecrets(home);
    throw error;
  }

  return {
    home,
    sourceHome,
    workspaces,
    profilePatchPath: path.join(home, "profiles/desktop/cordis.patch.yml"),
    profileCordisPath: path.join(home, "profiles/desktop/cordis.yml"),
  };
}

/** Remove the copied account credentials from a run home. */
export function removeSecrets(home: string): void {
  for (const name of [".credentials.yaml", ".anonymous-user-id"]) {
    fs.rmSync(path.join(home, name), { force: true });
  }
}

/**
 * Remove the run-only plugin scratch (copied shells, ACL backups, startup logs).
 * Sessions and the workspace store stay as benchmark evidence.
 */
export function removeRunScratch(home: string): void {
  for (const name of ["dsh-ops", "logs", "attachments"]) {
    fs.rmSync(path.join(home, name), { recursive: true, force: true });
  }
}

/**
 * Remove the profile's node_modules from a run home. It is a junction or a
 * copy; either way the run is over, and leaving a junction in `target/` makes
 * a later recursive delete of the artifact tree unnecessarily risky.
 */
export function removeProfileModules(home: string): void {
  const target = path.join(home, "profiles/desktop/node_modules");
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) fs.rmdirSync(target);
    else fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // Missing after a failed launch is fine.
  }
}
