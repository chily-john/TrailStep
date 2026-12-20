import type { ContinuationResult } from "@trailstep/authoring";
import { state, step } from "@trailstep/authoring";
import {
  normalizeTakeItAwayWorkflowOptions,
  type TakeItAwayInput,
} from "../../../../shared/shared.js";
import { STORY_STATE_KEYS } from "../../../shared/story/story.js";
import { loadArchitectureContextStep } from "../load-architecture-context/load-architecture-context.js";

export const initializeTakeItAwayStep = step({ id: "initialize-take-it-away" }).do(
  async (input: TakeItAwayInput): Promise<ContinuationResult> => {
    await state.set(STORY_STATE_KEYS.workflowOptions, normalizeTakeItAwayWorkflowOptions(input));
    await state.set(STORY_STATE_KEYS.workflowWarnings, []);
    return loadArchitectureContextStep(input);
  },
);
