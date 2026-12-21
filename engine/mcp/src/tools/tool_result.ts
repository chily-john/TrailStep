/** Shared MCP tool error result payload: the CLI machine error envelope. */
export interface ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: Record<string, unknown>;
  };
}

export function errorEnvelope(
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): ErrorEnvelope {
  return { error: { code, message, details } };
}

/**
 * Structured failure payload (CLI error envelope) surfaced by the server as an
 * `isError` MCP tool result whose text is the JSON payload.
 */
export class ToolReportError extends Error {
  readonly payload: unknown;

  constructor(payload: unknown) {
    super("tool reported a failed result");
    this.payload = payload;
  }
}
