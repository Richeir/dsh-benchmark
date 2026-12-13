import { describe, expect, it } from "vitest";
import type {
  AnyModel,
  Entry,
  ModelChange,
  ModelPayload,
  Settings,
  TestPreset,
  Workspace,
} from "@app/shared";
import { ModelStore } from "../src/index.ts";

const workspace = (id: string, name = id): Workspace => ({
  id,
  name,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

const entry = (id: string, workspaceId: string, title = id): Entry => ({
  id,
  workspaceId,
  title,
  body: "",
  sortPriority: 0,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

const settings = (theme = "dark"): Settings => ({
  theme,
  lastWorkspaceId: null,
  dshOpsSourceDir: null,
  dshLiveCompactSourceDir: null,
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
  it("replaceWorkspaces populates the workspaces bucket", () => {
    const store = new ModelStore();
    store.replaceWorkspaces([workspace("w1"), workspace("w2")]);
    expect(Object.keys(store.getSnapshot().workspaces)).toEqual(["w1", "w2"]);
  });

  it("replaceEntriesForWorkspace replaces only that workspace's entries", () => {
    const store = new ModelStore();
    store.replaceEntriesForWorkspace("w1", [entry("e1", "w1"), entry("e2", "w1")]);
    store.replaceEntriesForWorkspace("w1", [entry("e3", "w1")]);
    const entries = store.getSnapshot().entries;
    expect(entries.e1).toBeUndefined();
    expect(entries.e2).toBeUndefined();
    expect(entries.e3).toBeDefined();
  });

  it("replaceEntriesForWorkspace keeps entries of other workspaces", () => {
    const store = new ModelStore();
    store.replaceEntriesForWorkspace("w1", [entry("keep", "w2")]);
    store.replaceEntriesForWorkspace("w1", [entry("fresh", "w1")]);
    const entries = store.getSnapshot().entries;
    expect(entries.keep).toBeDefined();
    expect(entries.fresh).toBeDefined();
  });

  it("replaceSettings sets settings", () => {
    const store = new ModelStore();
    store.replaceSettings(settings("light"));
    expect(store.getSnapshot().settings?.theme).toBe("light");
  });

  it("applyPayloads upserts a workspace", () => {
    const store = new ModelStore();
    store.applyPayloads([
      payload({ modelType: "workspace", data: workspace("w1") }, { type: "upsert", created: true }),
    ]);
    expect(store.getSnapshot().workspaces.w1).toBeDefined();
  });

  it("applyPayloads deleting a workspace prunes its entries", () => {
    const store = new ModelStore();
    store.replaceEntriesForWorkspace("w1", [entry("e1", "w1"), entry("e2", "w2")]);
    store.applyPayloads([
      payload({ modelType: "workspace", data: workspace("w1") }, { type: "delete" }),
    ]);
    const snap = store.getSnapshot();
    expect(snap.workspaces.w1).toBeUndefined();
    expect(snap.entries.e1).toBeUndefined();
    expect(snap.entries.e2).toBeDefined();
  });

  it("applyPayloads upserts then deletes an entry", () => {
    const store = new ModelStore();
    store.applyPayloads([
      payload({ modelType: "entry", data: entry("e1", "w1") }, { type: "upsert", created: true }),
    ]);
    expect(store.getSnapshot().entries.e1).toBeDefined();
    store.applyPayloads([
      payload({ modelType: "entry", data: entry("e1", "w1") }, { type: "delete" }),
    ]);
    expect(store.getSnapshot().entries.e1).toBeUndefined();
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

  it("skips workspace and entry payloads whose id is an unsafe key", () => {
    const store = new ModelStore();
    store.applyPayloads([
      payload({ modelType: "workspace", data: workspace("w1") }, { type: "upsert", created: true }),
      payload({ modelType: "workspace", data: workspace("constructor") }, { type: "upsert", created: true }),
      payload({ modelType: "entry", data: entry("e1", "w1") }, { type: "upsert", created: true }),
      payload({ modelType: "entry", data: entry("prototype", "w1") }, { type: "upsert", created: true }),
    ]);
    const snap = store.getSnapshot();
    expect(Object.keys(snap.workspaces)).toEqual(["w1"]);
    expect(Object.keys(snap.entries)).toEqual(["e1"]);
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
      payload({ modelType: "workspace", data: workspace("w1") }, { type: "upsert", created: true }),
      payload({ modelType: "entry", data: entry("e1", "w1") }, { type: "upsert", created: true }),
    ]);
    expect(calls).toBe(1);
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