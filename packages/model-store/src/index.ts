import type { ModelPayload, Settings } from "@app/shared";

export interface ModelState {
  settings: Settings | null;
}

const initialState = (): ModelState => ({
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

  replaceSettings(settings: Settings) {
    this.#commit({ ...this.#state, settings });
  }

  applyPayloads(payloads: ModelPayload[]) {
    if (payloads.length === 0) return;

    let next: ModelState = this.#state;
    let changed = false;

    for (const payload of payloads) {
      const { model, change } = payload;

      if (model.modelType === "settings") {
        next = { ...next, settings: change.type === "delete" ? null : model.data };
        changed = true;
      }
      // `test_preset` payloads flow through the outbox and `model_writes`, but
      // the presets page keeps its own local list; the store has no bucket.
    }

    if (changed) this.#commit(next);
  }

  #commit(next: ModelState) {
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }
}