export type RpcPayload = Record<string, unknown>;

export type Unsubscribe = () => void;

export interface PlatformCapabilities {
  readonly modelEvents: boolean;
  readonly benchmark: boolean;
}

export interface Platform {
  readonly windowLabel: string;
  readonly capabilities: PlatformCapabilities;

  /** Runs one command. Rejects with an {@link RpcError} (see `./error`). */
  rpc<T>(cmd: string, payload?: RpcPayload): Promise<T>;
  listen<T>(event: string, callback: (payload: T) => void): Unsubscribe;
}
