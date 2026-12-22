import { createMemoryPlatform } from "./memory";
import { createTauriPlatform } from "./tauri";

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const platform = isTauri ? createTauriPlatform() : createMemoryPlatform();

export { createMemoryPlatform, createTauriPlatform };
export { RpcError, normalizeRpcError } from "./error";
export * from "./types";
