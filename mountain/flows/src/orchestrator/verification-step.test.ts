import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

import { ORCHESTRATOR_EVIDENCE_STATE_KEY } from "./evidence.js";
import { ORCHESTRATOR_FAILURE_CODES, ORCHESTRATOR_STATE_KEYS } from "./schema.js";
import {
  executeOrchestratorVerification,
  readResolvedSurfaceContract,
  readResolvedVerificationContract,
} from "./verification-step.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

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

describe("readResolvedSurfaceContract", () => {
  const surfaceContract = {
    schemaVersion: 1,
    surfaces: {
      cli: {
        kind: "cli",
        cwd: ".",
        drive: [{ id: "play", command: ["node", "drive.cjs"] }],
      },
    },
  };

  it("resolves and persists a present surface contract and renders its section", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-surface-step-"));
    createdDirectories.push(projectDirectory);
    await mkdir(join(projectDirectory, ".mountain"), { recursive: true });
    await writeFile(
      join(projectDirectory, ".mountain", "validation.json"),
      JSON.stringify(surfaceContract),
      "utf8",
    );
    fake.state.projectCwd = projectDirectory;

    const result = await readResolvedSurfaceContract();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.present).toBe(true);
    expect(result.contract?.surfaces.cli?.kind).toBe("cli");
    expect(result.section).toContain("## Project surface contract");
    expect(result.section).toContain("Source: .mountain/validation.json");
    expect(result.section).toContain("### Surface `cli` (cli)");
    expect(fake.store.get(ORCHESTRATOR_STATE_KEYS.validationContract)).toEqual({
      ok: true,
      present: true,
      contract: surfaceContract,
    });
    expect(fake.store.get(ORCHESTRATOR_STATE_KEYS.validationSection)).toBe(result.section);
  });

  it("resolves a missing surface contract as absent and persists the no-surfaces notice", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-surface-missing-"));
    createdDirectories.push(projectDirectory);
    fake.state.projectCwd = projectDirectory;

    const result = await readResolvedSurfaceContract();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.present).toBe(false);
    expect(result.contract).toBeUndefined();
    expect(result.section).toContain("## Project surface contract");
    expect(result.section).toContain("Source: none");
    expect(fake.store.get(ORCHESTRATOR_STATE_KEYS.validationContract)).toEqual({
      ok: true,
      present: false,
    });
  });

  it("fails closed with the typed loader failure for a malformed surface contract", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-surface-malformed-"));
    createdDirectories.push(projectDirectory);
    await mkdir(join(projectDirectory, ".mountain"), { recursive: true });
    await writeFile(join(projectDirectory, ".mountain", "validation.json"), "{ not json", "utf8");
    fake.state.projectCwd = projectDirectory;

    const result = await readResolvedSurfaceContract();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("surface_contract_invalid");
      expect(result.failure.details).toMatchObject({
        path: ".mountain/validation.json",
        stepId: "load-charter",
        reason: "malformed_json",
      });
    }
    expect(fake.store.has(ORCHESTRATOR_STATE_KEYS.validationContract)).toBe(false);
  });

  it("replays the persisted surface contract and section without re-reading the project", async () => {
    const persistedResolution = {
      ok: true as const,
      present: true as const,
      contract: surfaceContract,
    };
    const persistedSection =
      "## Project surface contract\n\nSource: .mountain/validation.json\n\n### Surface `persisted` (cli)";
    fake.store.set(ORCHESTRATOR_STATE_KEYS.validationContract, persistedResolution);
    fake.store.set(ORCHESTRATOR_STATE_KEYS.validationSection, persistedSection);
    fake.state.isReplayingCompletedStep = true;
    fake.state.projectCwd = join(tmpdir(), "trailstep-surface-step-missing-directory");

    const result = await readResolvedSurfaceContract();

    expect(result).toEqual({
      ok: true,
      present: true,
      contract: surfaceContract,
      section: persistedSection,
    });
  });

  it("fails closed with state_invalid for corrupt persisted surface resolution on replay", async () => {
    fake.store.set(ORCHESTRATOR_STATE_KEYS.validationContract, {
      ok: true,
      present: true,
      contract: { schemaVersion: 1, surfaces: {} },
    });
    fake.store.set(
      ORCHESTRATOR_STATE_KEYS.validationSection,
      "## Project surface contract\n\nSource: .mountain/validation.json",
    );
    fake.state.isReplayingCompletedStep = true;

    const result = await readResolvedSurfaceContract();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("surface_contract_state_invalid");
      expect(result.failure.details).toMatchObject({
        stepId: "load-charter",
        reason: "empty_object",
        field: "contract.surfaces",
      });
    }
  });

  it("fails typed with state_missing and missingKeys when persisted surface state is absent on replay", async () => {
    fake.state.isReplayingCompletedStep = true;

    const result = await readResolvedSurfaceContract();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("surface_contract_state_missing");
      expect(result.failure.details).toMatchObject({
        stepId: "load-charter",
        missingKeys: [
          ORCHESTRATOR_STATE_KEYS.validationContract,
          ORCHESTRATOR_STATE_KEYS.validationSection,
        ],
      });
    }
  });
});

