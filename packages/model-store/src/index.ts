import type { Entry, ModelPayload, Settings, Workspace } from "@app/shared";

export interface ModelState {
  workspaces: Record<string, Workspace>;
  entries: Record<string, Entry>;
  settings: Settings | null;
}

const initialState = (): ModelState => ({
  workspaces: {},
  entries: {},
  settings: null,
});

export class ModelStore {
  #state = initialState();
  #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): ModelState => this.#state;

  replaceWorkspaces(workspaces: Workspace[]) {
    const next: ModelState = {
      ...this.#state,
      workspaces: Object.fromEntries(workspaces.map((workspace) => [workspace.id, workspace])),
    };
    this.#commit(next);
  }

  replaceEntriesForWorkspace(workspaceId: string, entries: Entry[]) {
    const remaining = Object.values(this.#state.entries).filter(
      (entry) => entry.workspaceId !== workspaceId,
    );
    const incoming = entries.map((entry) => [entry.id, entry] as const);
    const next: ModelState = {
      ...this.#state,
      entries: Object.fromEntries([
        ...remaining.map((entry) => [entry.id, entry] as const),
        ...incoming,
      ]),
    };
    this.#commit(next);
  }

  replaceSettings(settings: Settings) {
    this.#commit({ ...this.#state, settings });
  }

  applyPayloads(payloads: ModelPayload[]) {
    if (payloads.length === 0) return;

    let next: ModelState = this.#state;
    let changed = false;

    for (const payload of payloads) {
      const { model, change } = payload;

      if (model.modelType === "workspace") {
        if (this.#isUnsafeKey(model.data.id)) continue;
        if (change.type === "delete") {
          const entries = { ...next.entries };
          for (const [id, entry] of Object.entries(entries)) {
            if (entry.workspaceId === model.data.id) delete entries[id];
          }
          const workspaces = { ...next.workspaces };
          delete workspaces[model.data.id];
          next = { ...next, workspaces, entries };
        } else {
          next = {
            ...next,
            workspaces: { ...next.workspaces, [model.data.id]: model.data },
          };
        }
        changed = true;
        continue;
      }

      if (model.modelType === "entry") {
        if (this.#isUnsafeKey(model.data.id)) continue;
        const entries = { ...next.entries };
        if (change.type === "delete") delete entries[model.data.id];
        else entries[model.data.id] = model.data;
        next = { ...next, entries };
        changed = true;
        continue;
      }

      if (model.modelType === "settings") {
        next = { ...next, settings: change.type === "delete" ? null : model.data };
        changed = true;
      }
    }

    if (changed) this.#commit(next);
  }

  #commit(next: ModelState) {
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }

  #isUnsafeKey(key: string) {
    return key === "__proto__" || key === "constructor" || key === "prototype";
  }
}
