import { rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../test/fixtures/isolated.test-support.js";
import { writeTerminalRun } from "../../../../test/fixtures/lifecycle.test-support.js";
import type { TrailStepStorageLifecycleCleanerConfig } from "../../../contracts/agents/agents.types.js";
import type {
  ResolvedStorageCleanerEntry,
  StorageLifecycleCleanerInvocation,
  StorageLifecycleCleanerInvoker,
  StorageLifecycleCleanerRunResult,
} from "./cleanup/cleanup.js";
import {
  applyStorageLifecycle,
  readStorageLifecycleStatus,
  storageLifecycleLockPath,
  storageLifecycleStatePath,
} from "./lifecycle.js";
import { resolveStorageLifecyclePolicy, type StorageLifecyclePolicy } from "./policy.js";

const TEST_ROOT = tmpDir("trailstep-storage-cleaner-envelope-tests-");
const NOW = new Date("2026-02-01T00:00:00.000Z");

function configuredPolicy(
  cleaners: readonly TrailStepStorageLifecycleCleanerConfig[],
  extra: {
    readonly enabled?: boolean;
    readonly archiveAfter?: string | false;
    readonly deleteAfter?: string | false;
  } = {},
): StorageLifecyclePolicy {
  return resolveStorageLifecyclePolicy({
    enabled: extra.enabled ?? true,
    archiveAfter: extra.archiveAfter ?? false,
    deleteAfter: extra.deleteAfter ?? false,
    cleaners,
  });
}

function okResult(
  ref: string,
  mode: "plan" | "apply",
  overrides: Partial<StorageLifecycleCleanerRunResult> = {},
): StorageLifecycleCleanerRunResult {
  return {
    ref,
    outcome: "ok",
    mode,
    actions: [],
    skipped: [],
    failures: [],
    warnings: [],
    ...overrides,
  };
}

async function setupRuns(taskId: string): Promise<{
  readonly cwd: string;
  readonly runsRoot: string;
  readonly trailstepRoot: string;
}> {
  const cwd = join(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true });
  const trailstepRoot = join(cwd, ".trailstep");
  const runsRoot = join(trailstepRoot, "runs");
  await writeTerminalRun(runsRoot, "old-run", "workflow-a", "2026-01-01T00:00:00.000Z");
  return { cwd, runsRoot, trailstepRoot };
}