describe("executeOrchestratorVerification", () => {
  async function tempCwd(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), "trailstep-verify-exec-"));
    createdDirectories.push(directory);
    return directory;
  }

  function contract(commands: Record<string, string>) {
    return { schemaVersion: 1 as const, source: "file" as const, commands };
  }

  it("executes selected commands deterministically in order and records runner checks", async () => {
    const cwd = await tempCwd();
    const result = await executeOrchestratorVerification({
      actionSequence: 2,
      keys: ["fullGate", "edit"],
      cwd,
      contract: contract({
        edit: "node -e \"require('fs').appendFileSync('order.txt','edit;')\"",
        fullGate: "node -e \"require('fs').appendFileSync('order.txt','full;')\"",
      }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(await readFile(join(cwd, "order.txt"), "utf8")).toBe("full;edit;");
    expect(result.allPassed).toBe(true);
    expect(result.checks).toHaveLength(2);
    for (const check of result.checks) {
      expect(check.provenance).toBe("runner");
      expect(check.passed).toBe(true);
    }
    expect(result.entry).toMatchObject({
      kind: "verify",
      actionSequence: 2,
      keys: ["fullGate", "edit"],
      cwd,
      allPassed: true,
    });
    const persisted = fake.store.get(ORCHESTRATOR_EVIDENCE_STATE_KEY) as {
      entries: unknown[];
    };
    expect(persisted.entries).toHaveLength(1);
    expect(persisted.entries[0]).toEqual(result.entry);
  });

  it("classifies failed, vacuous and skipped commands as not passed", async () => {
    const cwd = await tempCwd();
    const failed = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["fail"],
      cwd,
      contract: contract({ fail: 'node -e "process.exit(2)"' }),
    });
    expect(failed.ok).toBe(true);
    if (failed.ok) {
      expect(failed.allPassed).toBe(false);
      expect(failed.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
    }

    fake.store.clear();
    const vacuous = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["vicarious"],
      cwd,
      contract: contract({ vicarious: "node -e \"console.log('No test files found')\"" }),
    });
    expect(vacuous.ok).toBe(true);
    if (vacuous.ok) {
      expect(vacuous.allPassed).toBe(false);
      expect(vacuous.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
    }

    fake.store.clear();
    const skipped = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["bad"],
      cwd,
      contract: contract({ bad: "rm -rf dist" }),
    });
    expect(skipped.ok).toBe(true);
    if (skipped.ok) {
      expect(skipped.allPassed).toBe(false);
      expect(skipped.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
      expect(skipped.checks[0]?.outputExcerpt).toContain("not allowlisted");
    }
  });

  it("keeps both head and tail of the persisted runner output excerpt", async () => {
    const cwd = await tempCwd();
    const result = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["noisy"],
      cwd,
      contract: contract({
        noisy:
          "node -e \"console.log('EXCERPT_HEAD' + 'x'.repeat(4000) + 'EXCERPT_TAIL Tests 12 passed (12)')\"",
      }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.checks[0]?.passed).toBe(true);
    const excerpt = result.checks[0]?.outputExcerpt ?? "";
    expect(excerpt.length).toBeLessThanOrEqual(1000);
    expect(excerpt).toContain("EXCERPT_HEAD");
    expect(excerpt).toContain("EXCERPT_TAIL Tests 12 passed (12)");
  });

  it("requires at least one check for allPassed", async () => {
    const cwd = await tempCwd();
    const result = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: [],
      cwd,
      contract: contract({ edit: "pnpm lint" }),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.checks).toEqual([]);
      expect(result.allPassed).toBe(false);
      expect(result.entry.allPassed).toBe(false);
    }
  });

  it("replays persisted verify evidence without re-running commands or reading .mountain", async () => {
    const cwd = await tempCwd();
    const persistedEntry = {
      kind: "verify" as const,
      actionSequence: 4,
      keys: ["fullGate"],
      checks: [{ command: "node -e ...", passed: true, provenance: "runner" as const }],
      allPassed: true,
    };
    fake.store.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, {
      schemaVersion: 1,
      entries: [persistedEntry],
    });
    fake.state.isReplayingCompletedStep = true;
    fake.state.projectCwd = join(tmpdir(), "trailstep-verify-missing-project");

    const result = await executeOrchestratorVerification({
      actionSequence: 4,
      keys: ["fullGate"],
      cwd,
      contract: contract({
        fullGate: "node -e \"require('fs').writeFileSync('should-not-run.txt','x')\"",
      }),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.entry).toEqual(persistedEntry);
      expect(result.allPassed).toBe(true);
    }
    expect(await exists(join(cwd, "should-not-run.txt"))).toBe(false);
  });

  it("fails typed with orchestrator_verify_replay_missing when replay evidence is absent", async () => {
    fake.state.isReplayingCompletedStep = true;
    const result = await executeOrchestratorVerification({
      actionSequence: 5,
      keys: ["edit"],
      cwd: "/tmp",
      contract: contract({ edit: "pnpm lint" }),
    });
    expect(result).toMatchObject({
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.verifyReplayMissing,
        details: { actionSequence: 5, stepId: "verify" },
      },
    });
  });
});
