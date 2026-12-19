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

/**
 * Create a throwaway DSH_HOME that carries the desktop app's model credentials
 * and profile patch, plus one workspace per benchmark task.
 *
 * The model config is copied, not recreated: `.credentials.yaml` supplies the
 * account/model catalog and `cordis.patch.yml` holds the provider/model and
 * preset registry overrides. The profile's `node_modules` is linked (junction on
 * Windows) so the installed dsh-ops bundle is available without copying 77 MB
 * per sweep.
 */
export function createIsolatedHome(options: {
  readonly sweepDir: string;
  readonly sourceHome: string;
  readonly workspaces: readonly WorkspaceSeed[];
  readonly homeDir?: string;
}): IsolatedHome {
  const { sweepDir, sourceHome, workspaces } = options;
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
    for (const name of PROFILE_FILES) {
      const from = path.join(sourceProfile, name);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(targetProfile, name));
    }

    const sourceModules = path.join(sourceProfile, "node_modules");
    const targetModules = path.join(targetProfile, "node_modules");
    if (fs.existsSync(sourceModules) && !fs.existsSync(targetModules)) {
      try {
        fs.symlinkSync(path.resolve(sourceModules), targetModules, process.platform === "win32" ? "junction" : "dir");
      } catch {
        fs.cpSync(sourceModules, targetModules, { recursive: true, dereference: false, preserveTimestamps: true });
      }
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
