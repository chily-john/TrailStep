import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runWorkflow } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { defineWorkflow, done, readRunEvidenceDigest, step, type Workflow } from "./index.js";

const FIXED_NOW = new Date("2026-01-02T03:04:05.000Z");
const FIXED_NOW_ISO = FIXED_NOW.toISOString();

const completedWorkflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
  id: "digest-completed-workflow",
  start() {
    return done({ ok: true });
  },
});

const otherWorkflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
  id: "digest-other-workflow",
  start() {
    return done({ ok: true });
  },
});

const waitingWorkflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
  id: "digest-waiting-workflow",
  start() {
    return step({ id: "ask" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }))({});
  },
});

const failedWorkflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
  id: "digest-failed-workflow",
  start() {
    return step({ id: "explode" }).do(() => {
      throw new Error("fixture failure");
    })({});
  },
});

async function makeProject(): Promise<string> {
  return mkdtemp(join(tmpdir(), "trailstep-authoring-evidence-"));
}

async function runFixture(
  workflow: Workflow<Record<string, never>, Record<string, unknown>>,
  runName: string,
  projectDirectory: string,
  runsRoot?: string,
) {
  return runWorkflow({
    workflow,
    input: {},
    runName,
    cwd: projectDirectory,
    ...(runsRoot === undefined ? {} : { runsRoot }),
  });
}

async function createCompletedRun(
  projectDirectory: string,
  runName: string,
  workflow: Workflow<Record<string, never>, Record<string, unknown>> = completedWorkflow,
  runsRoot?: string,
): Promise<string> {
  const result = await runFixture(workflow, runName, projectDirectory, runsRoot);
  if (result.status !== "success") {
    throw new Error(`fixture completed run failed: ${result.status}`);
  }
  return result.runId;
}

async function snapshotTree(root: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        snapshot[`${relative}/`] = "dir";
        await walk(join(current, entry.name), relative);
      } else if (entry.isFile()) {
        snapshot[relative] = await readFile(join(current, entry.name), "utf8");
      } else {
        snapshot[relative] = "other";
      }
    }
  }
  await walk(root, "");
  return snapshot;
}

