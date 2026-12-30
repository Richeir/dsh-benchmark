import { describe, expect, it } from "vitest";
import type { AnyModel, ModelChange, ModelPayload, Settings, TestPreset } from "@app/shared";
import { ModelStore } from "../src/index.ts";

const settings = (theme = "dark"): Settings => ({
  theme,
  dshInstallDir: null,
  dshOpsSourceDir: null,
  dshLiveCompactSourceDir: null,
  mcpEnabled: true,
  mcpPort: 9421,
});

const preset = (): TestPreset => ({
  id: "p1",
  name: "Default",
  agentMode: "standard",
  permission: "full",
  terminalVersion: "powershell5",
  isDefault: true,
  plugins: [],
  runMode: "desktop",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

const payload = (model: AnyModel, change: ModelChange): ModelPayload => ({
  model,
  change,
  updateSource: { type: "window", label: "test" },
});

describe("ModelStore", () => {
  it("replaceSettings sets settings", () => {
    const store = new ModelStore();
    store.replaceSettings(settings("light"));
    expect(store.getSnapshot().settings?.theme).toBe("light");
  });

  it("applyPayloads sets and clears settings", () => {
    const store = new ModelStore();
    store.applyPayloads([
      payload({ modelType: "settings", data: settings("dark") }, { type: "upsert", created: true }),
    ]);
    expect(store.getSnapshot().settings?.theme).toBe("dark");
    store.applyPayloads([
      payload({ modelType: "settings", data: settings("dark") }, { type: "delete" }),
    ]);
    expect(store.getSnapshot().settings).toBeNull();
  });

  it("ignores test_preset payloads because the store has no preset bucket", () => {
    const store = new ModelStore();
    const before = store.getSnapshot();
    store.applyPayloads([
      payload({ modelType: "test_preset", data: preset() }, { type: "upsert", created: true }),
    ]);
    expect(store.getSnapshot()).toBe(before);
  });

  it("notifies subscribers once per batch", () => {
    const store = new ModelStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.applyPayloads([
      payload({ modelType: "settings", data: settings("dark") }, { type: "upsert", created: true }),
      payload({ modelType: "settings", data: settings("light") }, { type: "upsert", created: false }),
    ]);
    expect(calls).toBe(1);
    expect(store.getSnapshot().settings?.theme).toBe("light");
  });

  it("does not commit on an empty batch", () => {
    const store = new ModelStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.applyPayloads([]);
    expect(calls).toBe(0);
  });
});