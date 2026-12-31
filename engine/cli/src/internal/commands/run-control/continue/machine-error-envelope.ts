export function parseMachineErrorEnvelope(text: string):
  | {
      readonly code: string;
      readonly message: string;
      readonly details?: unknown;
    }
  | undefined {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        continue;
      }
      const error = (parsed as { readonly error?: unknown }).error;
      if (typeof error !== "object" || error === null || Array.isArray(error)) {
        continue;
      }
      const record = error as Record<string, unknown>;
      if (typeof record.code === "string" && typeof record.message === "string") {
        return {
          code: record.code,
          message: record.message,
          ...(record.details === undefined ? {} : { details: record.details }),
        };
      }
    } catch {
      // Not a JSON machine envelope line; keep scanning.
    }
  }
  return undefined;
}
