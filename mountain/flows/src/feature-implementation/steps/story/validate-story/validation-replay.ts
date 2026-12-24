import { state } from "@trailstep/authoring";

import type { ValidateStoryOutput } from "../../../shared/shared.js";
import { STORY_STATE_KEYS } from "../../../shared/story/story.js";

/**
 * Completed-step replay must reuse the validation result the original live run
 * persisted. Live command execution belongs to `validation-runner.ts` only; a
 * missing or malformed persisted value fails closed instead of rerunning it.
 */
export async function loadReplayValidationOutput(): Promise<ValidateStoryOutput | undefined> {
  const persisted = await state.getPersisted<unknown>(STORY_STATE_KEYS.latestValidationSummary);
  return isValidateStoryOutput(persisted) ? persisted : undefined;
}

function isValidateStoryOutput(value: unknown): value is ValidateStoryOutput {
  if (!isPlainObject(value)) {
    return false;
  }
  if (typeof value.blocked !== "boolean") {
    return false;
  }
  if (typeof value.validationPassed !== "boolean") {
    return false;
  }
  if (typeof value.summary !== "string") {
    return false;
  }
  if (value.blocked && value.validationPassed) {
    return false;
  }
  if (value.blockedReason !== undefined && typeof value.blockedReason !== "string") {
    return false;
  }
  if (!Array.isArray(value.commands)) {
    return false;
  }
  return value.commands.every(
    (entry) =>
      isPlainObject(entry) && typeof entry.command === "string" && typeof entry.result === "string",
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
