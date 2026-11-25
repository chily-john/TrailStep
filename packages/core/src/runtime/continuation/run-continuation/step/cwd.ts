import { stat } from "node:fs/promises";

import type { StepCwdInput } from "../../../../internal/authoring/step/step.js";
import type { PlainObject } from "../../../../json/json.js";
import { runContextStorage } from "../../../../internal/run-store/run-context/run-context.js";

export async function resolveStepExecutionCwd(options: {
  readonly stepId: string;
  readonly workflowId: string;
  readonly defaultCwd: string;
  readonly input: PlainObject;
  readonly cwdInput: StepCwdInput | undefined;
}): Promise<string> {
  if (options.cwdInput === undefined) {
    return options.defaultCwd;
  }

  const cwd =
    typeof options.cwdInput === "function"
      ? await resolveStepCwdCallback(options.cwdInput, options)
      : options.cwdInput;

  if (typeof cwd !== "string") {
    throw new TypeError(`step ${options.stepId} cwd must resolve to a string.`);
  }

  await validateStepCwd(cwd, `step ${options.stepId} cwd`);
  return cwd;
}

async function resolveStepCwdCallback(
  cwdInput: Exclude<StepCwdInput, string>,
  options: {
    readonly stepId: string;
    readonly workflowId: string;
    readonly input: PlainObject;
  },
): Promise<unknown> {
  const context = runContextStorage.getStore();
  if (!context) {
    throw new Error(`step ${options.stepId} cwd callback requires an active run context.`);
  }

  return await cwdInput({
    input: options.input,
    state: context.state,
    workflow: { id: options.workflowId },
  });
}

/**
 * Step-local cwd validation. The run-level resolver lives in run-workflow; a
 * step flow importing it would close the run-workflow ↔ continuation owner
 * cycle, so the two-line check stays with the step that owns the override.
 * Error messages are the observable contract and match the run-level resolver.
 */
async function validateStepCwd(cwd: string, label: string): Promise<void> {
  if (cwd.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string.`);
  }

  const stats = await stat(cwd).catch((error) => {
    throw new Error(`${label} must be an existing directory: ${cwd}`, { cause: error });
  });

  if (!stats.isDirectory()) {
    throw new Error(`${label} must be an existing directory: ${cwd}`);
  }
}
