import type { Event } from "../../../contracts/events/events.types.js";
import type { PlainObject } from "../../../json/json.js";
import { isPlainObject } from "../../../json/json.js";

/**
 * Reads a payload field off a run event, returning it when present and shaped
 * like a plain object; undefined when the field is missing or not a plain object.
 *
 * Lives in the runtime events layer because it is an event-payload reader; the
 * canonical plain-object guard itself stays in the json guards module.
 */
export function readPlainPayload(event: Event, key: string): PlainObject | undefined {
  const value = event.payload[key];
  return isPlainObject(value) ? value : undefined;
}
