import { describe, expect, it } from "vitest";

import { validateVerificationContractDocument } from "./schema.js";
import {
  DETERMINISTIC_VERIFICATION_COMMAND_KEYS,
  EXCLUDED_VERIFICATION_COMMAND_KEYS,
  isDeterministicVerificationCommandKey,
  isExcludedVerificationCommandKey,
  VERIFICATION_COMMAND_KEYS,
  VERIFICATION_COMMAND_MAX_LENGTH,
  VERIFICATION_CONTRACT_FAILURE_CODES,
  VERIFICATION_CONTRACT_PATH,
  verificationContractStateMissingFailure,
} from "./verification-contract.js";

const STEP_ID = "load-charter";

function validDocument(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    commands: {
      edit: "pnpm lint",
      focusedTests: "pnpm --filter @mountain/flows test:fast",
      fullGate: "pnpm verify",
      realSurface: "pnpm build",
      generatedSync: "pnpm arch:check --emit-skill .agents/skills/trailstep-architecture/SKILL.md",
    },
  };
}

function withCommand(key: string, command: unknown): Record<string, unknown> {
  const document = validDocument();
  const commands = { ...(document.commands as Record<string, unknown>) };
  commands[key] = command;
  document.commands = commands;
  return document;
}

function expectInvalid(value: unknown, expected: Record<string, unknown>): void {
  const result = validateVerificationContractDocument(value, STEP_ID);
  expect(result.ok).toBe(false);
  if (result.ok) {
    return;
  }
  expect(result.failure.code).toBe(VERIFICATION_CONTRACT_FAILURE_CODES.invalid);
  expect(result.failure.details).toMatchObject({
    path: VERIFICATION_CONTRACT_PATH,
    stepId: STEP_ID,
    ...expected,
  });
}

