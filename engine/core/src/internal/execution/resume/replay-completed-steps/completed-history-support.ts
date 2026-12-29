import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, ParallelNode, StepNode } from "../../../authoring/step/step.js";
import {
  firstPromptPhase,
  getStepPhases,
  hasPromptPhase,
  isParallelNode,
} from "../../../authoring/step/step.js";
import { resolveStepArtifactPaths } from "../../../run-store/artifacts/artifacts.js";
import { readPlainPayload } from "../../../run-store/events/events.js";
import { withStepContext } from "../../../run-store/run-context/run-context.js";
import {
  branchKeyOf,
  deriveRunState,
  matchPlannedBranch,
} from "../../../run-store/run-state/run-state.js";
import { claimWaitId, resolveStepOutputSchema } from "../../continuation/continuation.js";
import { replayStepPhases } from "./replay-step-phases.js";

export interface BranchRecord {
  readonly branchId: string;
  readonly branchKey?: string;
  readonly parentBranchId?: string;
  readonly joinContinuation?: boolean;
  readonly planPath: readonly number[];
}

export interface CompletedWalkContext {
  readonly allAttempts: readonly CompletedStepAttempt[];
  readonly events: readonly Event[];
  readonly runDir: string;
  readonly branchRecords: ReadonlyMap<string, BranchRecord>;
  readonly branchKeyByBranchId: ReadonlyMap<string, string>;
  readonly branchNodes: Map<string, ContinuationResult>;
  readonly consumed: Set<number>;
  readonly targetBranchId?: string;
}

export interface BranchContainer {
  readonly node: ContinuationResult;
  readonly children: readonly ContinuationResult[];
  readonly postContinuation?: ParallelNode["postContinuation"];
}

export async function replayCompletedStepNode(options: {
  readonly node: StepNode;
  readonly attempt: CompletedStepAttempt;
  readonly events: readonly Event[];
  readonly runDir: string;
}): Promise<
  | { readonly status: "success"; readonly node: ContinuationResult }
  | { readonly status: "failure"; readonly failure: Failure }
> {
  const { node, attempt, events, runDir } = options;
  if (doPhaseIsNonIdempotent(node)) {
    return { status: "failure", failure: nonIdempotentReplayFailure(node.config.id) };
  }

  const artifactPaths = resolveStepArtifactPaths({
    runDir,
    stepId: node.config.id,
    stepIndex: attempt.stepIndex,
  });
  const stepDir = artifactPaths.stepDir;
  const replayIdentity = completedStepReplayIdentity({
    events,
    attempt,
    stepId: node.config.id,
    fallbackStepArtifactId: artifactPaths.artifactStepId,
  });
  const recordedWaitOutputs = readCompletedStepWaitOutputs({ events, attempt });
  if (recordedWaitOutputs.status === "failure") {
    return recordedWaitOutputs;
  }

  if (!hasPromptPhase(node)) {
    const nextNode = await withStepContext(
      node.config.id,
      stepDir,
      async () => replayStepPhases(node, undefined, recordedWaitOutputs.waitOutputs),
      { replay: { kind: "completed-step" }, ...replayIdentity },
    );
    return { status: "success", node: nextNode };
  }

  const recordedOutput = readPlainPayload(attempt.completedEvent, "output");
  if (!recordedOutput) {
    return {
      status: "failure",
      failure: replayFailure(
        "resume_missing_step_output",
        `Completed step ${node.config.id} has no recorded output to resume from.`,
      ),
    };
  }
  const promptPhase = firstPromptPhase(getStepPhases(node));
  const outputSchema = promptPhase ? resolveStepOutputSchema(promptPhase) : undefined;
  if (!outputSchema) {
    return {
      status: "failure",
      failure: replayFailure(
        "resume_output_schema_unresolvable",
        `Step ${node.config.id} has no resolvable output schema to replay with.`,
      ),
    };
  }
  const validatedOutput = outputSchema.assert(recordedOutput, `step ${node.config.id} output`);
  const nextNode = await withStepContext(
    node.config.id,
    stepDir,
    async () => replayStepPhases(node, validatedOutput, recordedWaitOutputs.waitOutputs),
    { replay: { kind: "completed-step" }, ...replayIdentity },
  );
  return { status: "success", node: nextNode };
}

