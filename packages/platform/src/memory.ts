import type {
  AppMetadata,
  DatabaseInfo,
  Entry,
  EntryDeleteReq,
  EntryGetReq,
  EntryInput,
  EntryListReq,
  EntryUpsertReq,
  BenchmarkSettings,
  ModelPayload,
  Settings,
  SettingsSetReq,
  SystemStatus,
  TestPreset,
  TestPresetDeleteReq,
  TestPresetUpsertReq,
  Workspace,
} from "@app/shared";
import { RpcError } from "./error";
import type { Platform, RpcPayload, Unsubscribe } from "./types";

type Listener = (payload: unknown) => void;

export function createMemoryPlatform(): Platform {
  const listeners = new Map<string, Set<Listener>>();
  const workspaceId = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  const workspace: Workspace = {
    id: workspaceId,
    name: "My Workspace",
    createdAt,
    updatedAt: createdAt,
  };

  const workspaces = new Map<string, Workspace>([[workspace.id, workspace]]);
  const entries = new Map<string, Entry>();
  const testPresets = new Map<string, TestPreset>();
  testPresets.set("default", {
    id: "default",
    name: "默认预设",
    agentMode: "standard",
    permission: "full",
    terminalVersion: "powershell5",
    isDefault: true,
    plugins: [],
    runMode: "desktop",
    createdAt,
    updatedAt: createdAt,
  });

  entries.set("welcome", {
    id: "welcome",
    workspaceId,
    title: "Welcome",
    body: "This is the in-browser memory host. Run `npm run tauri:dev` for file-based persistence.",
    sortPriority: 0,
    createdAt,
    updatedAt: createdAt,
  });
  entries.set("second", {
    id: "second",
    workspaceId,
    title: "Second entry",
    body: "Edit, create, delete, and reload. The desktop host persists to config files.",
    sortPriority: 1,
    createdAt,
    updatedAt: createdAt,
  });

  let settings: Settings = {
    theme: "system",
    lastWorkspaceId: workspace.id,
    dshOpsSourceDir: null,
    dshLiveCompactSourceDir: null,
  };

  function emit(payload: ModelPayload) {
    const subscribers = listeners.get("model_writes");
    if (!subscribers) return;
    for (const subscriber of subscribers) subscriber([payload]);
  }

  function modelPayload(
    model: ModelPayload["model"],
    change: ModelPayload["change"],
  ): ModelPayload {
    return { model, change, updateSource: { type: "window", label: "memory" } };
  }

  return {
    windowLabel: "memory",
    capabilities: { modelEvents: true, benchmark: false },

    async rpc<T>(cmd: string, payload?: RpcPayload): Promise<T> {
      switch (cmd) {
        case "app_metadata":
          return {
            appVersion: "0.1.0-memory",
            schemaVersion: 2,
            capabilities: ["memory"],
          } satisfies AppMetadata as T;

        case "workspace_list":
          return Array.from(workspaces.values()) as T;

        case "entry_list": {
          const request = payload as EntryListReq | undefined;
          if (!request?.workspaceId) throw new RpcError("validation", "workspaceId is required");
          return Array.from(entries.values())
            .filter((candidate) => candidate.workspaceId === request.workspaceId)
            .sort((left, right) => left.sortPriority - right.sortPriority) as T;
        }

        case "entry_get": {
          const request = payload as EntryGetReq | undefined;
          if (!request?.id) throw new RpcError("validation", "id is required");
          const candidate = entries.get(request.id);
          if (!candidate)
            throw new RpcError("not_found", `entry not found: ${request.id}`);
          return candidate as T;
        }

        case "entry_upsert": {
          const request = payload as EntryUpsertReq | undefined;
          if (!request?.entry) throw new RpcError("validation", "entry is required");
          const input: EntryInput = request.entry;
          const existing = input.id ? entries.get(input.id) : undefined;
          const model: Entry = {
            id: existing?.id ?? input.id ?? crypto.randomUUID(),
            workspaceId: input.workspaceId,
            title: input.title.trim(),
            body: input.body,
            sortPriority: input.sortPriority ?? existing?.sortPriority ?? 0,
            createdAt: existing?.createdAt ?? new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          entries.set(model.id, model);
          emit(
            modelPayload(
              { modelType: "entry", data: model },
              { type: "upsert", created: existing == null },
            ),
          );
          return model as T;
        }

        case "entry_delete": {
          const request = payload as EntryDeleteReq | undefined;
          if (!request?.id) throw new RpcError("validation", "id is required");
          const existing = entries.get(request.id);
          if (existing) {
            entries.delete(request.id);
            emit(modelPayload({ modelType: "entry", data: existing }, { type: "delete" }));
          }
          return undefined as T;
        }

        case "settings_get":
          return settings as T;

        case "benchmark_run_list":
        case "benchmark_task_catalog":
          return [] as T;

        case "benchmark_settings_get":
          return {
            sourceHome: null,
            dshExe: null,
            runnerPath: null,
            artifactRoot: null,
            defaultPreset: null,
            defaultTimeoutMs: null,
            retainRuns: 10,
          } satisfies BenchmarkSettings as T;

        case "benchmark_run_get":
        case "benchmark_run_start":
        case "benchmark_run_cancel":
        case "benchmark_run_delete":
        case "benchmark_artifact_read":
        case "benchmark_run_open_directory":
        case "benchmark_settings_set":
        case "benchmark_profile_inspect":
          throw new RpcError("unsupported", "benchmark runs require the Tauri desktop host");

        case "settings_set": {
          const request = payload as SettingsSetReq | undefined;
          if (!request?.settings) throw new RpcError("validation", "settings are required");
          settings = request.settings;
          emit(
            modelPayload(
              { modelType: "settings", data: settings },
              { type: "upsert", created: true },
            ),
          );
          return settings as T;
        }

        case "test_preset_list":
          return Array.from(testPresets.values()) as T;

        case "test_preset_upsert": {
          const request = payload as TestPresetUpsertReq | undefined;
          if (!request?.preset) throw new Error("preset is required");
          const input = request.preset;
          const existing = input.id ? testPresets.get(input.id) : undefined;
          if (existing?.isDefault && input.name.trim() !== existing.name) {
            throw new RpcError("validation", "默认预设不能改名");
          }
          const preset: TestPreset = {
            id: existing?.id ?? input.id ?? crypto.randomUUID(),
            name: input.name.trim(),
            agentMode: input.agentMode,
            permission: input.permission,
            terminalVersion: input.terminalVersion,
            isDefault: existing?.isDefault ?? false,
            plugins: input.plugins ?? [],
            runMode: input.runMode ?? "desktop",
            createdAt: existing?.createdAt ?? new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          testPresets.set(preset.id, preset);
          emit(
            modelPayload(
              { modelType: "test_preset", data: preset },
              { type: "upsert", created: existing == null },
            ),
          );
          return preset as T;
        }

        case "test_preset_delete": {
          const request = payload as TestPresetDeleteReq | undefined;
          if (!request?.id) throw new Error("id is required");
          const existing = testPresets.get(request.id);
          if (!existing) return undefined as T;
          if (existing.isDefault) throw new RpcError("validation", "默认预设不能删除");
          testPresets.delete(request.id);
          emit(modelPayload({ modelType: "test_preset", data: existing }, { type: "delete" }));
          return undefined as T;
        }

        case "database_info":
          return { path: null, directory: null } satisfies DatabaseInfo as T;

        case "pick_directory":
          throw new RpcError("unsupported", "浏览器预览不支持原生文件夹选择，请在桌面宿主里使用");

        case "open_database_directory":
          throw new RpcError("unsupported", "浏览器预览没有本地配置文件");

        case "system_status":
          return {
            platform: "browser",
            arch: "webview",
            osVersion: null,
            checks: [
              ["node", "Node.js"],
              ["npm", "npm"],
              ["pnpm", "pnpm"],
              ["git", "Git"],
              ["dsh", "dsh"],
              ["cargo", "Cargo"],
            ].map(([id, name]) => ({
              id,
              name,
              state: "unknown" as const,
              version: null,
              detail: "浏览器预览无法检测本机命令，请在桌面宿主中查看",
            })),
          } satisfies SystemStatus as T;

        default:
          throw new RpcError("unknown_command", `unknown command: ${cmd}`);
      }
    },

    listen<T>(event: string, callback: (payload: T) => void): Unsubscribe {
      const set = listeners.get(event) ?? new Set<Listener>();
      listeners.set(event, set);
      const listener: Listener = (payload) => callback(payload as T);
      set.add(listener);
      return () => set.delete(listener);
    },
  };
}
