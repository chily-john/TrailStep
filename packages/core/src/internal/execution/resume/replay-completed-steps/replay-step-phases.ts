import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../json/json.js";
import type { ContinuationResult, StepNode } from "../../../authoring/step/step.js";
import { walkStepPhases, withWaitsDoContext } from "../../continuation/continuation.js";

/**
 * Replays a completed step's phases: recorded prompt output is reused, display
 * and wait phases are skipped (their outputs already reconstructed from the
 * event trail), and the `do` phase runs to reconstruct the continuation. The
 * phase loop itself is the shared step-phase walker.
 */
export async function replayStepPhases(
  stepNode: StepNode,
  recordedPromptOutput?: PlainObject,
  recordedWaitOutputs: Record<string, PlainObject> = {},
): Promise<ContinuationResult> {
  let usedRecordedPromptOutput = false;
  const result = await walkStepPhases<never>({
    stepNode,
    waitOutputs: recordedWaitOutputs,
    onPrompt: async () => {
      if (recordedPromptOutput === undefined || usedRecordedPromptOutput) {
        throw new TrailStepFailureError({
          code: "resume_replay_missing_step_output",
          message: `Step ${stepNode.config.id} cannot be replayed: it has no recorded output to replay a prompt phase.`,
          details: {
            stepId: stepNode.config.id,
            hint: "The event trail does not record the agent output this prompt phase produced. Re-run the workflow to regenerate it.",
          },
        });
      }
      usedRecordedPromptOutput = true;
      return { kind: "continue", phaseValue: recordedPromptOutput };
    },
    onDo: async ({ phase, phaseValue, waitOutputs }) => ({
      kind: "node",
      node: await phase.onOutput(
        withWaitsDoContext(phaseValue, waitOutputs),
        stepNode.config.input,
      ),
    }),
    onExecutablePhaseAfterDo: () => {
      throw new TrailStepFailureError({
        code: "resume_replay_invalid_phase_order",
        message: `Step ${stepNode.config.id} cannot be replayed: it has executable phases after a do phase.`,
        details: {
          stepId: stepNode.config.id,
          hint: "A do phase must be the last phase of a step. This run cannot be resumed automatically; re-run the workflow.",
        },
      });
    },
    onMissingDo: () => {
      throw new TrailStepFailureError({
        code: "resume_replay_missing_do_phase",
        message: `Step ${stepNode.config.id} cannot be replayed: it has no do phase.`,
        details: {
          stepId: stepNode.config.id,
          hint: "A replayable step needs a do phase to produce its continuation. This run cannot be resumed automatically; re-run the workflow.",
        },
      });
    },
  });

  if (result.status === "completed") {
    return result.node;
  }
  throw new Error(`Step ${stepNode.config.id} replay ended unexpectedly with ${result.status}.`);
}