export function branchContainer(node: ContinuationResult): BranchContainer | undefined {
  if (isParallelNode(node)) {
    return {
      node,
      children: node.nodes,
      ...(node.postContinuation === undefined ? {} : { postContinuation: node.postContinuation }),
    };
  }
  if (Array.isArray(node)) {
    return { node, children: node as readonly ContinuationResult[] };
  }
  return undefined;
}

export function registerParallelBranchNodes(
  children: readonly ContinuationResult[],
  basePath: readonly number[],
  branchNodes: Map<string, ContinuationResult>,
): void {
  children.forEach((child, index) => {
    branchNodes.set(branchKeyOf(child, [...basePath, index]), child);
  });
}

export function readBranchRecords(events: readonly Event[]): ReadonlyMap<string, BranchRecord> {
  const records = new Map<string, BranchRecord>();
  const childCounts = new Map<string, number>();
  for (const event of events) {
    if (event.type !== "branch.created") continue;
    const branchId = event.payload.branchId;
    if (typeof branchId !== "string") continue;
    const branchKey =
      typeof event.payload.branchKey === "string" ? event.payload.branchKey : undefined;
    const parentBranchId =
      typeof event.payload.parentBranchId === "string" ? event.payload.parentBranchId : undefined;
    const joinContinuation = event.payload.joinContinuation === true;
    let planPath: readonly number[];
    if (parentBranchId === undefined) {
      planPath = [0];
    } else {
      const parentPath = records.get(parentBranchId)?.planPath ?? [0];
      const siblingIndex = childCounts.get(parentBranchId) ?? 0;
      childCounts.set(parentBranchId, siblingIndex + 1);
      planPath = [...parentPath, siblingIndex];
    }
    records.set(branchId, {
      branchId,
      ...(branchKey === undefined ? {} : { branchKey }),
      ...(parentBranchId === undefined ? {} : { parentBranchId }),
      ...(joinContinuation ? { joinContinuation: true } : {}),
      planPath,
    });
  }
  return records;
}

export function branchHasChildBranches(
  records: ReadonlyMap<string, BranchRecord>,
  branchId: string,
): boolean {
  for (const record of records.values()) {
    if (record.parentBranchId === branchId) {
      return true;
    }
  }
  return false;
}

export function isStrictDescendantBranch(
  branchId: string | undefined,
  ancestorId: string,
  records: ReadonlyMap<string, BranchRecord>,
): boolean {
  if (branchId === undefined) {
    return false;
  }
  const seen = new Set<string>();
  let current = records.get(branchId);
  while (current?.parentBranchId !== undefined) {
    const parentBranchId = current.parentBranchId;
    if (parentBranchId === ancestorId) {
      return true;
    }
    if (seen.has(parentBranchId)) {
      return false;
    }
    seen.add(parentBranchId);
    current = records.get(parentBranchId);
  }
  return false;
}

function completedStepReplayIdentity(options: {
  readonly events: readonly Event[];
  readonly attempt: CompletedStepAttempt;
  readonly stepId: string;
  readonly fallbackStepArtifactId: string;
}): {
  readonly branchId?: string;
  readonly stepIndex?: number;
  readonly stepArtifactId?: string;
} {
  const startedEvent = options.events[options.attempt.startedEventIndex];
  const payload = startedEvent?.payload;
  const branchId =
    readAttemptBranchId(options.attempt.completedEvent) ??
    (startedEvent === undefined ? undefined : readAttemptBranchId(startedEvent));
  const recordedStepIndex = payload?.stepIndex;
  const stepIndex =
    typeof recordedStepIndex === "number" ? recordedStepIndex : options.attempt.stepIndex;
  const recordedStepArtifactId = payload?.stepArtifactId;
  const stepArtifactId =
    typeof recordedStepArtifactId === "string"
      ? recordedStepArtifactId
      : options.fallbackStepArtifactId;
  return {
    ...(branchId === undefined ? {} : { branchId }),
    stepIndex,
    stepArtifactId,
  };
}

