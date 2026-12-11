import { Document, fail, state, step } from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import { requireArchitectureContext } from "../../../shared/story/story.js";
import { createOrImproveImplementationStrategyStep } from "../../strategy/create-or-improve-implementation-strategy/create-or-improve-implementation-strategy.js";
import { createFeatureDocPrompt } from "./prompt.js";

export const createFeatureDocStep = step({ id: "create-feature-doc" })
  .prompt(createFeatureDocPrompt, {
    agent: "featureWriter",
    output: Document,
  })
  .do(async (featureDoc) => {
    await state.set("featureDoc", featureDoc);
    const architecture = await requireArchitectureContext(
      "create-feature-doc",
      // This step hands the context straight to the planner's prompt, so verify
      // the planner's declared refs before the hand-off.
      architectureRefsForStep("create-or-improve-implementation-strategy"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    return createOrImproveImplementationStrategyStep({
      featureDoc,
      attempt: 1,
      architectureContext: architecture.context,
    });
  });
