import { fail, type StepFactory, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import { MAX_IMPLEMENTATION_DOC_REVIEW_ATTEMPTS } from "../../../../shared/review-limits.js";
import type { ReviewResult } from "../../../shared/story/review-schema.js";
import { reviewOutput, reviewPasses } from "../../../shared/story/review-schema.js";
import { requireArchitectureContext } from "../../../shared/story/story-state.js";
import { createOrImproveImplementationStrategyStep } from "../create-or-improve-implementation-strategy/step.js";
import { sliceImplementationStoriesStep } from "../slice-implementation-stories/step.js";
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

    // The retry re-enters this review, so verify the reviewer's own refs here
    // instead of re-forwarding a context that was only checked for the planner.
    const architecture = await requireArchitectureContext(
      "review-implementation-strategy",
      architectureRefsForStep("review-implementation-strategy"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }

    return createOrImproveImplementationStrategyStep({
      featureDoc: input.featureDoc,
      previousReview: review,
      attempt: input.attempt + 1,
      architectureContext: architecture.context,
    });
  });
