import type { authoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { reduceDashboardEvents } from "./reducer";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

// Same millisecond, as in a real trail (`step.completed` followed by the next
// `step.started`). The ids sort the opposite way lexically, so a timestamp+id
// sort would reverse the durable append order.
const stepCompletedEvent = {
  id: "evt_cc687cd1-1111-4000-8000-000000000000",
  runId: "run-a",
  workflowId: "local-dashboard",
  type: "step.completed",
  timestamp: "2026-01-02T03:04:05.000Z",
  schemaVersion: "v0",
  payload: {},
} as const satisfies Event;

const nextStepStartedEvent = {
  id: "evt_2055cf1b-2222-4000-8000-000000000000",
  runId: "run-a",
  workflowId: "local-dashboard",
  type: "step.started",
  stepId: "inspect",
  timestamp: "2026-01-02T03:04:05.000Z",
  schemaVersion: "v0",
  payload: {},
} as const satisfies Event;

describe("dashboard event reducer", () => {
  it("keeps the trail append order for same-millisecond events and de-duplicates by id", () => {
    const state = reduceDashboardEvents(
      { rows: [] },
      {
        type: "events.received",
        events: [stepCompletedEvent, nextStepStartedEvent, stepCompletedEvent],
      },
    );

    expect(state.rows).toEqual([
      {
        id: stepCompletedEvent.id,
        timestamp: "2026-01-02T03:04:05.000Z",
        type: "step.completed",
        stepId: undefined,
      },
      {
        id: nextStepStartedEvent.id,
        timestamp: "2026-01-02T03:04:05.000Z",
        type: "step.started",
        stepId: "inspect",
      },
    ]);
  });

  it("appends later streamed events after existing rows regardless of id order", () => {
    const first = reduceDashboardEvents(
      { rows: [] },
      { type: "events.received", events: [stepCompletedEvent] },
    );
    const second = reduceDashboardEvents(first, {
      type: "events.received",
      events: [nextStepStartedEvent],
    });

    expect(second.rows.map((row) => row.type)).toEqual(["step.completed", "step.started"]);
  });
});
