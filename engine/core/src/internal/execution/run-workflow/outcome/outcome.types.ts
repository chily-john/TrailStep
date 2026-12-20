import type { Event } from "../../../../contracts/events/events.types.js";

/**
 * The run-scoped inputs every outcome decision needs: identity, the event
 * trail, and the two emit seams (strict and best-effort).
 */
export interface RunOutcomeContext {
  readonly runId: string;
  readonly runDir: string;
  readonly workflowId: string;
  readonly events: readonly Event[];
  readonly emit: (event: Event) => Promise<void>;
  readonly emitBestEffort: (event: Event) => Promise<void>;
}
