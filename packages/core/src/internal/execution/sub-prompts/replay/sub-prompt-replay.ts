import type { RunContextEvent } from "../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { isPlainObject } from "../../../../json/json.js";

interface CompletedSubPromptEventPayload extends PlainObject {
  readonly parentStepId: string;
  readonly ordinal: number;
  readonly fingerprint: string;
  readonly output: PlainObject;
  readonly provenance?: unknown;
}

/**
 * The invoking step's dispatch identity, as carried on subPrompt event
 * provenance. Matching it keeps cache lookups scoped to one step invocation:
 * looped steps and parallel siblings with the same step id and prompt never
 * reuse an earlier invocation's completed output.
 */
export interface SubPromptInvocationIdentity {
  readonly branchId?: string;
  readonly stepIndex?: number;
  readonly stepArtifactId?: string;
  readonly stepAttempt?: number;
}

interface FindCompletedSubPromptEventQuery {
  readonly parentStepId: string;
  readonly ordinal: number;
  readonly fingerprint: string;
  /**
   * Present for a live step invocation or completed-step replay with recorded
   * identity. Absent for contexts with no dispatch identity (reattach, legacy
   * replay), where matching on the parent step id, ordinal and fingerprint is
   * preserved.
   */
  readonly invocationIdentity?: SubPromptInvocationIdentity;
  /**
   * When true, a pre-provenance legacy completed event (no provenance object)
   * may still satisfy an identity-scoped replay lookup. Live dispatches leave
   * this false so a stale legacy event never satisfies a new invocation.
   */
  readonly allowLegacyEventMatching?: boolean;
}

export function findCompletedSubPromptEvent(
  events: readonly RunContextEvent[],
  query: FindCompletedSubPromptEventQuery,
): RunContextEvent<CompletedSubPromptEventPayload> | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "subPrompt.completed") {
      continue;
    }

    const payload = event.payload;
    if (
      payload.parentStepId === query.parentStepId &&
      payload.ordinal === query.ordinal &&
      payload.fingerprint === query.fingerprint &&
      isPlainObject(payload.output) &&
      matchesInvocationIdentity(
        payload.provenance,
        query.invocationIdentity,
        query.allowLegacyEventMatching === true,
      )
    ) {
      return event as RunContextEvent<CompletedSubPromptEventPayload>;
    }
  }

  return undefined;
}

function matchesInvocationIdentity(
  provenance: unknown,
  identity: SubPromptInvocationIdentity | undefined,
  allowLegacyEventMatching: boolean,
): boolean {
  if (identity === undefined) {
    return true;
  }

  if (!isPlainObject(provenance)) {
    return allowLegacyEventMatching;
  }

  // Compare the identity fields known for this lookup. A partial identity
  // (completed-step replay from recorded events, which may not know the
  // runtime attempt) constrains only the fields it carries; a live identity
  // carries branch/index/artifact/attempt and constrains all of them.
  return (
    matchesPresentField(identity.branchId, provenance.branchId) &&
    matchesPresentField(identity.stepIndex, provenance.stepIndex) &&
    matchesPresentField(identity.stepArtifactId, provenance.stepArtifactId) &&
    matchesPresentField(identity.stepAttempt, provenance.stepAttempt)
  );
}

function matchesPresentField<T>(expected: T | undefined, actual: unknown): boolean {
  return expected === undefined || actual === expected;
}
