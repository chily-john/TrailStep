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

import { resolveValidationSurfaceContract, resolveValidationVerification } from "./contracts.js";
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

describe("validation contract replay", () => {
  it("reads persisted verification and surface resolutions without re-reading .mountain", async () => {
    const mutationTarget = await missingProject();
    await mkdir(mutationTarget, { recursive: true });
    fake.state.projectCwd = mutationTarget;
    fake.state.isReplayingCompletedStep = false;

    await mkdir(join(mutationTarget, ".mountain"), { recursive: true });
    await writeFile(
      join(mutationTarget, ".mountain", "verification.json"),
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
      join(mutationTarget, ".mountain", "validation.json"),
      JSON.stringify({
        schemaVersion: 1,
        surfaces: { cli: { kind: "cli", cwd: "." } },
      }),
      "utf8",
    );

    const liveVerification = await resolveValidationVerification(
      mutationTarget,
      "load-verification",
    );
    expect(liveVerification.ok).toBe(true);
    const liveSurface = await resolveValidationSurfaceContract(
      mutationTarget,
      "load-surface-contract",
    );
    expect(liveSurface).toMatchObject({ ok: true, present: true });
    expect(fake.store.get(VALIDATION_STATE_KEYS.verification)).toEqual(liveVerification);
    expect(fake.store.get(VALIDATION_STATE_KEYS.surface)).toEqual(liveSurface);

    await rm(join(mutationTarget, ".mountain"), { recursive: true, force: true });
    fake.state.isReplayingCompletedStep = true;
    const replayedVerification = await resolveValidationVerification(
      mutationTarget,
      "load-verification",
    );
    const replayedSurface = await resolveValidationSurfaceContract(
      mutationTarget,
      "load-surface-contract",
    );
    expect(replayedVerification).toEqual(liveVerification);
    expect(replayedSurface).toEqual(liveSurface);
  });

  it("fails closed when replay state is missing instead of falling back to disk", async () => {
    fake.state.isReplayingCompletedStep = true;
    fake.state.projectCwd = await missingProject();

    const verification = await resolveValidationVerification(
      fake.state.projectCwd,
      "load-verification",
    );
    expect(verification.ok).toBe(false);
    if (!verification.ok) {
      expect(verification.failure.code).toBe("verification_contract_state_missing");
    }
    const surface = await resolveValidationSurfaceContract(
      fake.state.projectCwd,
      "load-surface-contract",
    );
    expect(surface.ok).toBe(false);
    if (!surface.ok) {
      expect(surface.failure.code).toBe("surface_contract_state_missing");
      expect(surface.failure.details).toMatchObject({
        stepId: "load-surface-contract",
        missingKeys: [VALIDATION_STATE_KEYS.surface],
      });
    }
  });

  it("fails closed with surface_contract_state_invalid for corrupt persisted surface state on replay", async () => {
    fake.state.isReplayingCompletedStep = true;
    const corruptValues: readonly { readonly value: unknown; readonly reason: string }[] = [
      { value: "not an object", reason: "not_an_object" },
      {
        value: { ok: true, present: true, contract: { schemaVersion: 1, surfaces: {} } },
        reason: "empty_object",
      },
      {
        value: {
          ok: true,
          present: true,
          contract: { schemaVersion: 1, surfaces: { cli: { kind: "cli" } }, unknown: true },
        },
        reason: "unknown_field",
      },
      {
        value: {
          ok: true,
          present: true,
          contract: { schemaVersion: 1, surfaces: { cli: { kind: "cli" } } },
          extra: 1,
        },
        reason: "unknown_field",
      },
      { value: { ok: true, present: false, contract: {} }, reason: "unexpected_contract" },
      { value: { ok: false, failure: { code: "x" } }, reason: "wrong_type" },
    ];
    for (const { value, reason } of corruptValues) {
      fake.store.set(VALIDATION_STATE_KEYS.surface, value);
      const result = await resolveValidationSurfaceContract(
        fake.state.projectCwd ?? "/tmp/missing",
        "load-surface-contract",
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.failure.code).toBe("surface_contract_state_invalid");
        expect(result.failure.details).toMatchObject({
          stepId: "load-surface-contract",
          reason,
        });
      }
    }
  });

  it("preserves a valid persisted malformed-contract failure resolution on replay", async () => {
    fake.state.isReplayingCompletedStep = true;
    const persistedFailure = {
      ok: false as const,
      failure: {
        code: "surface_contract_invalid" as const,
        message: "bad contract",
        details: { reason: "malformed_json" },
        path: ".mountain/validation.json",
        stepId: "load-surface-contract",
      },
    };
    fake.store.set(VALIDATION_STATE_KEYS.surface, persistedFailure);
    const result = await resolveValidationSurfaceContract(
      fake.state.projectCwd ?? "/tmp/missing",
      "load-surface-contract",
    );
    expect(result).toEqual(persistedFailure);
  });
});
