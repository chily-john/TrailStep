import { fail, state, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import type { ExploreStoryOutput } from "../../../shared/shared.js";
import {
  incrementStoryPhaseAttempt,
  loadStoryPhaseContext,
  requireArchitectureContext,
  STORY_STATE_KEYS,
} from "../../../shared/story/story.js";
import { writeRedTestsStep } from "../write-red-tests/write-red-tests.js";
import { type ExploreStoryInput, exploreStoryOutput, exploreStoryPrompt } from "./prompt.js";

export const exploreStoryStep = step({ id: "explore-story" })
  .prompt<ExploreStoryInput, ExploreStoryOutput>(exploreStoryPrompt, {
    agent: "storyExplorer",
    output: exploreStoryOutput,
  })
  .do(async (promptOutput, input) => {
    if (promptOutput.blocked) {
      await state.set(
        STORY_STATE_KEYS.blockedReason,
        promptOutput.blockedReason ?? "Story exploration reported a blocked state.",
      );
      const { storyRouterStep } = await import("../story-router/story-router.js");
      return storyRouterStep({
        reason: {
          type: "blocked",
          sourceReason: "failed-exploration",
          blockedPhase: "explore-story",
          blockedReason:
            promptOutput.blockedReason ?? "Story exploration reported a blocked state.",
          code: "story_exploration_blocked",
        },
        currentStory: input.currentStory,
      });
    }

    await state.set(STORY_STATE_KEYS.latestExplorationBrief, promptOutput);
    // The red-test prompt declares a different ruling than exploration, so read
    // and verify the persisted context instead of forwarding what we rendered.
    const architecture = await requireArchitectureContext(
      "explore-story",
      architectureRefsForStep("write-red-tests"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    await state.set(STORY_STATE_KEYS.activePhase, "write-red-tests");
    const attempt = await incrementStoryPhaseAttempt("write-red-tests");
    return writeRedTestsStep({
      currentStory: input.currentStory,
      explorationBrief: promptOutput,
      attempt,
      implementationContext: await loadStoryPhaseContext("write-red-tests"),
      architectureContext: architecture.context,
    });
  });
