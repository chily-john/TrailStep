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
    cwd: undefined as string | undefined,
    tmpDir: undefined as string | undefined,
    get: async <T>(key: string): Promise<T | undefined> => store.get(key) as T | undefined,
    set: async (key: string, value: unknown): Promise<void> => {
      store.set(key, value);
    },
  };
  return { store, state };
});

vi.mock("@trailstep/authoring", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/authoring")>();
  return { ...actual, state: fake.state };
});

import {
  readPersistedValidationProjectContracts,
  resolveValidationProjectContracts,
} from "./contracts.js";
import { VALIDATION_STATE_KEYS } from "./schema.js";

const created: string[] = [];

beforeEach(() => {
  fake.store.clear();
  fake.state.isReplayingCompletedStep = false;
  fake.state.projectCwd = undefined;
  fake.state.executionCwd = undefined;
  fake.state.cwd = undefined;
  fake.state.tmpDir = undefined;
});

afterEach(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function missingProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-validation-replay-"));
  created.push(root);
  return join(root, "missing-project");
}

async function writeValidContracts(root: string): Promise<void> {
  await mkdir(join(root, ".mountain"), { recursive: true });
  await writeFile(
    join(root, ".mountain", "verification.json"),
    JSON.stringify({
      schemaVersion: 1,
      commands: {
        edit: 'node -e "process.exit(0)"',
        focusedTests: 'node -e "process.exit(0)"',
        fullGate: 'node -e "process.exit(0)"',
        realSurface: 'node -e "process.exit(0)"',
        generatedSync: 'node -e "process.exit(0)"',
      },
    }),
    "utf8",
  );
  await writeFile(
    join(root, ".mountain", "validation.json"),
    JSON.stringify({ schemaVersion: 1, surfaces: { cli: { kind: "cli", cwd: "." } } }),
    "utf8",
  );
}

describe("validation project contracts replay", () => {
  it("resolves one snapshot and reads only persisted validation.contracts on replay", async () => {
    const mutationTarget = await missingProject();
    await writeValidContracts(mutationTarget);
    fake.state.projectCwd = mutationTarget;
    fake.state.isReplayingCompletedStep = false;

    const live = await resolveValidationProjectContracts(mutationTarget, "load-project-contracts");
    expect(live.ok).toBe(true);
    if (!live.ok) return;
    expect(live.state.snapshot.architecture).toEqual({ mode: "skipped" });
    expect(live.state.snapshot.verification).toMatchObject({ ok: true });
    expect(live.state.snapshot.surface).toMatchObject({ ok: true, present: true });
    expect(fake.store.get(VALIDATION_STATE_KEYS.contracts)).toEqual(live.state);

    await rm(join(mutationTarget, ".mountain"), { recursive: true, force: true });
    fake.state.isReplayingCompletedStep = true;
    const replayed = await resolveValidationProjectContracts(
      mutationTarget,
      "load-project-contracts",
    );
    expect(replayed).toEqual(live);
  });

  it("fails closed with project_contracts_state_missing and validation.contracts on replay", async () => {
    fake.state.isReplayingCompletedStep = true;
    fake.state.projectCwd = await missingProject();

    const result = await resolveValidationProjectContracts(
      fake.state.projectCwd,
      "load-project-contracts",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("project_contracts_state_missing");
      expect(result.failure.details).toMatchObject({
        stepId: "load-project-contracts",
        missingKeys: [VALIDATION_STATE_KEYS.contracts],
      });
      expect(result.failure.message).toContain("validation.contracts");
    }
  });

  it("fails closed with project_contracts_state_invalid for corrupt persisted contracts", async () => {
    fake.state.isReplayingCompletedStep = true;
    await writeValidContracts(await missingProject());
    const valid = await readPersistedValidationProjectContracts("seed");
    expect(valid.ok).toBe(false);

    const liveRoot = await missingProject();
    await writeValidContracts(liveRoot);
    fake.state.isReplayingCompletedStep = false;
    const resolved = await resolveValidationProjectContracts(liveRoot, "load-project-contracts");
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const corruptValues: readonly unknown[] = [
      "not an object",
      (() => {
        const value = structuredClone(resolved.state) as Record<string, unknown>;
        const snapshot = value.snapshot as Record<string, unknown>;
        snapshot.surface = {
          ok: true,
          present: true,
          contract: { schemaVersion: 1, surfaces: {} },
        };
        return value;
      })(),
      (() => {
        const value = structuredClone(resolved.state) as Record<string, unknown>;
        const snapshot = value.snapshot as Record<string, unknown>;
        snapshot.verification = {
          ok: true,
          contract: { schemaVersion: 1, source: "file", commands: { edit: "x" } },
        };
        return value;
      })(),
      (() => {
        const value = structuredClone(resolved.state) as Record<string, unknown>;
        return { ...value, extra: true };
      })(),
    ];
    fake.state.isReplayingCompletedStep = true;
    for (const value of corruptValues) {
      fake.store.set(VALIDATION_STATE_KEYS.contracts, value);
      const result = await resolveValidationProjectContracts(liveRoot, "load-project-contracts");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.failure.code).toBe("project_contracts_state_invalid");
        expect(result.failure.message).toContain("validation.contracts");
      }
    }
  });

  it("preserves a persisted malformed-contract snapshot resolution on replay", async () => {
    const root = await missingProject();
    await mkdir(join(root, ".mountain"), { recursive: true });
    await writeFile(join(root, ".mountain", "verification.json"), "{ not json", "utf8");
    fake.state.isReplayingCompletedStep = false;
    const live = await resolveValidationProjectContracts(root, "load-project-contracts");
    expect(live.ok).toBe(true);
    if (!live.ok) return;
    expect(live.state.snapshot.verification).toMatchObject({
      ok: false,
      failure: { code: "verification_contract_invalid" },
    });

    await rm(join(root, ".mountain"), { recursive: true, force: true });
    fake.state.isReplayingCompletedStep = true;
    const replayed = await readPersistedValidationProjectContracts("load-project-contracts");
    expect(replayed).toEqual(live);
  });
});
