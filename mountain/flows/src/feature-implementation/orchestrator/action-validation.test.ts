import { describe, expect, it } from "vitest";

import type { ResolvedVerificationContract } from "../../shared/verification-contract/verification-contract.js";
import { parseOwnerWaiverAnswer, validateOrchestratorAction } from "./action-validation.js";
import {
  ORCHESTRATOR_FAILURE_CODES,
  type OrchestratorVerifyAction,
  orchestratorActionShape,
  orchestratorWaiverAnswerShape,
} from "./schema.js";

const contract: ResolvedVerificationContract = {
  schemaVersion: 1,
  source: "file",
  commands: {
    edit: "pnpm lint",
    fullGate: "pnpm verify",
    generatedSync: "pnpm arch:sync",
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

  it("rejects declared excluded writing keys with excluded_verify_keys details and filters them out of availableKeys", () => {
    expect(
      validateOrchestratorAction(verify(["edit", "generatedSync"]), {
        verificationContract: contract,
      }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
        details: {
          reason: "excluded_verify_keys",
          keys: ["edit", "generatedSync"],
          excludedKeys: ["generatedSync"],
          availableKeys: ["edit", "fullGate"],
        },
      },
    });

    expect(
      validateOrchestratorAction(verify(["generatedSync"]), {
        verificationContract: {
          schemaVersion: 1,
          source: "package_json_fallback",
          commands: { generatedSync: "pnpm run generated:check" },
        },
      }),
    ).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.verificationContractUnavailable,
        details: { keys: ["generatedSync"], availableKeys: [] },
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

describe("orchestrator typed owner waiver validation", () => {
  it("accepts the optional waiver boolean at the shape boundary and rejects non-boolean waiver values", () => {
    expect(
      orchestratorActionShape.diagnostics({ type: "ask_human", question: "Ship?", waiver: true }),
    ).toEqual([]);
    expect(
      orchestratorActionShape.diagnostics({ type: "ask_human", question: "Ship?", waiver: false }),
    ).toEqual([]);
    expect(
      orchestratorActionShape.diagnostics({ type: "ask_human", question: "Ship?", waiver: "yes" })
        .length,
    ).toBeGreaterThan(0);
    expect(orchestratorActionShape.diagnostics({ type: "ask_human" }).length).toBeGreaterThan(0);
  });

  it("normalizes ask_human keeping waiver only when true and rejecting non-boolean waiver", () => {
    expect(
      validateOrchestratorAction({ type: "ask_human", question: "Ship?", waiver: true }),
    ).toEqual({
      ok: true,
      action: { type: "ask_human", question: "Ship?", waiver: true },
    });
    expect(
      validateOrchestratorAction({ type: "ask_human", question: "Ship?", waiver: false }),
    ).toEqual({
      ok: true,
      action: { type: "ask_human", question: "Ship?" },
    });
    expect(validateOrchestratorAction({ type: "ask_human", question: "Ship?" })).toEqual({
      ok: true,
      action: { type: "ask_human", question: "Ship?" },
    });
    expect(
      validateOrchestratorAction({ type: "ask_human", question: "Ship?", waiver: "yes" as never }),
    ).toMatchObject({
      ok: false,
      failure: { code: ORCHESTRATOR_FAILURE_CODES.actionInvalid },
    });
  });

  it("requires approve boolean and non-empty trimmed reason in the waiver answer shape and parser", () => {
    expect(
      orchestratorWaiverAnswerShape.diagnostics({ approve: true, reason: "Ship it." }),
    ).toEqual([]);
    expect(orchestratorWaiverAnswerShape.diagnostics({ approve: true })).not.toEqual([]);
    expect(orchestratorWaiverAnswerShape.diagnostics({ approve: "yes", reason: "x" })).not.toEqual(
      [],
    );
    expect(
      orchestratorWaiverAnswerShape.diagnostics({ approve: true, reason: "x", extra: 1 }),
    ).not.toEqual([]);

    expect(parseOwnerWaiverAnswer({ approve: true, reason: "  Ship it.  " })).toEqual({
      ok: true,
      approve: true,
      reason: "Ship it.",
    });
    expect(parseOwnerWaiverAnswer({ approve: false, reason: "Run the gate first." })).toEqual({
      ok: true,
      approve: false,
      reason: "Run the gate first.",
    });

    const invalidAnswers: readonly unknown[] = [
      undefined,
      null,
      "approve",
      [],
      {},
      { approve: true },
      { reason: "Ship it." },
      { approve: "yes", reason: "Ship it." },
      { approve: true, reason: 42 },
      { approve: true, reason: "" },
      { approve: true, reason: "   " },
      { approve: true, reason: "Ship it.", extra: true },
    ];
    for (const raw of invalidAnswers) {
      const parsed = parseOwnerWaiverAnswer(raw);
      expect(parsed.ok, JSON.stringify(raw)).toBe(false);
      if (!parsed.ok) {
        expect(parsed.failure.code).toBe(ORCHESTRATOR_FAILURE_CODES.ownerWaiverAnswerInvalid);
        expect(parsed.failure.details.received).toEqual(raw ?? null);
      }
    }
  });
});
