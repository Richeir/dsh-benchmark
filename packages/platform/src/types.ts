export type RpcPayload = Record<string, unknown>;

export type Unsubscribe = () => void;

export interface WindowControls {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  startDragging(): Promise<void>;
  onResized(callback: () => void): Unsubscribe;
}

export interface PlatformCapabilities {
  readonly modelEvents: boolean;
  readonly benchmark: boolean;
  readonly windowControls: boolean;
}

export interface Platform {
  readonly windowLabel: string;
  readonly capabilities: PlatformCapabilities;
  readonly windowControls?: WindowControls;

  /** Runs one command. Rejects with an {@link RpcError} (see `./error`). */
  rpc<T>(cmd: string, payload?: RpcPayload): Promise<T>;
  listen<T>(event: string, callback: (payload: T) => void): Unsubscribe;
}
