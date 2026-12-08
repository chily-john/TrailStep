import { TrailStepFailureError } from "../../../../../contracts/failures/failures.js";

/**
 * Provider rate-limit (HTTP 429) detection for working-agent output.
 *
 * A provider CLI can exit `0` and still report a rate limit as its answer: pi
 * writes a JSONL transcript whose final `message` has `stopReason: "error"`
 * and an `errorMessage` such as `429: {"type":"rate_limit_error",...}`, and
 * Claude writes an envelope with `is_error: true`. Parsing that transcript as
 * the step's answer turns a transient provider limit into a deterministic
 * schema violation ("failed output validation after 3 format attempts"), so
 * the working agent burns its retries and every fallback target on something
 * that only needed a pause.
 *
 * Detection is deliberately narrow: a rate-limit token alone is NOT enough,
 * because a legitimate architecture answer may discuss rate limiting. The
 * line must also carry a provider ERROR marker (`stopReason: "error"`,
 * `is_error: true`, `subtype: "error…"`, …). `rawErrorChannel` is reserved for
 * stderr, where every line is already an error signal.
 */
const MAX_SCAN_CHARS = 200_000;
const MAX_DETAIL_CHARS = 300;

const RATE_LIMIT_TOKENS =
  /\b429\b|rate[\s_-]?limit|too many requests|resource[_ ]exhausted|overloaded|quota (?:exceeded|exhausted)/iu;

const STRUCTURED_ERROR_MARKERS: readonly RegExp[] = [
  /"stopReason"\s*:\s*"error"/iu,
  /"is_error"\s*:\s*true/u,
  /"subtype"\s*:\s*"(?:error[^"]*)"/iu,
  /"type"\s*:\s*"(?:error|rate_limit_error)"/iu,
  /"status"\s*:\s*"(?:error|rate_limited)"/iu,
];

const MESSAGE_FIELDS: readonly string[] = [
  "errorMessage",
  "finalError",
  "error",
  "message",
  "result",
  "detail",
];

export interface ProviderRateLimitOptions {
  /**
   * Treat every scanned line as an error channel. Only stderr qualifies: the
   * provider wrote it to the error stream, so a rate-limit token is enough.
   */
  readonly rawErrorChannel?: boolean;
}

/**
 * Returns a short provider-supplied description when `text` reports a
 * provider rate limit, or `undefined` when it does not.
 */
export function detectProviderRateLimit(
  text: string | undefined,
  options: ProviderRateLimitOptions = {},
): string | undefined {
  if (text === undefined) {
    return undefined;
  }
  const scanned = text.length > MAX_SCAN_CHARS ? text.slice(-MAX_SCAN_CHARS) : text;
  const lines = scanned.split("\n");
  // Scan newest first: the provider's final error line is the signal, and
  // earlier transcript lines may quote unrelated text.
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] ?? "").trim();
    if (line.length === 0 || !RATE_LIMIT_TOKENS.test(line)) {
      continue;
    }
    if (options.rawErrorChannel !== true && !hasStructuredErrorMarker(line)) {
      continue;
    }
    return describeRateLimitLine(line);
  }
  return undefined;
}

/** True when a failure came from provider rate-limit detection. */
export function isProviderRateLimitFailure(failure: {
  readonly code: string;
  readonly details?: unknown;
}): boolean {
  if (failure.code !== "agent_provider_failed") {
    return false;
  }
  const details = failure.details;
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { readonly rateLimited?: unknown }).rateLimited === true
  );
}

export interface ProviderRateLimitFailureInput {
  readonly stepId: string;
  readonly target: string;
  readonly phase: "work" | "format";
  /** Rate-limited attempts observed for this phase. */
  readonly attempts: number;
  /** Short provider description of the limit. */
  readonly detail: string;
  readonly provider?: string;
  readonly model?: string;
  readonly sessionId?: string;
  readonly attempt?: number;
}

/**
 * Builds the failure for a provider rate limit.
 *
 * The code stays `agent_provider_failed` — the provider failed, nothing about
 * the step's output contract did — while `details.rateLimited` makes the
 * failure recognizable both to `isTransientWorkingAgentFailure` (same-target
 * retry with backoff) and to an operator reading the attempt trail. The
 * message names the rate limit so it is never misreported as invalid output.
 */
export function providerRateLimitFailure(
  input: ProviderRateLimitFailureInput,
): TrailStepFailureError {
  const detail = truncate(input.detail, MAX_DETAIL_CHARS);
  return new TrailStepFailureError({
    code: "agent_provider_failed",
    message: `Working agent step ${input.stepId} target '${input.target}' was rate limited by the provider during the ${input.phase} phase after ${input.attempts} attempt(s): ${detail}`,
    details: {
      phase: input.phase,
      rateLimited: true,
      provider: input.provider ?? input.target,
      target: input.target,
      attempts: input.attempts,
      rateLimitDetail: detail,
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    },
  });
}

function hasStructuredErrorMarker(line: string): boolean {
  return STRUCTURED_ERROR_MARKERS.some((marker) => marker.test(line));
}

/**
 * Extracts the provider's own words from an error line when the line is JSON
 * (or a JSONL transcript entry), falling back to the line itself.
 */
function describeRateLimitLine(line: string): string {
  const parsed = parseJson(line);
  if (parsed !== undefined) {
    const field = findMessageField(parsed);
    if (field !== undefined) {
      return truncate(field, MAX_DETAIL_CHARS);
    }
  }
  return truncate(line, MAX_DETAIL_CHARS);
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

function findMessageField(value: unknown, depth = 0): string | undefined {
  if (depth > 3 || typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const field of MESSAGE_FIELDS) {
    const candidate = record[field];
    if (typeof candidate === "string" && RATE_LIMIT_TOKENS.test(candidate)) {
      return candidate;
    }
  }
  for (const candidate of Object.values(record)) {
    const nested = findMessageField(candidate, depth + 1);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function truncate(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}
