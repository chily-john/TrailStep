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
  readResolvedProjectContracts,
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

async function writeArchitecture(root: string): Promise<void> {
  await mkdir(join(root, ".mountain"), { recursive: true });
  await writeFile(join(root, ".mountain", "README.md"), "# Architecture\n", "utf8");
  await writeFile(
    join(root, ".mountain", "charter.md"),
    [
      "# Charter",
      "## Product purpose",
      "Purpose.",
      "## Important non-goals",
      "Non-goals.",
      "## Critical product guarantees",
      "Guarantees.",
      "## Named replaceable boundaries",
      "Boundaries.",
      "## Determinism and durability expectations",
      "Durability.",
      "## Credible near-term axes of variation",
      "Axes.",
    ].join("\n\n"),
    "utf8",
  );
}

const VERIFICATION_DOCUMENT = {
  schemaVersion: 1,
  commands: {
    edit: "pnpm lint",
    focusedTests: "pnpm test",
    fullGate: "pnpm verify",
    realSurface: "pnpm build",
    generatedSync: "pnpm arch:check --check",
  },
};

const SURFACE_DOCUMENT = {
  schemaVersion: 1,
  surfaces: {
    cli: {
      kind: "cli",
      cwd: ".",
      drive: [{ id: "play", command: ["node", "drive.cjs"] }],
    },
  },
};

async function writeVerification(
  root: string,
  value: unknown = VERIFICATION_DOCUMENT,
): Promise<void> {
  await mkdir(join(root, ".mountain"), { recursive: true });
  await writeFile(
    join(root, ".mountain", "verification.json"),
    typeof value === "string" ? value : JSON.stringify(value),
    "utf8",
  );
}

async function writeSurface(root: string, value: unknown = SURFACE_DOCUMENT): Promise<void> {
  await mkdir(join(root, ".mountain"), { recursive: true });
  await writeFile(
    join(root, ".mountain", "validation.json"),
    typeof value === "string" ? value : JSON.stringify(value),
    "utf8",
  );
}

