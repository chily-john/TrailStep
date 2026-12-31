import { describe, expect, it } from "vitest";

import {
  evidenceCoverageFromDigest,
  PROJECT_CONTEXT_LIMITS,
  PROJECT_CONTRACT_FAILURE_CODES,
  resolveProjectContracts,
  validatePersistedProjectContractState,
} from "./project-context.js";

describe("project-context front door", () => {
  it("exposes the shared evidence-coverage projection through the door", () => {
    const coverage = evidenceCoverageFromDigest({
      entries: [{}, {}],
      truncated: true,
      coverage: "partial",
      diagnostics: [{ code: "budget-exceeded", message: "limit reached" }],
    });

    expect(coverage).toEqual({
      entries: 2,
      truncated: true,
      coverage: "partial",
      diagnostics: [{ code: "budget-exceeded", message: "limit reached" }],
    });
  });

  it("exposes one snapshot resolver and the closed persisted-state validator", async () => {
    const resolved = await resolveProjectContracts({
      consumer: "validation",
      projectDirectory: undefined,
      stepId: "load-project-contracts",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.state.schemaVersion).toBe(1);
    expect(
      validatePersistedProjectContractState(resolved.state, "validation", "load-project-contracts")
        .ok,
    ).toBe(true);
    expect(PROJECT_CONTRACT_FAILURE_CODES.stateMissing).toBe("project_contracts_state_missing");
    expect(PROJECT_CONTEXT_LIMITS.maxNotes).toBe(8);
  });
});
