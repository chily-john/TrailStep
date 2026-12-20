import type { Event } from "../../contracts/events/events.types.js";

/**
 * Outcome of parsing one `events.jsonl` line through the single event-line
 * guard. Readers map the two failure reasons to their own diagnostics and
 * budgets; no reader re-implements JSON parsing or event-shape validation.
 */
type EventLineParseResult =
  | { readonly ok: true; readonly event: Event }
  | { readonly ok: false; readonly reason: "malformed-json" | "non-event-shape" };

/**
 * Parse and shape-check one event line as the single durable-event reader guard.
 *
 * D5 leniency: the guard checks only the envelope fields every recorded event
 * has always carried (`id`, string `type`, `timestamp`, object `payload`). It
 * never checks `type` against a closed membership registry, so unknown and
 * legacy event types stay readable; per-type payload schema/registry is
 * deferred.
 */
export function parseEventLine(line: string): EventLineParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // A torn line (crash or power loss mid-append) must never invalidate the
    // rest of the trail. Recovery paths replay this file; refusing to read it
    // turns a recoverable run into a permanently bricked one.
    return { ok: false, reason: "malformed-json" };
  }
  if (!isEventLike(parsed)) {
    return { ok: false, reason: "non-event-shape" };
  }
  return { ok: true, event: parsed };
}

function isEventLike(value: unknown): value is Event {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as {
    readonly id?: unknown;
    readonly type?: unknown;
    readonly timestamp?: unknown;
    readonly payload?: unknown;
  };
  return (
    typeof candidate.id === "string" &&
    typeof candidate.type === "string" &&
    typeof candidate.timestamp === "string" &&
    typeof candidate.payload === "object" &&
    candidate.payload !== null
  );
}
