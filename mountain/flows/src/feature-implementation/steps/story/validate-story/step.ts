import { fail, state, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import {
  incrementStoryPhaseAttempt,
  loadStoryPhaseContext,
  loadStoryReviewGitContext,
  requireArchitectureContext,
  STORY_STATE_KEYS,
} from "../../../shared/story/story.js";
import { reviewStoryImplementationStep } from "../../review/review-story-implementation/review-story-implementation.js";
import type { ValidateStoryInput } from "./prompt.js";
import { loadReplayValidationOutput } from "./validation-replay.js";
import { runFocusedStoryValidation } from "./validation-runner.js";

export const validateStoryStep = step({ id: "validate-story" }).do(
  async (input: ValidateStoryInput) => {
    // The reviewer is the next prompt that renders architecture rulings. Verify
    // and hand it the persisted context before spending time on validation.
    const architecture = await requireArchitectureContext(
      "validate-story",
      architectureRefsForStep("review-story-implementation"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }

    const promptOutput = state.isReplayingCompletedStep
      ? await loadReplayValidationOutput()
      : await runFocusedStoryValidation({
          validationInput: input,
          cwd: state.cwd,
          implementationContext: await loadStoryPhaseContext("validate-story"),
        });
    if (!promptOutput) {
      return fail({
        code: "story_validation_replay_missing_result",
        message:
          "Cannot replay completed validate-story step because no valid persisted validation result is available.",
        details: { stepId: "validate-story" },
      });
    }
    await state.set(STORY_STATE_KEYS.latestValidationSummary, promptOutput);
    if (promptOutput.blocked) {
      await state.set(
        STORY_STATE_KEYS.blockedReason,
        promptOutput.blockedReason ?? "Story validation reported a blocked state.",
      );
      const { storyRouterStep } = await import("../story-router/story-router.js");
      return storyRouterStep({
        reason: {
          type: "blocked",
          sourceReason: "failed-validation",
          blockedPhase: "validate-story",
          blockedReason: promptOutput.blockedReason ?? "Story validation reported a blocked state.",
          code: "story_validation_blocked",
          metadata: { validation: promptOutput },
        },
        currentStory: input.currentStory,
      });
    }

    if (!promptOutput.validationPassed) {
      const { storyRouterStep } = await import("../story-router/story-router.js");
      return storyRouterStep({ reason: "failed-validation", currentStory: input.currentStory });
    }

    await state.set(STORY_STATE_KEYS.activePhase, "review-story-implementation");
    await incrementStoryPhaseAttempt("review-story-implementation");
    return reviewStoryImplementationStep({
      currentStory: input.currentStory,
      attempt: input.attempt,
      implementationContext: await loadStoryPhaseContext("review-story-implementation"),
      implementationSummary: input.implementationSummary?.summary,
      explorationSummary: input.explorationBrief?.summary,
      redTestSummary: input.redTestSummary?.summary,
      redEvidence: input.redTestSummary?.redEvidence,
      validationSummary: promptOutput.summary,
      validationCommands: promptOutput.commands,
      gitContext: await loadStoryReviewGitContext(),
      architectureContext: architecture.context,
    });
  },
);
