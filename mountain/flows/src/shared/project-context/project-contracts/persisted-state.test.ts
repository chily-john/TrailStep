import { describe, expect, it } from "vitest";

import type { ArchitectureRef } from "../../architecture-context/architecture-context.js";
import {
  PROJECT_CONTRACT_FAILURE_CODES,
  projectContractStateMissingFailure,
  validatePersistedProjectContractState,
} from "./project-contracts.js";
import type {
  PersistedProjectContractState,
  ProjectContractConsumer,
} from "./project-contracts.types.js";

const ARCH_REFS: readonly ArchitectureRef[] = [
  "charter#product-purpose",
  "charter#important-non-goals",
  "charter#critical-product-guarantees",
  "charter#named-replaceable-boundaries",
  "charter#determinism-and-durability-expectations",
  "charter#credible-near-term-axes-of-variation",
];

function validState(consumer: ProjectContractConsumer): PersistedProjectContractState {
  const architecture =
    consumer === "orchestrator"
      ? {
          mode: "required" as const,
          refs: ARCH_REFS,
          resolution: {
            ok: true as const,
            context: {
              refs: ARCH_REFS.map((ref) => ({
                ref,
                heading: ref,
                sourcePath: "charter.md",
                content: "ruling",
              })),
            },
          },
        }
      : consumer === "validation"
        ? { mode: "skipped" as const }
        : { mode: "optional" as const, context: { availability: "absent" as const } };
  return {
    schemaVersion: 1,
    consumer,
    snapshot: {
      schemaVersion: 1,
      consumer,
      architecture,
      verification: {
        ok: true,
        contract: { schemaVersion: 1, source: "none", commands: {} },
      },
      surface: { ok: true, present: false },
    },
    sections: {
      ...(architecture.mode === "required"
        ? { architecture: "## Project architecture context\n\nruling" }
        : {}),
      verification: "## Project verification contract\n\nSource: none",
      surface: "## Project surface contract\n\nSource: none",
    },
  };
}

describe("validatePersistedProjectContractState", () => {
  it("accepts a closed valid state for every consumer", () => {
    for (const consumer of [
      "orchestrator",
      "validation",
      "implementationLoop",
      "projectReview",
      "retro",
    ] as const) {
      const result = validatePersistedProjectContractState(validState(consumer), consumer, "step");
      expect(result.ok, consumer).toBe(true);
    }
  });

  it("rejects unknown top-level fields, wrong consumer and wrong schema versions", () => {
    const state = validState("validation");
    for (const value of [null, "state", [], { ...state, extra: true }]) {
      const result = validatePersistedProjectContractState(value, "validation", "plan-validation");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.failure.code).toBe(PROJECT_CONTRACT_FAILURE_CODES.stateInvalid);
      }
    }
    const wrongConsumer = validatePersistedProjectContractState(
      validState("retro"),
      "validation",
      "plan-validation",
    );
    expect(wrongConsumer.ok).toBe(false);
    if (!wrongConsumer.ok) {
      expect(wrongConsumer.failure.details).toMatchObject({
        stepId: "plan-validation",
        reason: "wrong_consumer",
      });
    }
    const wrongVersion = validatePersistedProjectContractState(
      { ...state, schemaVersion: 2 },
      "validation",
      "plan-validation",
    );
    expect(wrongVersion.ok).toBe(false);
  });

  it("rejects nested architecture, verification and surface corruption", () => {
    const base = validState("validation");

    const archWrongMode = structuredClone(base) as Record<string, unknown>;
    const snapshot = archWrongMode.snapshot as Record<string, unknown>;
    snapshot.architecture = { mode: "optional", context: { availability: "absent" } };
    const archResult = validatePersistedProjectContractState(
      archWrongMode,
      "validation",
      "load-project-contracts",
    );
    expect(archResult.ok).toBe(false);
    if (!archResult.ok) {
      expect(archResult.failure.details).toMatchObject({
        reason: "wrong_mode",
        field: "snapshot.architecture.mode",
      });
    }

    const verificationBad = structuredClone(base) as unknown as {
      snapshot: Record<string, unknown>;
    };
    verificationBad.snapshot.verification = {
      ok: false,
      failure: {
        code: "verification_contract_invalid",
        message: "bad",
        path: ".mountain/verification.json",
        stepId: "load-project-contracts",
        unexpected: true,
      } as never,
    };
    const verificationResult = validatePersistedProjectContractState(
      verificationBad,
      "validation",
      "load-project-contracts",
    );
    expect(verificationResult.ok).toBe(false);
    if (!verificationResult.ok) {
      expect(verificationResult.failure.details).toMatchObject({
        field: "snapshot.verification.failure",
      });
    }

    const surfaceBad = structuredClone(base) as unknown as {
      snapshot: Record<string, unknown>;
    };
    surfaceBad.snapshot.surface = {
      ok: true,
      present: true,
      contract: { schemaVersion: 1, surfaces: {} },
    };
    const surfaceResult = validatePersistedProjectContractState(
      surfaceBad,
      "validation",
      "load-project-contracts",
    );
    expect(surfaceResult.ok).toBe(false);
    if (!surfaceResult.ok) {
      expect(surfaceResult.failure.details).toMatchObject({ reason: "empty_object" });
      expect(String(surfaceResult.failure.details?.field)).toContain("snapshot.surface");
    }
  });

  it("rejects missing or corrupt rendered sections", () => {
    const base = validState("validation");
    const missingVerification = structuredClone(base) as unknown as {
      sections: Record<string, unknown>;
    };
    delete missingVerification.sections.verification;
    const result = validatePersistedProjectContractState(
      missingVerification,
      "validation",
      "load-project-contracts",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.details).toMatchObject({
        reason: "wrong_type",
        field: "sections.verification",
      });
    }

    const requiredArchitecture = structuredClone(validState("orchestrator")) as unknown as {
      sections: Record<string, unknown>;
    };
    delete requiredArchitecture.sections.architecture;
    const archResult = validatePersistedProjectContractState(
      requiredArchitecture,
      "orchestrator",
      "load-charter",
    );
    expect(archResult.ok).toBe(false);
    if (!archResult.ok) {
      expect(archResult.failure.details).toMatchObject({
        reason: "missing_required_key",
        field: "sections.architecture",
      });
    }
  });
});

describe("projectContractStateMissingFailure", () => {
  it("names the step and missing persisted keys", () => {
    const failure = projectContractStateMissingFailure({
      stepId: "plan-validation",
      missingKeys: ["validation.contracts"],
    });
    expect(failure.code).toBe("project_contracts_state_missing");
    expect(failure.details).toEqual({
      stepId: "plan-validation",
      path: ".mountain",
      missingKeys: ["validation.contracts"],
    });
    expect(failure.message).toContain("validation.contracts");
  });
});
