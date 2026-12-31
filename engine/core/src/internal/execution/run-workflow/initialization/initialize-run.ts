import { basename } from "node:path";

import type { Event, WorkflowStartedPayload } from "../../../../contracts/events/events.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { coerceScalarStrings, normalizeShape } from "../../../authoring/shape/shape.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { createRunDirectory, readRunEvents } from "../../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../../run-store/events/events.js";
import { createWorkflowStartedProvenance } from "../invocation/invocation.js";
import { resolveAndValidateRunCwds } from "./cwd.js";

export interface InitializeRunOptions {
  readonly workflow: Pick<Workflow, "id" | "input" | "inputShape">;
  readonly resume?: { readonly runDir: string };
  readonly retry?: { readonly runDir: string; readonly kind?: "manual" | "automatic" | undefined };
  readonly continue?: { readonly runDir: string };
  readonly input?: PlainObject;
  readonly runName?: string;
  readonly runsRoot?: string;
  readonly projectCwd?: string;
  readonly cwd?: string;
}

export async function initializeRun<TOptions extends InitializeRunOptions>(
  options: TOptions,
): Promise<{
  readonly runId: string;
  readonly runName: string;
  readonly runDir: string;
  readonly previousEvents: readonly Event[];
}> {
  const existingRunDir =
    options.resume?.runDir ?? options.retry?.runDir ?? options.continue?.runDir;
  if (existingRunDir) {
    const previousEvents = await readRunEvents(existingRunDir);
    const startedEvent = previousEvents.find((event) => event.type === "workflow.started");
    const fallbackRunId = startedEvent?.runId ?? basename(existingRunDir);
    const startedRunName = startedEvent?.payload.runName;
    return {
      runId: fallbackRunId,
      runName:
        typeof startedRunName === "string" && startedRunName.length > 0
          ? startedRunName
          : fallbackRunId,
      runDir: existingRunDir,
      previousEvents,
    };
  }

  const { projectCwd, cwd } = await resolveAndValidateRunCwds(options);
  const runName = options.runName;
  if (runName === undefined) {
    throw new Error("Expected runName for a new workflow run.");
  }
  // The new-run branch is the only path that reaches `createRunDirectory`.
  // Resume/retry/continue returned above, so their existing trail is never
  // rewritten. The creation seam stages the run's first `workflow.started`
  // event instead of a track snapshot; it is published atomically with the
  // directory before the lock is acquired.
  const inputSchema = options.workflow.inputShape
    ? normalizeShape(options.workflow.inputShape)
    : options.workflow.input;
  const stagedInput = (
    inputSchema === undefined
      ? options.input
      : coerceScalarStrings(options.input, inputSchema.jsonSchema)
  ) as PlainObject | undefined;
  const provenance = createWorkflowStartedProvenance({ projectCwd, cwd });
  let stagedEvent: Event | undefined;
  const { runId, runDir } = await createRunDirectory({
    cwd: projectCwd,
    runName,
    runsRoot: options.runsRoot,
    initialEvent: ({ runId: createdRunId }) => {
      stagedEvent = createEvent({
        runId: createdRunId,
        workflowId: options.workflow.id,
        type: "workflow.started",
        payload: {
          input: stagedInput as PlainObject,
          runName,
          ...(provenance === undefined ? {} : { provenance }),
        } satisfies WorkflowStartedPayload,
      });
      return stagedEvent;
    },
  });
  return {
    runId,
    runName,
    runDir,
    previousEvents: stagedEvent === undefined ? [] : [stagedEvent],
  };
}
