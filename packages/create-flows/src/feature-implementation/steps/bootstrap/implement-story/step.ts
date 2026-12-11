import { fail, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import {
  loadStoryReviewGitContext,
  requireArchitectureContext,
} from "../../../shared/story/story.js";
import { reviewStoryImplementationStep } from "../../review/review-story-implementation/review-story-implementation.js";
import {
  type ImplementStoryInput,
  type ImplementStoryOutput,
  implementStoryOutput,
  implementStoryPrompt,
} from "./prompt.js";

export const implementStoryStep = step({ id: "implement-story" })
  .prompt<ImplementStoryInput, ImplementStoryOutput>(implementStoryPrompt, {
    agent: "storyImplementer",
    output: implementStoryOutput,
  })
  .do(async (promptOutput, input) => {
    if (promptOutput.blocked) {
      return fail({
        code: "story_blocked",
        message: promptOutput.blockedReason ?? "Story implementation reported a blocked state.",
        details: { storyPath: input.currentStory.path },
      });
    }

    const architecture = await requireArchitectureContext(
      "implement-story",
      architectureRefsForStep("review-story-implementation"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    return reviewStoryImplementationStep({
      currentStory: input.currentStory,
      attempt: input.attempt,
      implementationSummary: promptOutput.summary,
      gitContext: await loadStoryReviewGitContext(),
      architectureContext: architecture.context,
    });
  });
