import { fail, type StepFactory, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import { MAX_IMPLEMENTATION_DOC_REVIEW_ATTEMPTS } from "../../../../shared/shared.js";
import type { ReviewResult } from "../../../shared/story/story.js";
import {
  requireArchitectureContext,
  reviewOutput,
  reviewPasses,
} from "../../../shared/story/story.js";
import { routeFailedReviewStep } from "../planning-checkpoint/planning-checkpoint.js";
import { sliceImplementationStoriesStep } from "../slice-implementation-stories/slice-implementation-stories.js";
import {
  type ReviewImplementationStrategyInput,
  reviewImplementationStrategyPrompt,
} from "./prompt.js";

export const reviewImplementationStrategyStep: StepFactory<
  ReviewImplementationStrategyInput,
  ReviewResult
> = step({ id: "review-implementation-strategy" })
  .prompt<ReviewImplementationStrategyInput, ReviewResult>(reviewImplementationStrategyPrompt, {
    agent: "reviewer",
    output: reviewOutput,
  })
  .do(async (review, input) => {
    if (reviewPasses(review)) {
      // The slicer declares a different ref pair than the planner and reviewer,
      // so verify coverage before handing the context to its prompt.
      const architecture = await requireArchitectureContext(
        "review-implementation-strategy",
        architectureRefsForStep("slice-implementation-stories"),
      );
      if (!architecture.ok) {
        return fail(architecture.failure);
      }
      return sliceImplementationStoriesStep({
        featureDoc: input.featureDoc,
        implementationStrategy: input.implementationStrategy,
        architectureContext: architecture.context,
      });
    }

    if (input.attempt >= MAX_IMPLEMENTATION_DOC_REVIEW_ATTEMPTS) {
      return fail({
        code: "implementation_strategy_review_exhausted",
        message: `implementation-strategy.md failed review ${MAX_IMPLEMENTATION_DOC_REVIEW_ATTEMPTS} times in a row (last score ${review.score}/5).`,
        details: { review, implementationStrategyPath: input.implementationStrategy.path },
      });
    }

    // The failed-review retry is a dispatcher step in the planning-checkpoint
    // folder: with the checkpoint enabled it parks on the strategy review
    // checkpoint, and with it disabled it re-enters the planner exactly as the
    // old inline retry did. The review cap check above stays here because it
    // fails before any routing decision.
    return routeFailedReviewStep({
      featureDoc: input.featureDoc,
      implementationStrategy: input.implementationStrategy,
      review,
      attempt: input.attempt,
    });
  });
