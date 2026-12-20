import { step } from "@trailstep/authoring";
import { initializeTakeItAwayStep } from "../../feature-implementation/steps/bootstrap/initialize-take-it-away/initialize-take-it-away.js";
import { takeItAwayInput } from "../../shared/shared.js";
import { grillPrompt } from "./prompt.js";

export const grillStep = step({ id: "grill" })
  .prompt(grillPrompt, {
    agent: "grillingAgent",
    mode: "interactive",
    output: takeItAwayInput,
  })
  .do((output) => initializeTakeItAwayStep(output));
