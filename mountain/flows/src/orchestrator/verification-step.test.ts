import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const state = {
    isReplayingCompletedStep: false,
    projectCwd: undefined as string | undefined,
    executionCwd: undefined as string | undefined,
  };
  const globalState = {
    get: async <T>(key: string): Promise<T | undefined> => store.get(key) as T | undefined,
    set: async (key: string, value: unknown): Promise<void> => {
      store.set(key, value);
    },
  };
  return { store, state, globalState };
});

vi.mock("@trailstep/authoring", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/authoring")>();
  return { ...actual, state: fake.state, globalState: fake.globalState };
});

import { ORCHESTRATOR_STATE_KEYS } from "./schema.js";
import { readResolvedVerificationContract } from "./verification-step.js";

const createdDirectories: string[] = [];

beforeEach(() => {
  fake.store.clear();
  fake.state.isReplayingCompletedStep = false;
  fake.state.projectCwd = undefined;
  fake.state.executionCwd = undefined;
});

afterEach(async () => {
  for (const directory of createdDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("readResolvedVerificationContract", () => {
  it("resolves and persists the contract and rendered section live", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-verification-step-"));
    createdDirectories.push(projectDirectory);
    await mkdir(join(projectDirectory, ".mountain"), { recursive: true });
    await writeFile(
      join(projectDirectory, ".mountain", "verification.json"),
      JSON.stringify({
        schemaVersion: 1,
        commands: {
          edit: "pnpm lint",
          focusedTests: "pnpm test",
          fullGate: "pnpm verify",
          realSurface: "pnpm build",
          generatedSync: "pnpm arch:check --check",
        },
      }),
      "utf8",
    );
    fake.state.projectCwd = projectDirectory;

    const result = await readResolvedVerificationContract();

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.contract).toMatchObject({ schemaVersion: 1, source: "file" });
    expect(result.contract.commands.fullGate).toBe("pnpm verify");
    expect(result.verification).toContain("## Project verification contract");
    expect(result.verification).toContain("Source: file (.mountain/verification.json)");
    expect(result.verification).toContain("- fullGate: `pnpm verify`");
    expect(fake.store.get(ORCHESTRATOR_STATE_KEYS.verificationContract)).toEqual(result.contract);
    expect(fake.store.get(ORCHESTRATOR_STATE_KEYS.verificationSection)).toBe(result.verification);
  });

  it("replays the persisted contract and section instead of re-reading the project", async () => {
    const persistedContract = {
      schemaVersion: 1 as const,
      source: "file" as const,
      commands: {
        edit: "pnpm lint",
        focusedTests: "pnpm test",
        fullGate: "pnpm verify",
        realSurface: "pnpm build",
        generatedSync: "pnpm arch:check --check",
      },
    };
    const persistedSection =
      "## Project verification contract\n\nSource: file (.mountain/verification.json)\n- edit: `pnpm persisted`";
    fake.store.set(ORCHESTRATOR_STATE_KEYS.verificationContract, persistedContract);
    fake.store.set(ORCHESTRATOR_STATE_KEYS.verificationSection, persistedSection);
    fake.state.isReplayingCompletedStep = true;
    fake.state.projectCwd = join(tmpdir(), "trailstep-verification-step-missing-directory");

    const result = await readResolvedVerificationContract();

    expect(result).toEqual({
      ok: true,
      contract: persistedContract,
      verification: persistedSection,
    });
  });

  it("fails closed with verification_contract_state_invalid for a corrupt persisted contract on replay", async () => {
    fake.store.set(ORCHESTRATOR_STATE_KEYS.verificationContract, {
      schemaVersion: 1,
      source: "file",
      commands: { edit: "pnpm lint" },
    });
    fake.store.set(
      ORCHESTRATOR_STATE_KEYS.verificationSection,
      "## Project verification contract\n\nSource: file (.mountain/verification.json)",
    );
    fake.state.isReplayingCompletedStep = true;

    const missingCommands = await readResolvedVerificationContract();
    expect(missingCommands.ok).toBe(false);
    if (!missingCommands.ok) {
      expect(missingCommands.failure.code).toBe("verification_contract_state_invalid");
      expect(missingCommands.failure.details).toMatchObject({
        stepId: "load-charter",
        reason: "missing_required_key",
        field: "commands",
      });
    }

    fake.store.set(ORCHESTRATOR_STATE_KEYS.verificationContract, {
      schemaVersion: 1,
      source: "file",
      commands: {
        edit: "pnpm lint",
        focusedTests: "pnpm test",
        fullGate: "pnpm verify",
        realSurface: "pnpm build",
        generatedSync: "pnpm arch:check --check",
      },
      unknown: true,
    });
    const unknownField = await readResolvedVerificationContract();
    expect(unknownField.ok).toBe(false);
    if (!unknownField.ok) {
      expect(unknownField.failure.code).toBe("verification_contract_state_invalid");
      expect(unknownField.failure.details).toMatchObject({
        stepId: "load-charter",
        reason: "unknown_field",
        field: "unknown",
      });
    }
  });

  it("fails typed with verification_contract_state_missing and missingKeys when persisted state is absent on replay", async () => {
    fake.state.isReplayingCompletedStep = true;

    const missingBoth = await readResolvedVerificationContract();
    expect(missingBoth.ok).toBe(false);
    if (!missingBoth.ok) {
      expect(missingBoth.failure.code).toBe("verification_contract_state_missing");
      expect(missingBoth.failure.details).toMatchObject({
        stepId: "load-charter",
        missingKeys: [
          ORCHESTRATOR_STATE_KEYS.verificationContract,
          ORCHESTRATOR_STATE_KEYS.verificationSection,
        ],
      });
    }

    fake.store.set(ORCHESTRATOR_STATE_KEYS.verificationContract, {
      schemaVersion: 1,
      source: "none",
      commands: {},
    });
    const missingSection = await readResolvedVerificationContract();
    expect(missingSection.ok).toBe(false);
    if (!missingSection.ok) {
      expect(missingSection.failure.code).toBe("verification_contract_state_missing");
      expect(missingSection.failure.details).toMatchObject({
        stepId: "load-charter",
        missingKeys: [ORCHESTRATOR_STATE_KEYS.verificationSection],
      });
    }
  });
});