export function readAttemptBranchId(event: Event): string | undefined {
  const branchId = event.payload.branchId;
  if (typeof branchId === "string") {
    return branchId;
  }
  const requestedBranchId = event.payload.requestedBranchId;
  return typeof requestedBranchId === "string" ? requestedBranchId : undefined;
}

/**
 * Refusal for replaying a step whose do phase is explicitly non-idempotent
 * after the trail already shows a failed, cancelled, or attempt-failed attempt
 * for it.
 *
 * Shared by the resume path (which replays the full trail), the manual retry
 * path (whose replay window excludes the failure event itself, so it must
 * consult the full trail), and cancelled-run retry.
 */
export function nonIdempotentReplayRefusal(options: {
  readonly node: StepNode;
  readonly events: readonly Event[];
  readonly stepId: string;
}): Failure | undefined {
  if (!doPhaseIsNonIdempotent(options.node)) {
    return undefined;
  }

  if (!targetHasFailedAttempt(options.events, options.stepId)) {
    return undefined;
  }

  return nonIdempotentReplayFailure(options.stepId);
}

function doPhaseIsNonIdempotent(node: StepNode): boolean {
  return getStepPhases(node).some((phase) => phase.kind === "do" && phase.idempotent === false);
}

function targetHasFailedAttempt(events: readonly Event[], stepId: string): boolean {
  return events.some(
    (event) =>
      event.stepId === stepId &&
      (event.type === "step.failed" ||
        event.type === "step.attemptFailed" ||
        event.type === "step.cancelled"),
  );
}

function nonIdempotentReplayFailure(stepId: string): Failure {
  return replayFailure(
    "resume_non_idempotent_step",
    `Refusing to re-execute step '${stepId}': its do phase is marked non-idempotent (.do(fn, { idempotent: false })). Replay would have to run that phase again, and the event trail does not record the continuation it produced, so it cannot be skipped safely. Re-author the phase as idempotent (the default .do(fn)), or start a fresh run instead of resuming/retrying.`,
  );
}

export interface PendingParallelJoin {
  readonly node: ContinuationResult;
  readonly container: BranchContainer;
  readonly branches: Record<string, PlainObject>;
}

/**
 * The branch a completed event belongs to, matched against the current
 * continuation's branch children by the persisted branchKey recorded on
 * `branch.created`. Returns undefined when the completed step is the post-join
 * continuation, not a branch.
 */
export function parallelBranchMatchForAttempt(
  node: ContinuationResult,
  completedEvent: Event,
  branchKeyByBranchId: ReadonlyMap<string, string>,
): { readonly branchId: string; readonly node: ContinuationResult } | undefined {
  const recordedBranchId = readAttemptBranchId(completedEvent);
  if (recordedBranchId === undefined) {
    return undefined;
  }
  const branchKey = branchKeyByBranchId.get(recordedBranchId);
  if (branchKey === undefined) {
    return undefined;
  }
  const match = matchPlannedBranch(node, branchKey, plannedBranchBasePath(branchKey));
  if (match === undefined) {
    return undefined;
  }
  const container = branchContainer(node);
  if (container === undefined || !container.children.some((child) => child === match.node)) {
    return undefined;
  }
  return { branchId: recordedBranchId, node: match.node };
}

export function readBranchKeys(events: readonly Event[]): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "branch.created") continue;
    const branchId = event.payload.branchId;
    const branchKey = event.payload.branchKey;
    if (typeof branchId === "string" && typeof branchKey === "string") {
      keys.set(branchId, branchKey);
    }
  }
  return keys;
}

export function plannedBranchBasePath(branchKey: string): readonly number[] {
  const segments = branchKey.split("/");
  if (segments.length === 0) return [0];
  if (!segments.every((segment) => /^\d+$/.test(segment))) return [0];
  const path = segments.map(Number);
  return path.length > 1 ? path.slice(0, -1) : [0];
}

