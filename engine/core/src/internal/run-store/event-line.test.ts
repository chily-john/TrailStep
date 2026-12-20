import { describe, expect, it } from "vitest";

import { parseEventLine } from "./event-line.js";

describe("parseEventLine", () => {
  it("parses an event-shaped line into the event record", () => {
    const event = {
      id: "evt_known",
      runId: "run-1",
      workflowId: "workflow-1",
      type: "step.started",
      timestamp: "2026-01-01T00:00:00.000Z",
      schemaVersion: "v0",
      payload: { stepIndex: 1 },
    };
    const parsed = parseEventLine(JSON.stringify(event));
    expect(parsed).toEqual({ ok: true, event });
  });

  it("keeps D5 open-string leniency for unknown and legacy event types and payloads", () => {
    const legacyLine = JSON.stringify({
      id: "evt_legacy",
      type: "legacy.runAnnotation",
      timestamp: "2026-01-01T00:00:00.000Z",
      payload: { legacyField: { nested: true } },
    });

    const parsed = parseEventLine(legacyLine);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.event.type).toBe("legacy.runAnnotation");
    expect(parsed.event.payload).toEqual({ legacyField: { nested: true } });
    expect("schemaVersion" in parsed.event).toBe(false);
  });

  it("separates malformed JSON from a JSON value that is not event-shaped", () => {
    expect(parseEventLine("{not json")).toEqual({ ok: false, reason: "malformed-json" });
    expect(parseEventLine(JSON.stringify({ hello: "world" }))).toEqual({
      ok: false,
      reason: "non-event-shape",
    });
    expect(parseEventLine("null")).toEqual({ ok: false, reason: "non-event-shape" });
    expect(
      parseEventLine(
        JSON.stringify({
          id: "evt_missing_payload",
          type: "step.started",
          timestamp: "2026-01-01T00:00:00.000Z",
          payload: null,
        }),
      ),
    ).toEqual({ ok: false, reason: "non-event-shape" });
  });
});