describe("storage cleaner envelope", () => {
  it("resolves configured cleaners in declaration order with default options and timeout", () => {
    const policy = configuredPolicy([
      { ref: "pkg-a#first" },
      { ref: "pkg-b#second", options: { keep: true }, timeoutMs: 1234 },
    ]);
    expect(policy.cleaners).toEqual([
      { ref: "pkg-a#first", options: {}, timeoutMs: 60_000 },
      { ref: "pkg-b#second", options: { keep: true }, timeoutMs: 1234 },
    ]);
    expect(resolveStorageLifecyclePolicy({ cleaners: [] })).not.toHaveProperty("cleaners");
    expect(resolveStorageLifecyclePolicy(undefined)).not.toHaveProperty("cleaners");
  });

  it("builds one inventory and one plan request shared by all configured cleaners", async ({
    task,
  }) => {
    const { cwd, runsRoot, trailstepRoot } = await setupRuns(task.id);
    const invocations: StorageLifecycleCleanerInvocation[] = [];
    const invoker: StorageLifecycleCleanerInvoker = (invocation) => {
      invocations.push(invocation);
      const mode = invocation.request.mode;
      return [
        okResult("pkg-b#second", mode, { warnings: ["second warning"] }),
        okResult("pkg-a#first", mode, {
          actions: [{ kind: "cleanup", target: "thing", reason: "because" }],
        }),
      ];
    };
    const policy = configuredPolicy(
      [{ ref: "pkg-a#first" }, { ref: "pkg-b#second", options: { flag: 1 } }],
      { archiveAfter: "7d" },
    );

    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      dryRun: true,
      cleanerInvoker: invoker,
    });

    expect(invocations).toHaveLength(1);
    const invocation = invocations[0];
    expect(invocation?.cleaners).toEqual([
      { ref: "pkg-a#first", options: {}, timeoutMs: 60_000 },
      { ref: "pkg-b#second", options: { flag: 1 }, timeoutMs: 60_000 },
    ]);
    expect(invocation?.request).toMatchObject({
      schemaVersion: 1,
      mode: "plan",
      projectRoot: cwd,
      trailstepRoot,
      runsRoot,
      now: NOW.toISOString(),
    });
    expect(invocation?.request.runs.complete).toBe(true);
    expect(invocation?.request.runs.entries).toEqual([
      expect.objectContaining({
        runId: "old-run",
        archived: false,
        statePath: join(runsRoot, "old-run", "state.json"),
        eligibility: expect.objectContaining({
          eligible: true,
          source: "hot-run",
          code: "eligible",
        }),
      }),
    ]);
    expect(result.planned.map((action) => `${action.action}:${action.runId}`)).toEqual([
      "archive:old-run",
    ]);
    expect(result.applied).toEqual([]);
    expect(result.cleaners?.map((cleaner) => cleaner.ref)).toEqual(["pkg-a#first", "pkg-b#second"]);
    expect(result.warnings).toContain("second warning");
  });

  it("uses plan mode for status/dry-run and apply mode for real apply without touching state", async ({
    task,
  }) => {
    const { cwd, runsRoot, trailstepRoot } = await setupRuns(task.id);
    const modes: Array<"plan" | "apply"> = [];
    const invoker: StorageLifecycleCleanerInvoker = (invocation) => {
      modes.push(invocation.request.mode);
      return invocation.cleaners.map((entry) => okResult(entry.ref, invocation.request.mode));
    };
    const policy = configuredPolicy([{ ref: "pkg#one" }]);

    const status = await readStorageLifecycleStatus({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      cleanerInvoker: invoker,
    });
    expect(status.cleaners?.map((cleaner) => [cleaner.ref, cleaner.mode])).toEqual([
      ["pkg#one", "plan"],
    ]);

    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      dryRun: true,
      cleanerInvoker: invoker,
    });

    const applied = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      cleanerInvoker: invoker,
    });
    expect(applied.cleaners?.map((cleaner) => [cleaner.ref, cleaner.mode])).toEqual([
      ["pkg#one", "apply"],
    ]);
    expect(modes).toEqual(["plan", "plan", "apply"]);
    await expect(stat(storageLifecycleLockPath(trailstepRoot))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(storageLifecycleStatePath(trailstepRoot))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reorders out-of-order results and isolates timed-out and malformed cleaners", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await setupRuns(task.id);
    const invoker: StorageLifecycleCleanerInvoker = (invocation) => {
      const mode = invocation.request.mode;
      return [
        okResult("pkg#c", mode, { warnings: ["c warning"] }),
        {
          ...okResult("pkg#b", mode),
          actions: "not-an-array",
        } as unknown as StorageLifecycleCleanerRunResult,
        {
          ...okResult("pkg#a", mode),
          outcome: "timed-out",
          failures: [],
        },
      ];
    };
    const policy = configuredPolicy([{ ref: "pkg#a" }, { ref: "pkg#b" }, { ref: "pkg#c" }]);

    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      dryRun: true,
      cleanerInvoker: invoker,
    });

    expect(result.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome])).toEqual([
      ["pkg#a", "timed-out"],
      ["pkg#b", "invalid-report"],
      ["pkg#c", "ok"],
    ]);
    expect(result.cleaners?.[0]?.failures).toEqual([
      { target: "pkg#a", message: "Storage cleaner timed out." },
    ]);
    expect(result.cleaners?.[1]?.failures[0]?.message).toContain("actions must be an array");
    expect(result.cleaners?.[2]?.warnings).toEqual(["c warning"]);
    expect(result.warnings).toEqual(["c warning"]);
  });

  it("synthesizes missing, duplicate and non-array invoker results in config order", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await setupRuns(task.id);
    const policy = configuredPolicy([{ ref: "pkg#a" }, { ref: "pkg#b" }]);
    const base = { cwd, runsRoot, policy, now: NOW, dryRun: true } as const;

    const missing = await applyStorageLifecycle({
      ...base,
      cleanerInvoker: (invocation) => [okResult("pkg#a", invocation.request.mode)],
    });
    expect(missing.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome])).toEqual([
      ["pkg#a", "ok"],
      ["pkg#b", "runtime-error"],
    ]);
    expect(missing.cleaners?.[1]?.failures[0]?.message).toContain("returned no result");

    const duplicate = await applyStorageLifecycle({
      ...base,
      cleanerInvoker: (invocation) => [
        okResult("pkg#a", invocation.request.mode),
        okResult("pkg#a", invocation.request.mode),
        okResult("pkg#b", invocation.request.mode),
      ],
    });
    expect(duplicate.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome])).toEqual([
      ["pkg#a", "invalid-report"],
      ["pkg#b", "ok"],
    ]);
    expect(duplicate.cleaners?.[0]?.failures[0]?.message).toContain("duplicate results");

    const malformedList = await applyStorageLifecycle({
      ...base,
      cleanerInvoker: (() => ({ not: "an-array" })) as unknown as StorageLifecycleCleanerInvoker,
    });
    expect(malformedList.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome])).toEqual([
      ["pkg#a", "runtime-error"],
      ["pkg#b", "runtime-error"],
    ]);
    expect(malformedList.cleaners?.[0]?.failures[0]?.message).toContain("malformed result list");
  });

  it("isolates invoker throws without aborting built-in actions or later cleaners", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await setupRuns(task.id);
    const policy = configuredPolicy([{ ref: "pkg#a" }, { ref: "pkg#b" }], {
      archiveAfter: false,
      deleteAfter: "1d",
    });

    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      cleanerInvoker: () => {
        throw new Error("boom");
      },
    });

    expect(result.applied.map((action) => `${action.action}:${action.runId}`)).toEqual([
      "delete-hot:old-run",
    ]);
    expect(result.failures).toEqual([]);
    expect(result.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome])).toEqual([
      ["pkg#a", "runtime-error"],
      ["pkg#b", "runtime-error"],
    ]);
    expect(result.cleaners?.[0]?.failures[0]?.message).toContain("boom");
  });

  it("isolates a missing invoker and aggregates multiple cleaner failures", async ({ task }) => {
    const { cwd, runsRoot } = await setupRuns(task.id);
    const policyNoInvoker = configuredPolicy([{ ref: "pkg#a" }]);
    const missingInvoker = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: policyNoInvoker,
      now: NOW,
      dryRun: true,
    });
    expect(missingInvoker.cleaners?.[0]).toMatchObject({
      ref: "pkg#a",
      outcome: "runtime-error",
    });
    expect(missingInvoker.cleaners?.[0]?.failures[0]?.message).toContain("not configured");

    const policy = configuredPolicy([{ ref: "pkg#a" }, { ref: "pkg#b" }]);
    const aggregated = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      dryRun: true,
      cleanerInvoker: (invocation) =>
        invocation.cleaners.map((entry) => ({
          ...okResult(entry.ref, invocation.request.mode),
          outcome: "resolution-error",
          failures: [{ target: entry.ref, message: `cannot resolve ${entry.ref}` }],
        })),
    });
    expect(aggregated.cleaners?.map((cleaner) => cleaner.outcome)).toEqual([
      "resolution-error",
      "resolution-error",
    ]);
    expect(
      aggregated.cleaners?.flatMap((cleaner) => cleaner.failures.map((failure) => failure.target)),
    ).toEqual(["pkg#a", "pkg#b"]);
  });

  it("preserves legacy result shapes when no cleaners are configured", async ({ task }) => {
    const { cwd, runsRoot } = await setupRuns(task.id);
    const policy = configuredPolicy([]);
    const dryRun = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      dryRun: true,
    });
    expect(dryRun).toEqual({ planned: [], applied: [], failures: [], warnings: [] });
    expect(dryRun).not.toHaveProperty("cleaners");
    const status = await readStorageLifecycleStatus({ cwd, runsRoot, policy, now: NOW });
    expect(status).not.toHaveProperty("cleaners");
  });

  it("reports configured cleaners as skipped-disabled without inventory or invoker", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await setupRuns(task.id);
    let invocations = 0;
    const invoker: StorageLifecycleCleanerInvoker = () => {
      invocations += 1;
      return [];
    };
    const policy = configuredPolicy([{ ref: "pkg#a" }], { enabled: false });

    const status = await readStorageLifecycleStatus({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      cleanerInvoker: invoker,
    });
    expect(status.enabled).toBe(false);
    expect(status.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome, cleaner.mode])).toEqual(
      [["pkg#a", "skipped-disabled", "plan"]],
    );

    const applied = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
      cleanerInvoker: invoker,
    });
    expect(applied.planned).toEqual([]);
    expect(applied.applied).toEqual([]);
    expect(
      applied.cleaners?.map((cleaner) => [cleaner.ref, cleaner.outcome, cleaner.mode]),
    ).toEqual([["pkg#a", "skipped-disabled", "apply"]]);
    expect(invocations).toBe(0);
  });

  it("keeps explicit resolved entries when policy is constructed directly", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true });
    const runsRoot = join(cwd, ".trailstep", "runs");
    const entries: ResolvedStorageCleanerEntry[] = [
      { ref: "pkg#direct", options: { value: 1 }, timeoutMs: 5 },
    ];
    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: false, deleteAfterDays: false, cleaners: entries },
      now: NOW,
      dryRun: true,
      cleanerInvoker: (invocation) => [okResult("pkg#direct", invocation.request.mode)],
    });
    expect(result.cleaners?.[0]?.ref).toBe("pkg#direct");
  });
});