export async function readParallelBranchOutput(
  events: readonly Event[],
  branchId: string,
  completedEvent: Event,
): Promise<PlainObject | undefined> {
  const fromEvent = readPlainPayload(completedEvent, "output");
  if (fromEvent !== undefined) {
    return fromEvent;
  }

  const branch = deriveRunState(events).branches.find(
    (candidate) => candidate.branchId === branchId,
  );
  return branch?.output;
}

export async function joinParallel(join: PendingParallelJoin): Promise<ContinuationResult> {
  if (join.container.postContinuation === undefined) {
    return join.node;
  }

  return await join.container.postContinuation({ status: "completed", branches: join.branches });
}

export interface CompletedStepAttempt {
  readonly stepId: string;
  readonly stepIndex: number;
  readonly completedEvent: Event;
  readonly startedEventIndex: number;
  readonly completedEventIndex: number;
}

/** One recorded step attempt paired with its start and (when terminal) end event. */
export interface PairedStepAttempt {
  readonly stepId: string;
  readonly stepIndex: number;
  readonly startedEvent: Event;
  readonly startedEventIndex: number;
  readonly terminalEvent?: Event;
  readonly terminalEventIndex?: number;
}

interface OpenStepAttempt {
  readonly stepId: string;
  readonly stepIndex: number;
  readonly startedEvent: Event;
  readonly startedEventIndex: number;
  terminalEvent?: Event;
  terminalEventIndex?: number;
}

/**
 * Pairs every recorded `step.started` with the `step.completed`,
 * `step.failed`, or `step.cancelled` that ends that attempt, in event order.
 * Unfinished attempts (no terminal event yet) stay in the result without a
 * terminal pairing. Shared by completed-history replay and target-attempt
 * branch identity resolution so both use one attempt pairing rule.
 */
export function pairStepAttempts(events: readonly Event[]): readonly PairedStepAttempt[] {
  const openByStepId = new Map<string, OpenStepAttempt[]>();
  const recorded: OpenStepAttempt[] = [];
  let stepIndex = 0;

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (!event) {
      continue;
    }
    if (event.type === "step.started" && event.stepId) {
      stepIndex += 1;
      const attempt: OpenStepAttempt = {
        stepId: event.stepId,
        stepIndex,
        startedEvent: event,
        startedEventIndex: eventIndex,
      };
      const open = openByStepId.get(event.stepId) ?? [];
      open.push(attempt);
      openByStepId.set(event.stepId, open);
      recorded.push(attempt);
      continue;
    }

    if (
      (event.type === "step.completed" ||
        event.type === "step.failed" ||
        event.type === "step.cancelled") &&
      event.stepId
    ) {
      const open = openByStepId.get(event.stepId);
      const attempt = open?.pop();
      if (!attempt || attempt.terminalEventIndex !== undefined) {
        continue;
      }
      attempt.terminalEvent = event;
      attempt.terminalEventIndex = eventIndex;
    }
  }

  return recorded.map((attempt) => ({
    stepId: attempt.stepId,
    stepIndex: attempt.stepIndex,
    startedEvent: attempt.startedEvent,
    startedEventIndex: attempt.startedEventIndex,
    ...(attempt.terminalEvent === undefined
      ? {}
      : { terminalEvent: attempt.terminalEvent, terminalEventIndex: attempt.terminalEventIndex }),
  }));
}

export function pairCompletedStepAttempts(
  events: readonly Event[],
): readonly CompletedStepAttempt[] {
  return pairStepAttempts(events)
    .flatMap((attempt) => {
      if (
        attempt.terminalEvent?.type !== "step.completed" ||
        attempt.terminalEventIndex === undefined
      ) {
        return [];
      }
      return [
        {
          stepId: attempt.stepId,
          stepIndex: attempt.stepIndex,
          completedEvent: attempt.terminalEvent,
          startedEventIndex: attempt.startedEventIndex,
          completedEventIndex: attempt.terminalEventIndex,
        },
      ];
    })
    .sort((left, right) => left.completedEventIndex - right.completedEventIndex);
}

