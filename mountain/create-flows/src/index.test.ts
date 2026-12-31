import { describe, expect, it } from "vitest";
import {
  architectureCharter,
  type CreateFlowsWorkflowId,
  grillItAway,
  takeItAway,
  workflows,
} from "./index.js";

describe("@trailstep/create-flows deprecated alias", () => {
  it("re-exports the @mountain/flows workflows with unchanged ids and routing", () => {
    const ids: readonly CreateFlowsWorkflowId[] = [
      architectureCharter.id as CreateFlowsWorkflowId,
      grillItAway.id as CreateFlowsWorkflowId,
      takeItAway.id as CreateFlowsWorkflowId,
    ];
    expect(ids).toEqual(["architecture-charter", "grill-it-away", "take-it-away"]);
    expect(Object.keys(workflows).sort()).toEqual([
      "agentCell",
      "architectureCharter",
      "grillItAway",
      "implementationLoop",
      "orchestrator",
      "projectReview",
      "retro",
      "takeItAway",
      "validation",
    ]);
  });
});
