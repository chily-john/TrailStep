import type { authoring } from "@trailstep/core";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export interface DashboardEventRow {
  readonly id: string;
  readonly timestamp: string;
  readonly type: Event["type"];
  readonly stepId?: string;
}

export interface DashboardEventsState {
  readonly rows: readonly DashboardEventRow[];
}

export type DashboardEventsAction = {
  readonly type: "events.received";
  readonly events: readonly Event[];
};

export function reduceDashboardEvents(
  state: DashboardEventsState,
  action: DashboardEventsAction,
): DashboardEventsState {
  // Map preserves insertion order, which is the durable trail append order the
  // SSE stream delivers. Never re-sort by timestamp or random event id: two
  // events can share a millisecond, and their trail order is authoritative.
  const rowsById = new Map(state.rows.map((row) => [row.id, row]));

  for (const event of action.events) {
    if (rowsById.has(event.id)) {
      continue;
    }

    rowsById.set(event.id, {
      id: event.id,
      timestamp: event.timestamp,
      type: event.type,
      stepId: event.stepId,
    });
  }

  return {
    rows: [...rowsById.values()],
  };
}
