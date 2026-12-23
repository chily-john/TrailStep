import { state, step } from "@trailstep/authoring";
import type { ImplementGreenOutput } from "../../../shared/shared.js";
import {
  incrementStoryPhaseAttempt,
  loadStoryPhaseContext,
  STORY_STATE_KEYS,
} from "../../../shared/story/story.js";
import { validateStoryStep } from "../validate-story/validate-story.js";
import { type ImplementGreenInput, implementGreenOutput, implementGreenPrompt } from "./prompt.js";

export const implementGreenStep = step({ id: "implement-green" })
  .prompt<ImplementGreenInput, ImplementGreenOutput>(implementGreenPrompt, {
    agent: "storyImplementer",
    output: implementGreenOutput,
  })
  .do(async (promptOutput, input) => {
    if (promptOutput.blocked) {
      await state.set(
        STORY_STATE_KEYS.blockedReason,
        promptOutput.blockedReason ?? "Green implementation reported a blocked state.",
      );
      const { storyRouterStep } = await import("../story-router/story-router.js");
      return storyRouterStep({
        reason: {
          type: "blocked",
          sourceReason: "failed-implementation",
          blockedPhase: "implement-green",
          blockedReason:
            promptOutput.blockedReason ?? "Green implementation reported a blocked state.",
          code: "story_green_blocked",
        },
        currentStory: input.currentStory,
      });
    }

    await state.set(STORY_STATE_KEYS.latestImplementationSummary, promptOutput);
    await state.set(STORY_STATE_KEYS.activePhase, "validate-story");
    const attempt = await incrementStoryPhaseAttempt("validate-story");
    return validateStoryStep({
      currentStory: input.currentStory,
      explorationBrief: input.explorationBrief,
      redTestSummary: input.redTestSummary,
      implementationSummary: promptOutput,
      attempt,
      implementationContext: await loadStoryPhaseContext("validate-story"),
    });
  });
