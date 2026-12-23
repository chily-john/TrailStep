import { Document, fail, type StepFactory, state, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import { requireArchitectureContext } from "../../../shared/story/story.js";
import { reviewImplementationStrategyStep } from "../review-implementation-strategy/review-implementation-strategy.js";
import {
  type CreateOrImproveImplementationStrategyInput,
  createOrImproveImplementationStrategyPrompt,
} from "./prompt.js";

export const createOrImproveImplementationStrategyStep: StepFactory<
  CreateOrImproveImplementationStrategyInput,
  Document
> = step({
  id: "create-or-improve-implementation-strategy",
})
  .prompt(createOrImproveImplementationStrategyPrompt, {
    agent: "planner",
    output: Document,
  })
  .do(async (implementationStrategy, input) => {
    await state.set("implementationStrategy", implementationStrategy);
    // The planner's own refs are verified upstream, but the reviewer renders its
    // own map entry, so verify that pair before this hand-off. Without it, a
    // reviewer entry that drifted past the loaded context throws from the
    // prompt renderer instead of failing with a typed architecture failure.
    const architecture = await requireArchitectureContext(
      "create-or-improve-implementation-strategy",
      architectureRefsForStep("review-implementation-strategy"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    return reviewImplementationStrategyStep({
      featureDoc: input.featureDoc,
      implementationStrategy,
      attempt: input.attempt,
      architectureContext: architecture.context,
    });
  });
