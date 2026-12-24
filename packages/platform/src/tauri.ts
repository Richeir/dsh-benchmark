import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { normalizeRpcError } from "./error";
import type { Platform, RpcPayload, Unsubscribe } from "./types";

function toSyncUnsubscribe(pending: Promise<Unsubscribe>): Unsubscribe {
  let unlisten: Unsubscribe | null = null;
  let cancelled = false;

  pending
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    })
    .catch((error) => console.error("Failed to subscribe to host event", error));

  return () => {
    cancelled = true;
    unlisten?.();
    unlisten = null;
  };
}

export function createTauriPlatform(): Platform {
  const appWindow = getCurrentWebviewWindow();
  const windowLabel = appWindow.label;

  return {
    windowLabel,
    capabilities: { modelEvents: true, benchmark: true, windowControls: true },
    windowControls: {
      minimize: () => appWindow.minimize(),
      toggleMaximize: () => appWindow.toggleMaximize(),
      close: () => appWindow.close(),
      isMaximized: () => appWindow.isMaximized(),
      startDragging: () => appWindow.startDragging(),
      onResized: (callback) => toSyncUnsubscribe(appWindow.onResized(() => callback())),
    },

    async rpc<T>(cmd: string, payload?: RpcPayload): Promise<T> {
      try {
        return await invoke<T>("rpc", { cmd, payload: payload ?? {} });
      } catch (error) {
        throw normalizeRpcError(error);
      }
    },

    listen<T>(event: string, callback: (payload: T) => void): Unsubscribe {
      return toSyncUnsubscribe(
        listen<T>(event, (eventPayload) => callback(eventPayload.payload)),
      );
    },
  };
}
