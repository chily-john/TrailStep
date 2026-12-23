import { state, step } from "@trailstep/authoring";
import type { ReviewResult } from "../../../shared/story/story.js";
import { reviewOutput, reviewPasses, STORY_STATE_KEYS } from "../../../shared/story/story.js";
import { commitReviewedStoryStep } from "../commit-reviewed-story/commit-reviewed-story.js";
import { type ReviewStoryImplementationInput, reviewStoryImplementationPrompt } from "./prompt.js";

export const reviewStoryImplementationStep = step({ id: "review-story-implementation" })
  .prompt<ReviewStoryImplementationInput, ReviewResult>(reviewStoryImplementationPrompt, {
    agent: "storyReviewer",
    output: reviewOutput,
  })
  .do(async (review, input) => {
    await state.set(STORY_STATE_KEYS.latestReviewResult, review);
    if (!reviewPasses(review)) {
      const { storyRouterStep } = await import("../../story/story-router/story-router.js");
      return storyRouterStep({ reason: "failed-review", currentStory: input.currentStory });
    }

    return commitReviewedStoryStep({
      currentStory: input.currentStory,
      implementationSummary: input.implementationSummary,
    });
  });
