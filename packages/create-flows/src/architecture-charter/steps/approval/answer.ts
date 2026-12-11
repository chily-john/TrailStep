import { jsonSchema } from "@trailstep/authoring";

import type { ArchitectureCheckpointAnswer } from "../../shared/schemas.js";

export const CHECKPOINT_WAIT_PREFIX = "architecture-checkpoint";

/**
 * Deliberately permissive at the wait seam so a malformed-but-object answer
 * reaches the checkpoint's explicit `architecture_charter_checkpoint_answer_invalid`
 * failure instead of being rejected by the runtime's generic wait validation.
 * `parseCheckpointAnswer` applies the real contract.
 */
export const checkpointWaitOutput = jsonSchema<Record<string, unknown>>({
  type: "object",
  additionalProperties: true,
});

export interface FoundCheckpointAnswer extends Record<string, unknown> {
  readonly waitId: string;
  readonly value: unknown;
}

const CHECKPOINT_WAIT_ID_PATTERN = new RegExp(`^${CHECKPOINT_WAIT_PREFIX}(?:-(\\d+))?$`);

/**
 * Wait ids are `architecture-checkpoint`, then `architecture-checkpoint-2`,
 * `architecture-checkpoint-3`, and so on. They must be compared numerically:
 * lexicographic ordering puts `-9` after `-10`, which would consume a stale
 * answer from an earlier checkpoint once the run reaches the tenth one.
 */
export function checkpointWaitSequence(waitId: string): number | undefined {
  const match = CHECKPOINT_WAIT_ID_PATTERN.exec(waitId);
  if (!match) {
    return undefined;
  }
  const suffix = match[1];
  if (suffix === undefined) {
    return 1;
  }
  const sequence = Number.parseInt(suffix, 10);
  return Number.isSafeInteger(sequence) && sequence >= 1 ? sequence : undefined;
}

export function findCheckpointAnswer(
  waits: Readonly<Record<string, unknown>>,
): FoundCheckpointAnswer | undefined {
  let latest: { readonly waitId: string; readonly sequence: number } | undefined;
  for (const waitId of Object.keys(waits)) {
    const sequence = checkpointWaitSequence(waitId);
    if (sequence === undefined) {
      continue;
    }
    if (latest === undefined || sequence > latest.sequence) {
      latest = { waitId, sequence };
    }
  }
  if (latest === undefined) {
    return undefined;
  }
  return { waitId: latest.waitId, value: waits[latest.waitId] };
}

export function parseCheckpointAnswer(value: unknown): ArchitectureCheckpointAnswer | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }

  const keys = Object.keys(value);
  if (keys.some((key) => key !== "action" && key !== "notes")) {
    return undefined;
  }

  const action = value.action;
  if (action !== "accept" && action !== "revise" && action !== "abort") {
    return undefined;
  }

  const notes = value.notes;
  if (notes !== undefined && typeof notes !== "string") {
    return undefined;
  }

  return notes === undefined ? { action } : { action, notes };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