describe("readRunEvidenceDigest", () => {
  it("lists recent runs and enriches entries from inspection without raw trails", async () => {
    const projectDirectory = await makeProject();
    const completed = await runFixture(completedWorkflow, "digest-completed", projectDirectory);
    const waiting = await runFixture(waitingWorkflow, "digest-waiting", projectDirectory);
    const failed = await runFixture(failedWorkflow, "digest-failed", projectDirectory);
    expect(completed.status).toBe("success");
    expect(waiting.status).toBe("waiting");
    expect(failed.status).toBe("failure");

    const digest = await readRunEvidenceDigest({
      projectDirectory,
      now: FIXED_NOW,
    });

    expect(digest.entries).toHaveLength(3);
    expect(digest.coverage).toBe("complete");
    expect(digest.truncated).toBe(false);
    expect(digest.scannedRuns).toBe(3);
    expect(digest.archivedRuns).toBe(0);
    expect(digest.bytesRead).toBeGreaterThan(0);
    expect(digest.diagnostics).toEqual([]);

    const completedEntry = digest.entries.find((entry) => entry.runId === completed.runId);
    const waitingEntry = digest.entries.find((entry) => entry.runId === waiting.runId);
    const failedEntry = digest.entries.find((entry) => entry.runId === failed.runId);
    expect(completedEntry).toBeDefined();
    expect(waitingEntry).toBeDefined();
    expect(failedEntry).toBeDefined();
    if (completedEntry === undefined || waitingEntry === undefined || failedEntry === undefined) {
      throw new Error("expected every fixture run in the digest");
    }

    expect(completedEntry).toMatchObject({
      workflowId: "digest-completed-workflow",
      state: "completed",
      storage: "hot",
      coverage: "complete",
      observedAt: FIXED_NOW_ISO,
      pendingWaitCount: 0,
    });
    expect(completedEntry.failure).toBeUndefined();
    expect(typeof completedEntry.lastTimestamp).toBe("string");
    expect(Number.isFinite(Date.parse(completedEntry.lastTimestamp ?? ""))).toBe(true);

    expect(waitingEntry).toMatchObject({
      workflowId: "digest-waiting-workflow",
      state: "waiting",
      pendingWaitCount: 1,
      observedAt: FIXED_NOW_ISO,
    });
    expect(waitingEntry.failure).toBeUndefined();

    expect(failedEntry).toMatchObject({
      workflowId: "digest-failed-workflow",
      state: "failed",
      pendingWaitCount: 0,
      observedAt: FIXED_NOW_ISO,
    });
    expect(failedEntry.failure?.eventType).toBe("workflow.failed");
    expect(failedEntry.failure?.summary.length).toBeLessThanOrEqual(500);

    for (const entry of digest.entries) {
      expect("events" in entry).toBe(false);
      expect("transcript" in entry).toBe(false);
      expect("raw" in entry).toBe(false);
    }
    expect(JSON.parse(JSON.stringify(digest))).toEqual(digest);
  });

  it("passes explicit filters and an explicit runs root through to the core lane", async () => {
    const projectDirectory = await makeProject();
    const runsRoot = join(projectDirectory, "custom-runs");
    const completed = await createCompletedRun(
      projectDirectory,
      "scoped-completed",
      completedWorkflow,
      runsRoot,
    );
    const other = await createCompletedRun(
      projectDirectory,
      "scoped-other",
      otherWorkflow,
      runsRoot,
    );

    const byWorkflow = await readRunEvidenceDigest({
      projectDirectory,
      runsRoot,
      workflowId: "digest-other-workflow",
      now: FIXED_NOW,
    });
    expect(byWorkflow.entries.map((entry) => entry.runId)).toEqual([other]);

    const byState = await readRunEvidenceDigest({
      projectDirectory,
      runsRoot,
      state: ["completed"],
      now: FIXED_NOW,
    });
    expect(new Set(byState.entries.map((entry) => entry.runId))).toEqual(
      new Set([completed, other]),
    );

    const future = await readRunEvidenceDigest({
      projectDirectory,
      runsRoot,
      since: "2999-01-01T00:00:00.000Z",
      now: FIXED_NOW,
    });
    expect(future.entries).toEqual([]);
    const past = await readRunEvidenceDigest({
      projectDirectory,
      runsRoot,
      until: "2999-01-01T00:00:00.000Z",
      now: FIXED_NOW,
    });
    expect(past.entries).toHaveLength(2);
  });

  it("inspects explicit run ids directly and skips missing runs with bounded diagnostics", async () => {
    const projectDirectory = await makeProject();
    const completed = await runFixture(completedWorkflow, "explicit-completed", projectDirectory);
    const waiting = await runFixture(waitingWorkflow, "explicit-waiting", projectDirectory);
    if (completed.status !== "success" || waiting.status !== "waiting") {
      throw new Error("expected fixture runs to complete or wait");
    }

    const digest = await readRunEvidenceDigest({
      projectDirectory,
      runIds: [completed.runId, waiting.runId, "missing-run"],
      now: FIXED_NOW,
    });

    expect(digest.entries).toHaveLength(2);
    expect(digest.entries.map((entry) => entry.runId)).toEqual([completed.runId, waiting.runId]);
    expect(digest.entries[1]?.pendingWaitCount).toBe(1);
    expect(digest.coverage).toBe("partial");
    expect(digest.truncated).toBe(false);
    expect(digest.scannedRuns).toBe(3);
    expect(digest.diagnostics.map((diagnostic) => diagnostic.code)).toContain("missing-source");
    expect(digest.diagnostics.length).toBeLessThanOrEqual(16);

    const allFound = await readRunEvidenceDigest({
      projectDirectory,
      runIds: [completed.runId],
      now: FIXED_NOW,
    });
    expect(allFound.coverage).toBe("complete");
    expect(allFound.diagnostics).toEqual([]);

    const overLimit = await readRunEvidenceDigest({
      projectDirectory,
      runIds: Array.from({ length: 21 }, (_, index) =>
        index === 0 ? completed.runId : `missing-run-${index}`,
      ),
      now: FIXED_NOW,
    });
    expect(overLimit.truncated).toBe(true);
    expect(overLimit.entries.map((entry) => entry.runId)).toEqual([completed.runId]);
    expect(overLimit.coverage).toBe("partial");
    expect(overLimit.scannedRuns).toBe(20);
    expect(overLimit.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
    expect(overLimit.diagnostics.length).toBeLessThanOrEqual(16);
  });

  it("returns an empty result for missing and empty runs roots without crashing", async () => {
    const projectDirectory = await makeProject();

    const missing = await readRunEvidenceDigest({ projectDirectory, now: FIXED_NOW });
    expect(missing).toEqual({
      entries: [],
      coverage: "complete",
      truncated: false,
      scannedRuns: 0,
      archivedRuns: 0,
      bytesRead: 0,
      diagnostics: [],
    });

    await mkdir(join(projectDirectory, ".trailstep", "runs"), { recursive: true });
    const empty = await readRunEvidenceDigest({ projectDirectory, now: FIXED_NOW });
    expect(empty.entries).toEqual([]);
    expect(empty.coverage).toBe("complete");
    expect(empty.truncated).toBe(false);

    const explicitMissingRoot = await readRunEvidenceDigest({
      projectDirectory,
      runsRoot: join(projectDirectory, "no-such-runs-root"),
      now: FIXED_NOW,
    });
    expect(explicitMissingRoot.entries).toEqual([]);
    expect(explicitMissingRoot.coverage).toBe("complete");
  });

  it("truncates with partial coverage when the entry limit or run budget is exceeded", async () => {
    const projectDirectory = await makeProject();
    await createCompletedRun(projectDirectory, "truncate-a");
    await createCompletedRun(projectDirectory, "truncate-b");
    await createCompletedRun(projectDirectory, "truncate-c");

    const byLimit = await readRunEvidenceDigest({
      projectDirectory,
      limit: 2,
      now: FIXED_NOW,
    });
    expect(byLimit.entries).toHaveLength(2);
    expect(byLimit.truncated).toBe(true);
    expect(byLimit.coverage).toBe("partial");
    expect(byLimit.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");

    const byScanBudget = await readRunEvidenceDigest({
      projectDirectory,
      limits: { maxRuns: 1 },
      now: FIXED_NOW,
    });
    expect(byScanBudget.entries).toHaveLength(1);
    expect(byScanBudget.truncated).toBe(true);
    expect(byScanBudget.coverage).toBe("partial");
    expect(byScanBudget.scannedRuns).toBe(1);
    expect(byScanBudget.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "budget-exceeded",
    );
  });

  it("clamps bounded options under conservative caps", async () => {
    const projectDirectory = await makeProject();
    await createCompletedRun(projectDirectory, "clamp-a");
    await createCompletedRun(projectDirectory, "clamp-b");

    const zeroLimit = await readRunEvidenceDigest({
      projectDirectory,
      limit: 0,
      now: FIXED_NOW,
    });
    expect(zeroLimit.entries).toHaveLength(1);
    expect(zeroLimit.truncated).toBe(true);

    const fractionalLimit = await readRunEvidenceDigest({
      projectDirectory,
      limit: 2.9,
      now: FIXED_NOW,
    });
    expect(fractionalLimit.entries).toHaveLength(2);
    expect(fractionalLimit.truncated).toBe(false);

    const nonFiniteLimit = await readRunEvidenceDigest({
      projectDirectory,
      limit: Number.NaN,
      now: FIXED_NOW,
    });
    expect(nonFiniteLimit.entries).toHaveLength(2);
    expect(nonFiniteLimit.truncated).toBe(false);

    const zeroMaxRuns = await readRunEvidenceDigest({
      projectDirectory,
      limits: { maxRuns: 0, deadlineMs: 100_000_000, maxEventsPerRun: 100_000_000 },
      now: FIXED_NOW,
    });
    expect(zeroMaxRuns.scannedRuns).toBe(1);
    expect(zeroMaxRuns.entries).toHaveLength(1);
    expect(zeroMaxRuns.truncated).toBe(true);

    const oversizedRuns = await makeProject();
    await Promise.all(
      Array.from({ length: 51 }, (_, index) =>
        createCompletedRun(oversizedRuns, `cap-run-${index}`),
      ),
    );
    const cappedLimit = await readRunEvidenceDigest({
      projectDirectory: oversizedRuns,
      limit: 1_000,
      now: FIXED_NOW,
    });
    expect(cappedLimit.entries).toHaveLength(50);
    expect(cappedLimit.truncated).toBe(true);
    expect(cappedLimit.coverage).toBe("partial");
  });

  it("never mutates project or run files while reading", async () => {
    const projectDirectory = await makeProject();
    await runFixture(completedWorkflow, "snapshot-completed", projectDirectory);
    await runFixture(waitingWorkflow, "snapshot-waiting", projectDirectory);
    const before = await snapshotTree(projectDirectory);

    await readRunEvidenceDigest({ projectDirectory, now: FIXED_NOW });
    await readRunEvidenceDigest({ projectDirectory, now: FIXED_NOW, limit: 1 });

    const after = await snapshotTree(projectDirectory);
    expect(after).toEqual(before);
  });

  it("rejects invalid options", async () => {
    const projectDirectory = await makeProject();

    await expect(readRunEvidenceDigest({ projectDirectory: "   " })).rejects.toThrow(
      /projectDirectory/,
    );
    await expect(
      readRunEvidenceDigest({ projectDirectory, now: new Date("not-a-date") }),
    ).rejects.toThrow(/now/);
    await expect(
      readRunEvidenceDigest({
        projectDirectory,
        runIds: "not-an-array" as unknown as readonly string[],
      }),
    ).rejects.toThrow(/runIds/);
  });
});