function readCompletedStepWaitOutputs(options: {
  readonly events: readonly Event[];
  readonly attempt: CompletedStepAttempt;
}):
  | { readonly status: "success"; readonly waitOutputs: Record<string, PlainObject> }
  | { readonly status: "failure"; readonly failure: Failure } {
  const inStepEvents = options.events.slice(
    options.attempt.startedEventIndex + 1,
    options.attempt.completedEventIndex,
  );
  const waitOutputs = Object.create(null) as Record<string, PlainObject>;
  const seenWaitIds = new Set<string>();

  for (const event of inStepEvents) {
    if (event.type !== "wait.satisfied" || event.stepId !== options.attempt.stepId) {
      continue;
    }

    const waitId = typeof event.payload.waitId === "string" ? event.payload.waitId : undefined;
    const output = readPlainPayload(event, "output");
    if (!waitId || !output) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_missing_wait_output",
          `Completed step ${options.attempt.stepId} has an invalid recorded satisfied wait output.`,
        ),
      };
    }

    if (!claimWaitId(seenWaitIds, waitId)) {
      return {
        status: "failure",
        failure: replayFailure(
          "resume_duplicate_wait_id",
          `Completed step ${options.attempt.stepId} has duplicate wait id '${waitId}'.`,
        ),
      };
    }
    waitOutputs[waitId] = output;
  }

  return { status: "success", waitOutputs };
}

export function replayFailure(code: string, message: string): Failure {
  return { code, message };
}

/**
 * Build the event view `replayCompletedSteps` uses for a branch-scoped
 * resume. Ancestor branch events are kept (a branch created by a completed
 * step's `do` returning `parallel()/[]` can only be reconstructed by replaying
 * its ancestor steps), while other sibling branches' step/wait events are
 * dropped so they can never pair into this branch's replay walk (parallel
 * branches may reuse the same step ids). Sibling `step.started` events are
 * kept with synthetic step ids so the global `step.started` ordinal — and
 * therefore each replayed step's true step artifact index — is unchanged.
 * Events without a branchId (run-level or pre-split events) pass through
 * untouched.
 */
export function branchScopedReplayEvents(
  events: readonly Event[],
  branchId: string,
  options: { readonly includeAncestorBranches?: boolean } = {},
): readonly Event[] {
  const ancestorBranchIds =
    options.includeAncestorBranches === false
      ? new Set<string>()
      : readAncestorBranchIds(events, branchId);
  let foreignOrdinal = 0;
  const scoped: Event[] = [];
  for (const event of events) {
    const eventBranchId =
      typeof event.payload.branchId === "string" ? event.payload.branchId : undefined;
    if (
      eventBranchId === undefined ||
      eventBranchId === branchId ||
      ancestorBranchIds.has(eventBranchId)
    ) {
      scoped.push(event);
      continue;
    }
    if (event.type === "step.started") {
      foreignOrdinal += 1;
      scoped.push({ ...event, stepId: `__foreign_branch_${foreignOrdinal}__` } as Event);
    }
  }
  return scoped;
}

function readAncestorBranchIds(events: readonly Event[], branchId: string): ReadonlySet<string> {
  const parentByBranchId = new Map<string, string | undefined>();
  for (const event of events) {
    if (event.type !== "branch.created") {
      continue;
    }
    const createdBranchId = event.payload.branchId;
    if (typeof createdBranchId !== "string") {
      continue;
    }
    const parentBranchId =
      typeof event.payload.parentBranchId === "string" ? event.payload.parentBranchId : undefined;
    parentByBranchId.set(createdBranchId, parentBranchId);
  }

  const ancestors = new Set<string>();
  let current = parentByBranchId.get(branchId);
  while (current !== undefined && !ancestors.has(current)) {
    ancestors.add(current);
    current = parentByBranchId.get(current);
  }
  return ancestors;
}