describe("validateVerificationContractDocument", () => {
  it("accepts the complete schemaVersion-1 document with optional guidance", () => {
    const result = validateVerificationContractDocument(
      { ...validDocument(), guidance: "Focused variants live in guidance." },
      STEP_ID,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.document.schemaVersion).toBe(1);
    expect(result.document.commands.edit).toBe("pnpm lint");
    expect(result.document.commands.generatedSync).toContain("--emit-skill");
    expect(result.document.guidance).toBe("Focused variants live in guidance.");
  });

  it("accepts commands at the 1000-character bound and guidance at 4000 characters", () => {
    const maxCommand = `node ${"a".repeat(VERIFICATION_COMMAND_MAX_LENGTH - "node ".length)}`;
    expect(maxCommand).toHaveLength(VERIFICATION_COMMAND_MAX_LENGTH);
    const documents = [
      withCommand("edit", maxCommand),
      { ...validDocument(), guidance: "x".repeat(4_000) },
    ];
    for (const document of documents) {
      expect(validateVerificationContractDocument(document, STEP_ID).ok).toBe(true);
    }
  });

  it("rejects non-object documents", () => {
    for (const value of [null, [], "contract", 1]) {
      expectInvalid(value, { reason: "not_an_object" });
    }
  });

  it("rejects unknown top-level and command keys", () => {
    expectInvalid({ ...validDocument(), extra: true }, { field: "extra", reason: "unknown_field" });
    expectInvalid(withCommand("extra", "pnpm lint"), {
      field: "commands.extra",
      key: "extra",
      reason: "unknown_field",
    });
  });

  it("rejects missing top-level keys and a missing commands.generatedSync", () => {
    const missingSchemaVersion = validDocument();
    delete missingSchemaVersion.schemaVersion;
    expectInvalid(missingSchemaVersion, {
      field: "schemaVersion",
      reason: "missing_required_key",
    });

    const missingCommands = validDocument();
    delete missingCommands.commands;
    expectInvalid(missingCommands, { field: "commands", reason: "missing_required_key" });

    const commands = { ...(validDocument().commands as Record<string, unknown>) };
    delete commands.generatedSync;
    const result = validateVerificationContractDocument({ ...validDocument(), commands }, STEP_ID);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("verification_contract_invalid");
    expect(result.failure.details).toMatchObject({
      path: ".mountain/verification.json",
      stepId: STEP_ID,
      field: "commands.generatedSync",
      key: "generatedSync",
      reason: "missing_required_key",
    });
    expect(result.failure.message).toContain("omit .mountain/verification.json");
    expect(result.failure.message).toContain("honest real command for generatedSync");
  });

  it("rejects wrong types for top-level fields and command values", () => {
    expectInvalid(
      { ...validDocument(), schemaVersion: "1" },
      {
        field: "schemaVersion",
        reason: "wrong_type",
      },
    );
    expectInvalid(
      { ...validDocument(), commands: [] },
      {
        field: "commands",
        reason: "wrong_type",
      },
    );
    expectInvalid(withCommand("edit", 42), {
      field: "commands.edit",
      key: "edit",
      reason: "wrong_type",
    });
    expectInvalid(
      { ...validDocument(), guidance: 42 },
      {
        field: "guidance",
        reason: "wrong_type",
      },
    );
  });

  it("rejects empty, blank, untrimmed, newline and overlong commands", () => {
    expectInvalid(withCommand("edit", ""), {
      field: "commands.edit",
      key: "edit",
      reason: "empty_command",
    });
    expectInvalid(withCommand("edit", "   "), {
      field: "commands.edit",
      key: "edit",
      reason: "empty_command",
    });
    expectInvalid(withCommand("edit", " pnpm lint"), {
      field: "commands.edit",
      key: "edit",
      reason: "untrimmed_command",
    });
    expectInvalid(withCommand("edit", "pnpm lint\nrm -rf dist"), {
      field: "commands.edit",
      key: "edit",
      reason: "command_contains_newline",
    });
    const overlong = `node ${"a".repeat(VERIFICATION_COMMAND_MAX_LENGTH)}`;
    expectInvalid(withCommand("edit", overlong), {
      field: "commands.edit",
      key: "edit",
      reason: "command_too_long",
    });
  });

  it("rejects shell metacharacters, backticks, substitution and non-allowlisted commands", () => {
    const cases: readonly { readonly command: string; readonly commandReason: string }[] = [
      { command: "pnpm lint | tee log.txt", commandReason: "shell metacharacter '|'" },
      { command: "pnpm lint `id`", commandReason: "backtick command substitution" },
      { command: "pnpm lint $(id)", commandReason: "command substitution" },
      { command: 'node -e "unterminated', commandReason: "unterminated quoted argument" },
      { command: "rm -rf dist", commandReason: "command 'rm' is not allowlisted" },
      {
        command: "git push origin main",
        commandReason: "git subcommand 'push' is not allowlisted",
      },
    ];
    for (const testCase of cases) {
      const result = validateVerificationContractDocument(
        withCommand("edit", testCase.command),
        STEP_ID,
      );
      expect(result.ok, testCase.command).toBe(false);
      if (result.ok) {
        continue;
      }
      expect(result.failure.details).toMatchObject({
        field: "commands.edit",
        key: "edit",
      });
      expect(result.failure.details?.reason).toMatch(/^command_(?:parse_failed|policy_rejected)$/u);
      expect(String(result.failure.details?.commandReason)).toContain(testCase.commandReason);
    }
  });

  it("rejects overlong guidance", () => {
    expectInvalid(
      { ...validDocument(), guidance: "x".repeat(4_001) },
      {
        field: "guidance",
        reason: "guidance_too_long",
      },
    );
  });

  it("returns verification_contract_unsupported_version for numeric schemaVersion other than 1", () => {
    const result = validateVerificationContractDocument(
      { ...validDocument(), schemaVersion: 2 },
      STEP_ID,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("verification_contract_unsupported_version");
    expect(result.failure.details).toEqual({
      path: VERIFICATION_CONTRACT_PATH,
      stepId: STEP_ID,
      field: "schemaVersion",
      schemaVersion: 2,
      supportedVersions: [1],
    });
  });
});

describe("deterministic verification command vocabulary", () => {
  it("excludes generatedSync from deterministic keys while schemaVersion 1 still requires it", () => {
    expect(DETERMINISTIC_VERIFICATION_COMMAND_KEYS).toEqual([
      "edit",
      "focusedTests",
      "fullGate",
      "realSurface",
    ]);
    expect(EXCLUDED_VERIFICATION_COMMAND_KEYS).toEqual(["generatedSync"]);
    expect(VERIFICATION_COMMAND_KEYS).toContain("generatedSync");
    expect(DETERMINISTIC_VERIFICATION_COMMAND_KEYS).not.toContain("generatedSync");

    for (const key of DETERMINISTIC_VERIFICATION_COMMAND_KEYS) {
      expect(isDeterministicVerificationCommandKey(key)).toBe(true);
      expect(isExcludedVerificationCommandKey(key)).toBe(false);
    }
    expect(isDeterministicVerificationCommandKey("generatedSync")).toBe(false);
    expect(isExcludedVerificationCommandKey("generatedSync")).toBe(true);
    expect(isExcludedVerificationCommandKey("edit")).toBe(false);

    const accepted = validateVerificationContractDocument(validDocument(), STEP_ID);
    expect(accepted.ok).toBe(true);
    if (accepted.ok) {
      expect(accepted.document.commands.generatedSync).toContain("pnpm arch:check");
    }
    const commands = { ...(validDocument().commands as Record<string, unknown>) };
    delete commands.generatedSync;
    expect(validateVerificationContractDocument({ ...validDocument(), commands }, STEP_ID).ok).toBe(
      false,
    );
  });
});

describe("verificationContractStateMissingFailure", () => {
  it("builds the typed replay state-missing failure with stepId and missingKeys", () => {
    const failure = verificationContractStateMissingFailure({
      stepId: "load-charter",
      missingKeys: ["orchestrator.verificationContract", "orchestrator.verificationSection"],
    });
    expect(failure.code).toBe(VERIFICATION_CONTRACT_FAILURE_CODES.stateMissing);
    expect(failure.code).toBe("verification_contract_state_missing");
    expect(failure.details).toEqual({
      stepId: "load-charter",
      missingKeys: ["orchestrator.verificationContract", "orchestrator.verificationSection"],
    });
    expect(failure.message).toContain("load-charter");
  });
});
