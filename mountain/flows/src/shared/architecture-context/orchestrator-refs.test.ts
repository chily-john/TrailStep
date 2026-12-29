import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import {
  ORCHESTRATOR_ARCHITECTURE_REFS,
  ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP,
  orchestratorArchitectureRefsForStep,
} from "./architecture-context.js";
import { loadArchitectureContext } from "./load.js";

const acceptedProject = fileURLToPath(new URL("./fixtures/accepted", import.meta.url));

describe("orchestrator architecture refs", () => {
  it("declares the six decision-relevant charter rulings on the decide step only", () => {
    expect(orchestratorArchitectureRefsForStep("decide")).toEqual([
      "charter#product-purpose",
      "charter#important-non-goals",
      "charter#critical-product-guarantees",
      "charter#named-replaceable-boundaries",
      "charter#determinism-and-durability-expectations",
      "charter#credible-near-term-axes-of-variation",
    ]);
    expect(orchestratorArchitectureRefsForStep("load-charter")).toEqual([]);
    expect(orchestratorArchitectureRefsForStep("dispatch")).toEqual([]);
    expect(orchestratorArchitectureRefsForStep("ask-human")).toEqual([]);

    const declared = Object.values(ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP).flat();
    expect(new Set(ORCHESTRATOR_ARCHITECTURE_REFS).size).toBe(
      ORCHESTRATOR_ARCHITECTURE_REFS.length,
    );
    expect(new Set(ORCHESTRATOR_ARCHITECTURE_REFS)).toEqual(new Set(declared));
  });

  it("resolves every orchestrator ref from the accepted architecture fixture", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: acceptedProject,
      stepId: "load-charter",
      refs: ORCHESTRATOR_ARCHITECTURE_REFS,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.context.refs.map((entry) => entry.ref)).toEqual([
      ...ORCHESTRATOR_ARCHITECTURE_REFS,
    ]);
    for (const ref of result.context.refs) {
      expect(ref.content.trim().length, `${ref.ref} content`).toBeGreaterThan(0);
    }
  });
});
