import { describe, expect, it } from "vitest";

import type { ResolvedVerificationContract } from "../shared/verification-contract/verification-contract.js";
import { validateOrchestratorAction } from "./action-validation.js";
import {
  ORCHESTRATOR_FAILURE_CODES,
  type OrchestratorVerifyAction,
  orchestratorActionShape,
} from "./schema.js";

const contract: ResolvedVerificationContract = {
  schemaVersion: 1,
  source: "file",
  commands: {
    edit: "pnpm lint",
    fullGate: "pnpm verify",
  },
};

function verify(keys: readonly string[], cwd?: string): OrchestratorVerifyAction {
  return { type: "verify", keys, ...(cwd === undefined ? {} : { cwd }) };
}

describe("orchestrator verify action shape", () => {
  it("accepts empty, over-bound, duplicate and unknown keys at the JSON shape boundary", () => {
    expect(orchestratorActionShape.diagnostics(verify([]))).toEqual([]);
    expect(orchestratorActionShape.diagnostics(verify(["a", "b", "c", "d", "e", "f"]))).toEqual([]);
    expect(orchestratorActionShape.diagnostics(verify(["edit", "edit"]))).toEqual([]);
    expect(orchestratorActionShape.diagnostics(verify(["unknown"]))).toEqual([]);
    expect(orchestratorActionShape.diagnostics(verify(["edit"], ""))).toEqual([]);
  });

  it("rejects non-string keys and unknown action fields at the shape boundary", () => {
    expect(
      orchestratorActionShape.diagnostics({ type: "verify", keys: [42] }).length,
    ).toBeGreaterThan(0);
    expect(
      orchestratorActionShape.diagnostics({ type: "verify", keys: ["edit"], extra: true }).length,
    ).toBeGreaterThan(0);
    expect(orchestratorActionShape.diagnostics({ type: "verify" }).length).toBeGreaterThan(0);
  });
});

describe("validateOrchestratorAction verify semantics", () => {
  it("rejects empty, over-bound, blank and duplicate keys with typed actionInvalid details", () => {
    expect(
      validateOrchestratorAction(verify([]), { verificationContract: contract }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "empty_verify_keys", keys: [] },
      },
    });
    expect(
      validateOrchestratorAction(verify(["a", "b", "c", "d", "e", "f"]), {
        verificationContract: contract,
      }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "too_many_verify_keys", maxKeys: 5 },
      },
    });
    expect(
      validateOrchestratorAction(verify(["edit", "  "]), { verificationContract: contract }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "blank_verify_key", keys: ["edit", "  "] },
      },
    });
    expect(
      validateOrchestratorAction(verify([" edit ", "edit"]), { verificationContract: contract }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "duplicate_verify_keys", keys: ["edit", "edit"] },
      },
    });
    expect(
      validateOrchestratorAction(verify(["edit"], "   "), { verificationContract: contract }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: { reason: "blank_verify_cwd", cwd: "   " },
      },
    });
  });

  it("fails closed with verificationContractUnavailable before membership when no contract or zero commands exist", () => {
    expect(validateOrchestratorAction(verify(["edit"]))).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.verificationContractUnavailable,
        details: { keys: ["edit"], availableKeys: [] },
      },
    });
    expect(
      validateOrchestratorAction(verify(["edit"]), {
        verificationContract: { schemaVersion: 1, source: "none", commands: {} },
      }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.verificationContractUnavailable,
        details: { keys: ["edit"], availableKeys: [] },
      },
    });
  });

  it("rejects unknown keys with missingKeys and availableKeys details", () => {
    expect(
      validateOrchestratorAction(verify(["edit", "missing"]), {
        verificationContract: contract,
      }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: {
          reason: "unknown_verify_keys",
          keys: ["edit", "missing"],
          missingKeys: ["missing"],
          availableKeys: ["edit", "fullGate"],
        },
      },
    });
  });

  it("normalizes a valid verify action while preserving key order and cwd", () => {
    expect(
      validateOrchestratorAction(verify([" fullGate ", "edit"], " /tmp/project "), {
        verificationContract: contract,
      }),
    ).toEqual({
      ok: true,
      action: { type: "verify", keys: ["fullGate", "edit"], cwd: "/tmp/project" },
    });
    expect(
      validateOrchestratorAction(verify(["edit"]), { verificationContract: contract }),
    ).toEqual({
      ok: true,
      action: { type: "verify", keys: ["edit"] },
    });
  });
});
