import type {
  AppMetadata,
  DatabaseInfo,
  PluginDiagnostics,
  PluginStatus,
  BenchmarkSettings,
  ModelPayload,
  Settings,
  SettingsSetReq,
  SystemStatus,
  TestPreset,
  TestPresetDeleteReq,
  TestPresetUpsertReq,
} from "@app/shared";
import { RpcError } from "./error";
import type { Platform, RpcPayload, Unsubscribe } from "./types";

type Listener = (payload: unknown) => void;

export function createMemoryPlatform(): Platform {
  const listeners = new Map<string, Set<Listener>>();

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
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  let settings: Settings = {
    theme: "dark",
    dshInstallDir: null,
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

  function pluginStatus(id: string, sourceDir: string | null, entryFile: string): PluginStatus {
    return {
      id,
      name: id,
      sourceDir,
      configured: sourceDir !== null,
      directoryExists: false,
      hasPackageJson: false,
      version: null,
      entryFile,
      entryExists: false,
      hasCordisPatch: false,
    };
  }

  return {
    windowLabel: "memory",
    capabilities: { modelEvents: true, benchmark: false },

    async rpc<T>(cmd: string, payload?: RpcPayload): Promise<T> {
      switch (cmd) {
        case "app_metadata":
          return {
            appVersion: "0.1.0-memory",
            schemaVersion: 3,
            capabilities: ["memory"],
          } satisfies AppMetadata as T;

        case "settings_get":
          return settings as T;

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
              ["pwsh", "PowerShell 7"],
              ["bash", "Bash"],
            ].map(([id, name]) => ({
              id,
              name,
              state: "unknown" as const,
              version: null,
              detail: "浏览器预览无法检测本机命令，请在桌面宿主中查看",
            })),
          } satisfies SystemStatus as T;

        case "plugin_diagnostics":
          return {
            plugins: [
              pluginStatus("dsh-ops", settings.dshOpsSourceDir, "lib/index.js"),
              pluginStatus("dsh-live-compact", settings.dshLiveCompactSourceDir, "shell.js"),
            ],
            envWarnings: [],
          } satisfies PluginDiagnostics as T;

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
        case "benchmark_export_session":
        case "benchmark_run_events":
        case "benchmark_performance":
          throw new RpcError("unsupported", "benchmark runs require the Tauri desktop host");

        case "plugin_build_install":
          throw new RpcError("unsupported", "浏览器预览不支持本地编译安装，请在桌面宿主中操作");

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