describe("readResolvedProjectContracts", () => {
  it("resolves and persists one orchestrator project-contracts snapshot with rendered sections", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-project-contracts-step-"));
    createdDirectories.push(projectDirectory);
    await writeArchitecture(projectDirectory);
    await writeVerification(projectDirectory);
    await writeSurface(projectDirectory);
    fake.state.projectCwd = projectDirectory;

    const result = await readResolvedProjectContracts();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const persisted = fake.store.get(ORCHESTRATOR_STATE_KEYS.projectContracts) as {
      schemaVersion: number;
      consumer: string;
      snapshot: {
        architecture: { mode: string };
        verification: { ok: boolean };
        surface: { ok: boolean; present: boolean };
      };
      sections: { architecture: string; verification: string; surface: string };
    };
    expect(persisted).toEqual(result.state);
    expect(persisted).toMatchObject({ schemaVersion: 1, consumer: "orchestrator" });
    expect(persisted.snapshot.architecture.mode).toBe("required");
    expect(persisted.snapshot.verification.ok).toBe(true);
    expect(persisted.snapshot.surface).toMatchObject({ ok: true, present: true });
    expect(persisted.sections.architecture).toContain("## Project architecture");
    expect(persisted.sections.verification).toContain("Source: file (.mountain/verification.json)");
    expect(persisted.sections.verification).toContain("- fullGate: `pnpm verify`");
    expect(persisted.sections.surface).toContain("### Surface `cli` (cli)");
  });

  it("fails closed on malformed verification and surface contracts without persisting a snapshot", async () => {
    const verificationRoot = await mkdtemp(join(tmpdir(), "trailstep-project-contracts-bad-v-"));
    createdDirectories.push(verificationRoot);
    await writeArchitecture(verificationRoot);
    await writeVerification(verificationRoot, "{ not json");
    fake.state.projectCwd = verificationRoot;

    const verificationResult = await readResolvedProjectContracts();
    expect(verificationResult).toMatchObject({
      ok: false,
      failure: {
        code: "verification_contract_invalid",
        details: { stepId: "load-charter" },
      },
    });
    expect(fake.store.has(ORCHESTRATOR_STATE_KEYS.projectContracts)).toBe(false);

    const surfaceRoot = await mkdtemp(join(tmpdir(), "trailstep-project-contracts-bad-s-"));
    createdDirectories.push(surfaceRoot);
    await writeArchitecture(surfaceRoot);
    await writeVerification(surfaceRoot);
    await writeSurface(surfaceRoot, "{ not json");
    fake.state.projectCwd = surfaceRoot;

    const surfaceResult = await readResolvedProjectContracts();
    expect(surfaceResult).toMatchObject({
      ok: false,
      failure: {
        code: "surface_contract_invalid",
        details: { path: ".mountain/validation.json", stepId: "load-charter" },
      },
    });
    expect(fake.store.has(ORCHESTRATOR_STATE_KEYS.projectContracts)).toBe(false);
  });

  it("replays the persisted snapshot without re-reading the project", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-project-contracts-replay-"));
    createdDirectories.push(projectDirectory);
    await writeArchitecture(projectDirectory);
    await writeVerification(projectDirectory);
    await writeSurface(projectDirectory);
    fake.state.projectCwd = projectDirectory;
    const live = await readResolvedProjectContracts();
    expect(live.ok).toBe(true);
    if (!live.ok) return;

    await rm(join(projectDirectory, ".mountain"), { recursive: true, force: true });
    fake.state.isReplayingCompletedStep = true;
    fake.state.projectCwd = join(tmpdir(), "trailstep-project-contracts-missing-dir");

    const replayed = await readResolvedProjectContracts();
    expect(replayed).toEqual(live);
  });

  it("fails closed with project_contracts_state_invalid for corrupt persisted state on replay", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-project-contracts-corrupt-"));
    createdDirectories.push(projectDirectory);
    await writeArchitecture(projectDirectory);
    await writeVerification(projectDirectory);
    await writeSurface(projectDirectory);
    fake.state.projectCwd = projectDirectory;
    const live = await readResolvedProjectContracts();
    expect(live.ok).toBe(true);
    if (!live.ok) return;

    const corrupt = structuredClone(live.state) as {
      snapshot: Record<string, unknown>;
    };
    corrupt.snapshot.surface = {
      ok: true,
      present: true,
      contract: { schemaVersion: 1, surfaces: {} },
    };
    fake.store.set(ORCHESTRATOR_STATE_KEYS.projectContracts, corrupt);
    fake.state.isReplayingCompletedStep = true;

    const result = await readResolvedProjectContracts();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("project_contracts_state_invalid");
      expect(result.failure.details).toMatchObject({
        stepId: "load-charter",
        reason: "empty_object",
      });
    }
  });

  it("fails typed with project_contracts_state_missing when persisted state is absent on replay", async () => {
    fake.state.isReplayingCompletedStep = true;

    const result = await readResolvedProjectContracts();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("project_contracts_state_missing");
      expect(result.failure.details).toMatchObject({
        stepId: "load-charter",
        missingKeys: [ORCHESTRATOR_STATE_KEYS.projectContracts],
      });
    }
  });

  it("preserves architecture ref incompleteness failures from persisted snapshot state", async () => {
    const projectDirectory = await mkdtemp(join(tmpdir(), "trailstep-project-contracts-refs-"));
    createdDirectories.push(projectDirectory);
    await writeArchitecture(projectDirectory);
    await writeVerification(projectDirectory);
    fake.state.projectCwd = projectDirectory;
    const live = await readResolvedProjectContracts();
    expect(live.ok).toBe(true);
    if (!live.ok) return;

    const missingFromLoad = structuredClone(live.state) as unknown as {
      snapshot: { architecture: { refs: string[] } };
    };
    missingFromLoad.snapshot.architecture.refs =
      missingFromLoad.snapshot.architecture.refs.slice(1);
    fake.store.set(ORCHESTRATOR_STATE_KEYS.projectContracts, missingFromLoad);
    fake.state.isReplayingCompletedStep = true;
    const loadResult = await readResolvedProjectContracts();
    expect(loadResult.ok).toBe(false);
    if (!loadResult.ok) {
      expect(loadResult.failure.code).toBe("architecture_context_incomplete");
      expect(loadResult.failure.details).toMatchObject({
        stepId: "load-charter",
        missingFromLoad: ["charter#product-purpose"],
      });
    }

    const missingFromContext = structuredClone(live.state) as unknown as {
      snapshot: {
        architecture: { resolution: { context: { refs: { ref: string }[] } } };
      };
    };
    missingFromContext.snapshot.architecture.resolution.context.refs =
      missingFromContext.snapshot.architecture.resolution.context.refs.filter(
        (entry) => entry.ref !== "charter#product-purpose",
      );
    fake.store.set(ORCHESTRATOR_STATE_KEYS.projectContracts, missingFromContext);
    const contextResult = await readResolvedProjectContracts();
    expect(contextResult.ok).toBe(false);
    if (!contextResult.ok) {
      expect(contextResult.failure.code).toBe("architecture_context_incomplete");
      expect(contextResult.failure.details).toMatchObject({
        stepId: "load-charter",
        missingFromContext: ["charter#product-purpose"],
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
      keys: ["edit"],
      cwd,
      contract: contract({ edit: 'node -e "process.exit(2)"' }),
    });
    expect(failed.ok).toBe(true);
    if (failed.ok) {
      expect(failed.allPassed).toBe(false);
      expect(failed.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
    }

    fake.store.clear();
    const vacuous = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["focusedTests"],
      cwd,
      contract: contract({ focusedTests: "node -e \"console.log('No test files found')\"" }),
    });
    expect(vacuous.ok).toBe(true);
    if (vacuous.ok) {
      expect(vacuous.allPassed).toBe(false);
      expect(vacuous.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
    }

    fake.store.clear();
    const skipped = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["fullGate"],
      cwd,
      contract: contract({ fullGate: "rm -rf dist" }),
    });
    expect(skipped.ok).toBe(true);
    if (skipped.ok) {
      expect(skipped.allPassed).toBe(false);
      expect(skipped.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
      expect(skipped.checks[0]?.outputExcerpt).toContain("not allowlisted");
    }
  });

  it("never spawns excluded writing keys and reports them as failed runner checks", async () => {
    const cwd = await tempCwd();
    const result = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["edit", "generatedSync"],
      cwd,
      contract: contract({
        edit: "node -e \"require('fs').appendFileSync('order.txt','edit;')\"",
        generatedSync: "node -e \"require('fs').writeFileSync('generated-canary.txt','ran')\"",
      }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(await readFile(join(cwd, "order.txt"), "utf8")).toBe("edit;");
    expect(await exists(join(cwd, "generated-canary.txt"))).toBe(false);
    expect(result.checks).toHaveLength(2);
    expect(result.checks[0]).toMatchObject({ passed: true, provenance: "runner" });
    expect(result.checks[1]).toMatchObject({ passed: false, provenance: "runner" });
    expect(result.checks[1]?.outputExcerpt).toContain("excluded from deterministic verify");
    expect(result.allPassed).toBe(false);
  });

  it("keeps both head and tail of the persisted runner output excerpt", async () => {
    const cwd = await tempCwd();
    const result = await executeOrchestratorVerification({
      actionSequence: 1,
      keys: ["fullGate"],
      cwd,
      contract: contract({
        fullGate:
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
