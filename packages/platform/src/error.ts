/**
 * Structured error thrown by every host's `rpc`. The Rust router returns
 * `{ code, message, details?, retryable? }`; this normalizes whatever the
 * underlying transport rejects with (a structured object, a legacy
 * `"code: message"` string, or a plain `Error`) into one shape so callers can
 * branch on `code` without caring about the host.
 */
export class RpcError extends Error {
  readonly code: string;
  readonly details: unknown;
  readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    options: { details?: unknown; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }
}

/** Shape the Rust router serializes when a command rejects. */
interface SerializedRpcError {
  code?: unknown;
  message?: unknown;
  details?: unknown;
  retryable?: unknown;
}

export function normalizeRpcError(error: unknown): RpcError {
  if (error instanceof RpcError) return error;

  if (typeof error === "object" && error !== null) {
    const { code, message, details, retryable } = error as SerializedRpcError;
    return new RpcError(
      typeof code === "string" ? code : "unknown",
      typeof message === "string" ? message : JSON.stringify(error),
      { details, retryable: retryable === true },
    );
  }

  if (typeof error === "string") {
    // Legacy contract: the router flattened errors to `"code: message"`.
    const separator = error.indexOf(": ");
    if (separator > 0) {
      return new RpcError(error.slice(0, separator), error.slice(separator + 2));
    }
    return new RpcError("unknown", error);
  }

  return new RpcError(
    "unknown",
    error instanceof Error ? error.message : String(error),
  );
}