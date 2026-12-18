import type { PlainObject } from "../../../../../json/json.js";
import { isPlainObject } from "../../../../../json/json.js";
import { normalizeShape } from "../../../../authoring/shape/shape.js";
import type {
  CheckWaitHelpers,
  WaitCheckResult,
  WaitDefinition,
  WaitPhase,
} from "../../../../authoring/step/step.js";

export async function resolveWaitDefinition(
  phase: WaitPhase,
  context: {
    readonly input: PlainObject;
    readonly output: PlainObject;
    readonly waits: Readonly<Record<string, PlainObject>>;
  },
): Promise<WaitDefinition> {
  if (typeof phase.wait !== "function") {
    return phase.wait;
  }

  const resolveInputWait = phase.wait as (context: {
    readonly input: PlainObject;
    readonly output: PlainObject;
    readonly waits: Readonly<Record<string, PlainObject>>;
  }) => WaitDefinition | Promise<WaitDefinition>;
  return await resolveInputWait(context);
}

/**
 * The single owner of the duplicate-wait rule: claims a wait id in the shared
 * seen-set, returning false when the id was already claimed. Live execution,
 * completed-step replay, and wait-prefix replay all route duplicate detection
 * through this helper.
 */
export function claimWaitId(seen: Set<string>, waitId: string): boolean {
  if (seen.has(waitId)) {
    return false;
  }
  seen.add(waitId);
  return true;
}

/** The first duplicate static wait id in a step's phases, if any. */
export function findStaticDuplicateWaitId(phases: readonly unknown[]): string | undefined {
  const seen = new Set<string>();
  for (const phase of phases) {
    if (!isPlainObject(phase) || phase.kind !== "wait") {
      continue;
    }
    const wait = (phase as { readonly wait?: unknown }).wait;
    if (typeof wait === "function" || !isPlainObject(wait) || typeof wait.id !== "string") {
      continue;
    }
    if (!claimWaitId(seen, wait.id)) {
      return wait.id;
    }
  }
  return undefined;
}

/** The single owner of dynamic wait matching for a legacy wait event without a phaseIndex. */
export async function waitPhaseMatchesId(
  phase: WaitPhase,
  context: {
    readonly input: PlainObject;
    readonly output: PlainObject;
    readonly waits: Readonly<Record<string, PlainObject>>;
  },
  waitId: string | undefined,
): Promise<boolean> {
  if (!waitId || phase.options !== undefined) {
    return false;
  }
  const wait = await resolveWaitDefinition(phase, context);
  return isPlainObject(wait) && wait.id === waitId;
}

export function createCheckWaitHelpers<
  TWaitOutput extends PlainObject,
>(): CheckWaitHelpers<TWaitOutput> {
  return {
    done(output) {
      return { status: "done", output };
    },
    pending(input) {
      return {
        status: "pending",
        id: input.id,
        message: input.message,
        ...(input.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: input.retryAfterSeconds }),
      };
    },
  };
}

export function validateCheckWaitResult(
  result: unknown,
  stepId: string,
  phaseIndex: number,
): asserts result is WaitCheckResult {
  const label = `step ${stepId} check wait phase ${phaseIndex}`;
  if (!isPlainObject(result)) {
    throw new TypeError(`${label} must return wait.done(...) or wait.pending(...).`);
  }

  if (result.status !== "done" && result.status !== "pending") {
    throw new TypeError(`${label} must return wait.done(...) or wait.pending(...).`);
  }

  if (result.status === "done" && !("output" in result)) {
    throw new TypeError(`${label} wait.done(...) requires output.`);
  }
}

export function validatePendingWait(
  pending: WaitCheckResult,
  stepId: string,
  phaseIndex: number,
): asserts pending is Extract<WaitCheckResult, { readonly status: "pending" }> {
  const label = `step ${stepId} check wait phase ${phaseIndex}`;
  if (pending.status !== "pending") {
    throw new TypeError(`${label} expected a pending result.`);
  }

  if (typeof pending.id !== "string" || pending.id.trim().length === 0) {
    throw new TypeError(`${label} pending result requires a non-empty string id.`);
  }

  if (
    pending.id === "." ||
    pending.id === ".." ||
    pending.id.includes("/") ||
    pending.id.includes("\\")
  ) {
    throw new TypeError(`${label} pending result id must be a single path-safe segment.`);
  }

  if (typeof pending.message !== "string" || pending.message.trim().length === 0) {
    throw new TypeError(`${label} pending result requires a non-empty string message.`);
  }

  if (
    pending.retryAfterSeconds !== undefined &&
    (!Number.isFinite(pending.retryAfterSeconds) || pending.retryAfterSeconds < 0)
  ) {
    throw new TypeError(`${label} pending retryAfterSeconds must be a non-negative number.`);
  }
}

export function validateWaitDefinition(
  wait: WaitDefinition,
  stepId: string,
  phaseIndex: number,
): void {
  const label = `step ${stepId} wait phase ${phaseIndex}`;
  if (!isPlainObject(wait)) {
    throw new TypeError(`${label} must resolve to a wait object.`);
  }

  if (typeof wait.id !== "string" || wait.id.trim().length === 0) {
    throw new TypeError(`${label} requires a non-empty string id.`);
  }

  if (wait.id === "." || wait.id === ".." || wait.id.includes("/") || wait.id.includes("\\")) {
    throw new TypeError(`${label} id must be a single path-safe segment.`);
  }

  if (wait.kind !== "input") {
    throw new TypeError(`${label} kind must be "input".`);
  }

  if (typeof wait.message !== "string" || wait.message.trim().length === 0) {
    throw new TypeError(`${label} requires a non-empty string message.`);
  }

  if (!("output" in wait) || wait.output === undefined) {
    throw new TypeError(`${label} requires an output shape.`);
  }

  normalizeShape(wait.output);
}
