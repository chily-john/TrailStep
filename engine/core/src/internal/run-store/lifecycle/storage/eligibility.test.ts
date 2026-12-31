import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../../test/fixtures/isolated.test-support.js";
import {
  writeActiveRun,
  writeEventlessTerminalRun,
  writeFinishingRun,
  writeLiveLock,
  writeParkedFailureRun,
  writeReopenedRun,
  writeRunLockWithPid,
  writeTerminalRun,
} from "../../../../../test/fixtures/lifecycle.test-support.js";
import {
  applyStorageLifecycle,
  archiveRun,
  assessStorageEligibility,
  deleteRun,
  planStorageLifecycle,
} from "../lifecycle.js";

const TEST_ROOT = tmpDir("trailstep-storage-lifecycle-tests-");

describe("storage eligibility", () => {
  it("routes the moved eligibility and lock vocabulary through the contract and storage front doors", async () => {
    const eligibilitySource = await readFile(join(import.meta.dirname, "eligibility.ts"), "utf8");
    const storageSource = await readFile(join(import.meta.dirname, "storage.ts"), "utf8");
    expect(eligibilitySource).toContain(
      'export type {\n  StorageEligibilityCode,\n  StorageEventReadStatus,\n  StorageLockObservation,\n  StorageTrackObservation,\n} from "../../../../contracts/trailstep/trailstep.js";',
    );
    expect(storageSource).toContain('} from "./eligibility.js";');

    type ContractEligibilityCode =
      import("../../../../contracts/trailstep/trailstep.js").StorageEligibilityCode;
    type StoredEligibilityCode = import("./storage.js").StorageEligibilityCode;
    const contractCode: ContractEligibilityCode = "eligible";
    const storedCode: StoredEligibilityCode = contractCode;
    expect(storedCode).toBe("eligible");

    type ContractLockOwner =
      import("../../../../contracts/trailstep/trailstep.js").RunLockOwnerState;
    const owner: ContractLockOwner = "dead";
    expect(owner).toBe("dead");
  });

  it("preserves eventless runs with no event trail and refuses automatic/direct archive", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    // An eventless run has no current-cycle terminal event. Track snapshots are
    // no longer read or written, so an eventless trailing track cannot make a
    // run archive-eligible; the missing trail preserves the run.
    const eventlessIds = [
      "eventless-completed",
      "eventless-failed",
      "eventless-cancelled",
    ] as const;
    await writeEventlessTerminalRun(runsRoot, eventlessIds[0], "completed", {
      runId: eventlessIds[0],
      workflowId: "workflow-a",
      status: "completed",
    });
    await writeEventlessTerminalRun(runsRoot, eventlessIds[1], "failed", {
      runId: eventlessIds[1],
      workflowId: "workflow-a",
      status: "failed",
    });
    await writeEventlessTerminalRun(runsRoot, eventlessIds[2], "cancelled", {
      runId: eventlessIds[2],
      workflowId: "workflow-a",
      status: "cancelled",
    });

    for (const runId of eventlessIds) {
      await expect(
        assessStorageEligibility({ runDir: join(runsRoot, runId) }),
      ).resolves.toMatchObject({
        eligible: false,
        code: "events-missing",
        eventRead: "missing",
        track: "missing",
      });
    }

    const archivePolicy = {
      enabled: true,
      archiveAfterDays: 7,
      deleteAfterDays: 30,
    } as const;
    await expect(
      planStorageLifecycle({
        cwd,
        runsRoot,
        policy: archivePolicy,
        now: new Date("2026-01-10T00:00:00.000Z"),
      }),
    ).resolves.toEqual([]);
    await expect(
      planStorageLifecycle({
        cwd,
        runsRoot,
        policy: { enabled: true, deleteAfterDays: 7 },
        now: new Date("2026-01-10T00:00:00.000Z"),
      }),
    ).resolves.toEqual([]);

    await expect(archiveRun({ runsRoot, runId: eventlessIds[0] })).rejects.toThrow(
      /not storage-eligible.*event trail is missing/u,
    );
    await expect(
      applyStorageLifecycle({
        cwd,
        runsRoot,
        policy: archivePolicy,
        now: new Date("2026-01-10T00:00:00.000Z"),
      }),
    ).resolves.toEqual({ planned: [], applied: [], failures: [], warnings: [] });

    for (const runId of eventlessIds) {
      await expect(stat(join(runsRoot, runId))).resolves.toBeDefined();
    }
  });

  it("keeps parked failures and superseded terminal cycles out of archive", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeParkedFailureRun(runsRoot, "parked-step-failure", "workflow-a");
    await writeReopenedRun(runsRoot, "reopened-running", "workflow-a");
    // A terminal track written before workflow.completed must not make a run
    // with a non-terminal current cycle eligible, even with no lock at all.
    await writeFinishingRun(runsRoot, "finishing-run", "workflow-a", 999_999_999);

    await expect(
      planStorageLifecycle({
        cwd,
        runsRoot,
        policy: { enabled: true, archiveAfterDays: 7 },
        now: new Date("2026-01-10T00:00:00.000Z"),
      }),
    ).resolves.toEqual([]);

    for (const runId of ["parked-step-failure", "reopened-running", "finishing-run"]) {
      await expect(
        assessStorageEligibility({ runDir: join(runsRoot, runId) }),
      ).resolves.toMatchObject({ eligible: false, code: "terminal-missing" });
      await expect(archiveRun({ runsRoot, runId })).rejects.toThrow(/not storage-eligible/u);
      await expect(stat(join(runsRoot, runId))).resolves.toBeDefined();
    }
  });

  it("refuses malformed, partial, unreadable and aborted event trails", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "malformed-events", "workflow-a", "2026-01-01T00:00:00.000Z");
    await appendFile(join(runsRoot, "malformed-events", "events.jsonl"), "{not json}\n", "utf8");
    await writeTerminalRun(runsRoot, "partial-events", "workflow-a", "2026-01-01T00:00:00.000Z");
    await appendFile(join(runsRoot, "partial-events", "events.jsonl"), '{"id":"torn', "utf8");
    await writeTerminalRun(runsRoot, "unreadable-events", "workflow-a", "2026-01-01T00:00:00.000Z");
    await rm(join(runsRoot, "unreadable-events", "events.jsonl"));
    await mkdir(join(runsRoot, "unreadable-events", "events.jsonl"));

    await expect(
      planStorageLifecycle({
        cwd,
        runsRoot,
        policy: { enabled: true, archiveAfterDays: 7, deleteAfterDays: 7 },
        now: new Date("2026-01-10T00:00:00.000Z"),
      }),
    ).resolves.toEqual([]);

    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "malformed-events") }),
    ).resolves.toMatchObject({ eligible: false, code: "events-malformed" });
    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "partial-events") }),
    ).resolves.toMatchObject({ eligible: false, code: "events-partial" });
    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "unreadable-events") }),
    ).resolves.toMatchObject({ eligible: false, code: "events-unreadable" });
    await expect(
      assessStorageEligibility({
        runDir: join(runsRoot, "malformed-events"),
        signal: AbortSignal.abort(),
      }),
    ).resolves.toMatchObject({ eligible: false, code: "events-aborted" });

    await expect(archiveRun({ runsRoot, runId: "malformed-events" })).rejects.toThrow(
      /malformed JSON/u,
    );
    await expect(archiveRun({ runsRoot, runId: "partial-events" })).rejects.toThrow(
      /unfinished line/u,
    );
    await expect(archiveRun({ runsRoot, runId: "unreadable-events" })).rejects.toThrow(
      /could not be read/u,
    );
    for (const runId of ["malformed-events", "partial-events", "unreadable-events"]) {
      await expect(stat(join(runsRoot, runId))).resolves.toBeDefined();
    }
  });

  it("widens eligibility when a terminal trail has a missing, malformed or unreadable track snapshot", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "missing-track", "workflow-a", "2026-01-01T00:00:00.000Z");
    await rm(join(runsRoot, "missing-track", "track.json"));
    await writeTerminalRun(runsRoot, "malformed-track", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeFile(join(runsRoot, "malformed-track", "track.json"), "{not json\n", "utf8");
    await writeTerminalRun(runsRoot, "unreadable-track", "workflow-a", "2026-01-01T00:00:00.000Z");
    await rm(join(runsRoot, "unreadable-track", "track.json"));
    await mkdir(join(runsRoot, "unreadable-track", "track.json"));

    for (const runId of ["missing-track", "malformed-track", "unreadable-track"]) {
      await expect(
        assessStorageEligibility({ runDir: join(runsRoot, runId) }),
      ).resolves.toMatchObject({ eligible: true, code: "eligible", track: "missing" });
    }

    const policy = { enabled: true, archiveAfterDays: 7, deleteAfterDays: 7 };
    const now = new Date("2026-01-10T00:00:00.000Z");
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now });
    expect(planned.map((action) => `${action.action}:${action.runId}`).sort()).toEqual([
      "delete-hot:malformed-track",
      "delete-hot:missing-track",
      "delete-hot:unreadable-track",
    ]);
    const applied = await applyStorageLifecycle({ cwd, runsRoot, policy, now });
    expect(applied.applied.map((action) => `${action.action}:${action.runId}`).sort()).toEqual([
      "delete-hot:malformed-track",
      "delete-hot:missing-track",
      "delete-hot:unreadable-track",
    ]);
    for (const runId of ["missing-track", "malformed-track", "unreadable-track"]) {
      await expect(stat(join(runsRoot, runId))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("requires strict lock ownership evidence for automatic and direct mutation", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    for (const runId of [
      "missing-lock",
      "dead-lock",
      "unknown-lock",
      "malformed-lock",
      "unreadable-lock",
    ]) {
      await writeTerminalRun(runsRoot, runId, "workflow-a", "2026-01-01T00:00:00.000Z");
    }
    await writeRunLockWithPid(join(runsRoot, "dead-lock"), "dead-lock", 999_999_999);
    await writeRunLockWithPid(join(runsRoot, "unknown-lock"), "unknown-lock", 0);
    await writeFile(join(runsRoot, "malformed-lock", "run.lock"), "{not json\n", "utf8");
    await mkdir(join(runsRoot, "unreadable-lock", "run.lock"));

    const actions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 7, deleteAfterDays: 30 },
      now: new Date("2026-01-10T00:00:00.000Z"),
    });
    expect(actions.map((action) => `${action.action}:${action.runId}`).sort()).toEqual([
      "archive:dead-lock",
      "archive:missing-lock",
    ]);

    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "missing-lock") }),
    ).resolves.toMatchObject({ eligible: true, code: "eligible", lock: "missing" });
    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "dead-lock") }),
    ).resolves.toMatchObject({ eligible: true, code: "eligible", lock: "dead" });
    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "unknown-lock") }),
    ).resolves.toMatchObject({ eligible: false, code: "lock-owner-unknown", lock: "unknown" });
    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "malformed-lock") }),
    ).resolves.toMatchObject({ eligible: false, code: "lock-malformed", lock: "malformed" });
    await expect(
      assessStorageEligibility({ runDir: join(runsRoot, "unreadable-lock") }),
    ).resolves.toMatchObject({ eligible: false, code: "lock-unreadable", lock: "unreadable" });

    await expect(archiveRun({ runsRoot, runId: "unknown-lock" })).rejects.toThrow(
      /unassessable owner/u,
    );
    await expect(archiveRun({ runsRoot, runId: "malformed-lock" })).rejects.toThrow(/malformed/u);
    await expect(archiveRun({ runsRoot, runId: "unreadable-lock" })).rejects.toThrow(/unreadable/u);
    await expect(deleteRun({ runsRoot, runId: "unknown-lock" })).rejects.toThrow(
      /unassessable lock owner/u,
    );
    await expect(deleteRun({ runsRoot, runId: "malformed-lock" })).rejects.toThrow(
      /malformed run.lock/u,
    );
    await expect(deleteRun({ runsRoot, runId: "unreadable-lock" })).rejects.toThrow(
      /unreadable run.lock/u,
    );
    for (const runId of ["unknown-lock", "malformed-lock", "unreadable-lock"]) {
      await expect(stat(join(runsRoot, runId))).resolves.toBeDefined();
    }

    // Explicit deletion remains available for an unwanted non-terminal run
    // only when ownership is proved safe (no lock here).
    await writeActiveRun(
      runsRoot,
      "unwanted-non-terminal",
      "workflow-a",
      "2026-01-01T00:00:00.000Z",
    );
    await deleteRun({ runsRoot, runId: "unwanted-non-terminal" });
    await expect(stat(join(runsRoot, "unwanted-non-terminal"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    await archiveRun({ runsRoot, runId: "missing-lock" });
    await archiveRun({ runsRoot, runId: "dead-lock" });
    await expect(stat(join(runsRoot, "missing-lock"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(runsRoot, "dead-lock"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reads unknown and legacy event lines as complete trail records (D5 leniency)", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    const runDir = join(runsRoot, "legacy-event-types");
    await mkdir(runDir, { recursive: true });
    const lines = [
      JSON.stringify({
        id: "evt_start",
        runId: "legacy-event-types",
        workflowId: "workflow-a",
        type: "workflow.started",
        timestamp: "2026-01-01T00:00:00.000Z",
        schemaVersion: "v0",
        payload: {},
      }),
      JSON.stringify({
        id: "evt_legacy",
        type: "legacy.runAnnotation",
        timestamp: "2026-01-01T00:00:01.000Z",
        payload: { legacyField: true },
      }),
      JSON.stringify({
        id: "evt_complete",
        runId: "legacy-event-types",
        workflowId: "workflow-a",
        type: "workflow.completed",
        timestamp: "2026-01-01T00:00:02.000Z",
        schemaVersion: "v0",
        payload: { output: {} },
      }),
    ];
    await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");

    await expect(assessStorageEligibility({ runDir })).resolves.toMatchObject({
      eligible: true,
      code: "eligible",
      eventRead: "complete",
      terminalState: "completed",
    });
  });

  it("never plans or applies archive/delete for a run whose lock is live", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "locked-terminal", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeLiveLock(join(runsRoot, "locked-terminal"), "locked-terminal");
    await writeEventlessTerminalRun(runsRoot, "locked-eventless", "completed", {
      runId: "locked-eventless",
      workflowId: "workflow-a",
      status: "completed",
    });
    await writeLiveLock(join(runsRoot, "locked-eventless"), "locked-eventless");

    const actions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1, deleteAfterDays: 1 },
      now: new Date("2026-01-10T00:00:00.000Z"),
    });
    expect(actions).toEqual([]);

    await expect(archiveRun({ runsRoot, runId: "locked-terminal" })).rejects.toThrow(
      "held by a live process and cannot be archived",
    );
    await expect(deleteRun({ runsRoot, runId: "locked-eventless" })).rejects.toThrow(
      "held by a live process and cannot be deleted",
    );
    await expect(stat(join(runsRoot, "locked-eventless"))).resolves.toBeDefined();
  });
});
