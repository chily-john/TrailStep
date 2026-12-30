import { chmod, mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  event,
  makeRunsRoot,
  project,
  writeArchive,
  writeRun,
} from "../../../../test/fixtures/evidence-fixtures.js";
import type { Event } from "../../../contracts/events/events.types.js";
import { parseRunEvidence } from "../../../contracts/evidence/evidence.js";
import { inspectRunEvidence } from "../inspect/inspect.js";
import { listRunEvidence } from "./list.js";

describe("bounded evidence query", () => {
  it("maps an orphaned running track to stale + stale-owner under schemaVersion 1", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(
      runsRoot,
      "orphan-run",
      [event("workflow.started"), event("step.started", { stepId: "work" })],
      {
        track: {
          runId: "orphan-run",
          status: "running",
          ownerPid: 2_147_483_647,
          workflowId: "workflow-1",
        },
      },
    );

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    const evidence = listed.entries[0];
    expect(evidence?.execution.state).toBe("stale");
    expect(evidence?.schemaVersion).toBe(1);
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
    expect(parseRunEvidence(evidence).status).toBe("valid");
  });

  it("keeps coverage complete for a stale owner when every source was read", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(
      runsRoot,
      "stale-complete-run",
      [event("workflow.started"), event("step.started", { stepId: "work" })],
      {
        track: {
          runId: "stale-complete-run",
          status: "running",
          ownerPid: 2_147_483_647,
          workflowId: "workflow-1",
        },
      },
    );

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    const evidence = listed.entries[0];
    expect(evidence?.execution.state).toBe("stale");
    expect(evidence?.execution.coverage).toBe("complete");
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
    expect(listed.coverage).toBe("complete");
  });

  it("keeps coverage complete for a pending cancellation when every source was read", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(
      runsRoot,
      "cancel-pending-complete-run",
      [
        event("workflow.started"),
        event("step.started", { stepId: "work" }),
        event("workflow.cancelRequested", { id: "cancel-request" }),
      ],
      {
        track: {
          runId: "cancel-pending-complete-run",
          status: "running",
          ownerPid: process.pid,
        },
        artifacts: {
          "run.lock": JSON.stringify({
            schemaVersion: 1,
            runId: "cancel-pending-complete-run",
            pid: process.pid,
            startedAt: "2026-01-01T00:00:00.000Z",
            lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
            nonce: "cancel-pending-live-lock",
          }),
        },
      },
    );

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    const evidence = listed.entries[0];
    expect(evidence?.execution.state).toBe("active");
    expect(evidence?.execution.coverage).toBe("complete");
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "cancellation-pending",
    );
    expect(listed.coverage).toBe("complete");
  });

  it("ignores a malformed track snapshot and keeps coverage complete", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "malformed-track-run", [event("workflow.started")], {
      artifacts: { "track.json": "{not-json" },
    });

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    const evidence = listed.entries[0];
    expect(evidence?.execution.coverage).toBe("complete");
    expect(evidence?.execution.state).toBe("stale");
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
  });

  it("ignores an oversized track snapshot and keeps coverage complete", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "oversized-track-run", [event("workflow.started")], {
      track: {
        runId: "oversized-track-run",
        status: "running",
        ownerPid: process.pid,
        padding: "x".repeat(4096),
      },
    });

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxTrackBytes: 128, deadlineMs: 10_000 },
    });
    const evidence = listed.entries[0];
    expect(evidence?.execution.coverage).toBe("complete");
    expect(evidence?.execution.state).toBe("stale");
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
  });

  it("ignores an unreadable track artifact and keeps coverage complete", async () => {
    const runsRoot = await makeRunsRoot();
    const runDir = await writeRun(runsRoot, "unreadable-track-run", [event("workflow.started")]);
    // A directory where track.json used to be expected is inert now that the
    // track snapshot is never read.
    await mkdir(join(runDir, "track.json"));

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    const evidence = listed.entries[0];
    expect(evidence?.execution.coverage).toBe("complete");
    expect(evidence?.execution.state).toBe("stale");
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
  });

  it("keeps coverage partial for a partial event scan even when a terminal event is visible", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [
      event("workflow.started"),
      event("workflow.completed"),
      ...Array.from({ length: 500 }, (_, index) =>
        event("step.progress", {
          payload: { message: `progress ${index}`, body: "x".repeat(1024) },
        }),
      ),
    ];
    await writeRun(runsRoot, "partial-terminal-run", events);

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });
    const evidence = listed.entries[0];
    expect(evidence?.execution.state).toBe("completed");
    expect(evidence?.execution.coverage).toBe("partial");
    expect(evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "budget-exceeded",
    );
  });

  it("downgrades list coverage when any included entry is non-complete", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "complete-list-run", [
      event("workflow.started"),
      event("workflow.completed"),
    ]);
    const partialEvents: Event[] = [event("workflow.started")];
    for (let index = 0; index < 500; index += 1) {
      partialEvents.push(
        event("step.progress", {
          payload: { message: `progress ${index}`, body: "x".repeat(1024) },
        }),
      );
    }
    await writeRun(runsRoot, "partial-list-run", partialEvents);

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });

    const completeEntry = listed.entries.find((entry) => entry.run.runId === "complete-list-run");
    const partialEntry = listed.entries.find((entry) => entry.run.runId === "partial-list-run");
    expect(completeEntry?.execution.coverage).toBe("complete");
    expect(partialEntry?.execution.coverage).toBe("partial");
    expect(listed.coverage).toBe("partial");
  });

  it("downgrades list coverage when the result limit hides matching runs", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "limit-run-a", [
      event("workflow.started"),
      event("workflow.completed"),
    ]);
    await writeRun(runsRoot, "limit-run-b", [
      event("workflow.started"),
      event("workflow.completed"),
    ]);

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limit: 1,
      limits: { deadlineMs: 10_000 },
    });
    expect(listed.entries).toHaveLength(1);
    expect(listed.truncated).toBe(true);
    expect(listed.coverage).toBe("partial");
    expect(listed.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
  });

  it("maps a non-terminal trail with no live lock to stale, never active", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "legacy-run", [
      event("workflow.started"),
      event("step.started", { stepId: "work" }),
    ]);

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries[0]?.execution.state).toBe("stale");
    expect(listed.entries[0]?.execution.state).not.toBe("active");
    expect(listed.entries[0]?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
  });

  it("does not list staging infrastructure as run evidence", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, ".staging/phantom-run", [event("workflow.started")], {
      track: { runId: "phantom-run", status: "running", ownerPid: process.pid },
    });
    await writeRun(runsRoot, "real-run", [event("workflow.started")], {
      track: { runId: "real-run", status: "running", ownerPid: process.pid },
    });

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries.map((entry) => entry.run.runId)).toEqual(["real-run"]);
    expect(listed.entries).toHaveLength(1);
  });

  it("lists a run named like the retired legacy staging pattern as evidence", async () => {
    const runsRoot = await makeRunsRoot();
    const runId = ".legit-run.tmp-abc123";
    await writeRun(runsRoot, runId, [event("workflow.started")], {
      track: { runId, status: "running", ownerPid: process.pid },
    });

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries.map((entry) => entry.run.runId)).toEqual([runId]);
  });

  it("lists 10k events without retaining the whole trail", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [event("workflow.started")];
    for (let index = 0; index < 9_998; index += 1) {
      events.push(event("step.progress", { payload: { message: `progress ${index}` } }));
    }
    events.push(event("workflow.completed"));
    await writeRun(runsRoot, "large-run", events);

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 20_000 } });
    expect(listed.entries[0]?.execution.state).toBe("completed");
    expect(listed.entries[0]?.execution.coverage).toBe("complete");
    expect(listed.bytesRead).toBeGreaterThan(0);
  });

  it("uses the last scanned event for timestamps even when it is not retained", async () => {
    const runsRoot = await makeRunsRoot();
    const track = { status: "running", ownerPid: 2_147_483_647 };
    await writeRun(
      runsRoot,
      "aaa-review-repro",
      [
        event("workflow.started", { timestamp: "2026-01-01T00:00:00.000Z" }),
        event("wait.started", {
          stepId: "approval",
          timestamp: "2026-01-01T00:01:00.000Z",
          payload: { waitId: "approve", branchId: "root" },
        }),
        event("step.progress", {
          stepId: "approval",
          timestamp: "2026-01-01T00:05:00.000Z",
          payload: { message: "later progress" },
        }),
      ],
      { track: { runId: "aaa-review-repro", ...track } },
    );
    await writeRun(
      runsRoot,
      "zzz-earlier-progress",
      [
        event("workflow.started", { timestamp: "2026-01-01T00:00:00.000Z" }),
        event("wait.started", {
          stepId: "approval",
          timestamp: "2026-01-01T00:01:00.000Z",
          payload: { waitId: "approve", branchId: "root" },
        }),
        event("step.progress", {
          stepId: "approval",
          timestamp: "2026-01-01T00:02:00.000Z",
          payload: { message: "earlier progress" },
        }),
      ],
      { track: { runId: "zzz-earlier-progress", ...track } },
    );

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "aaa-review-repro",
    });
    expect(inspected.lastTimestamp).toBe("2026-01-01T00:05:00.000Z");

    const since = await listRunEvidence({
      runsRoot,
      project,
      since: "2026-01-01T00:03:00.000Z",
      limits: { deadlineMs: 10_000 },
    });
    expect(since.entries.map((entry) => entry.run.runId)).toEqual(["aaa-review-repro"]);

    const until = await listRunEvidence({
      runsRoot,
      project,
      until: "2026-01-01T00:03:00.000Z",
      limits: { deadlineMs: 10_000 },
    });
    expect(until.entries.map((entry) => entry.run.runId)).toEqual(["zzz-earlier-progress"]);

    const all = await listRunEvidence({
      runsRoot,
      project,
      limits: { deadlineMs: 10_000 },
    });
    expect(all.entries.map((entry) => entry.run.runId)).toEqual([
      "aaa-review-repro",
      "zzz-earlier-progress",
    ]);
  });

  it("reports partial coverage + budget-exceeded for a byte-capped trail", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [event("workflow.started")];
    for (let index = 0; index < 500; index += 1) {
      events.push(
        event("step.progress", {
          payload: { message: `progress ${index}`, body: "x".repeat(1024) },
        }),
      );
    }
    await writeRun(runsRoot, "capped-run", events);

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });
    expect(listed.entries[0]?.execution.coverage).toBe("partial");
    expect(listed.entries[0]?.execution.state).toBe("unknown");
    expect(listed.entries[0]?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "budget-exceeded",
    );
    expect(listed.bytesRead).toBeLessThanOrEqual(4096);
    expect(listed.coverage).toBe("partial");
  });

  it("classifies a byte-capped trail with a live lock as active with partial coverage", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [event("workflow.started")];
    for (let index = 0; index < 500; index += 1) {
      events.push(
        event("step.progress", {
          payload: { message: `progress ${index}`, body: "x".repeat(1024) },
        }),
      );
    }
    await writeRun(runsRoot, "capped-live-lock-run", events, {
      artifacts: {
        "run.lock": JSON.stringify({
          schemaVersion: 1,
          runId: "capped-live-lock-run",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
          lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
          nonce: "capped-live-lock-nonce",
        }),
      },
    });

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });
    const entry = listed.entries[0];
    expect(entry?.execution.coverage).toBe("partial");
    expect(entry?.execution.state).toBe("active");
    expect(entry?.execution.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "budget-exceeded",
    );
    expect(entry?.run.workflowId).toBe("workflow-1");
    expect(listed.coverage).toBe("partial");
  });

  it("omits evidence root workflowId when the root start lies past the partial scan budget", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [
      event("workflow.started", {
        payload: { input: {}, padding: "x".repeat(5000) },
      }),
    ];
    for (let index = 0; index < 100; index += 1) {
      events.push(event("step.progress", { payload: { message: `progress ${index}` } }));
    }
    await writeRun(runsRoot, "capped-no-root-run", events, {
      artifacts: {
        "run.lock": JSON.stringify({
          schemaVersion: 1,
          runId: "capped-no-root-run",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
          lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
          nonce: "capped-no-root-nonce",
        }),
      },
    });

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });
    expect(listed.entries[0]?.execution.coverage).toBe("partial");
    expect(listed.entries[0]?.execution.state).toBe("active");
    expect(listed.entries[0]?.run.workflowId).toBeUndefined();
  });

  it("bounds archive manifest discovery by maxRuns and reports partial coverage", async () => {
    const runsRoot = await makeRunsRoot();
    for (let index = 0; index < 50; index += 1) {
      await writeArchive(
        runsRoot,
        `archived-${index}`,
        {
          schemaVersion: 2,
          payloadFormat: "tar.gz",
          runId: `archived-${index}`,
          status: "completed",
          lastTimestamp: "2026-01-01T00:00:00.000Z",
          padding: "x".repeat(4096),
        },
        Buffer.from("payload"),
      );
    }

    const listed = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxRuns: 1, deadlineMs: 10_000 },
    });
    expect(listed.scannedRuns).toBe(1);
    expect(listed.archivedRuns).toBe(1);
    expect(listed.entries).toHaveLength(1);
    expect(listed.truncated).toBe(true);
    expect(listed.coverage).toBe("partial");
    expect(listed.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
    expect(listed.bytesRead).toBeLessThan(8 * 1024);
  });

  it("reports a malformed archive manifest as a malformed record", async () => {
    const runsRoot = await makeRunsRoot();
    const { manifestPath } = await writeArchive(
      runsRoot,
      "broken-manifest",
      { schemaVersion: 2, payloadFormat: "tar.gz", runId: "broken-manifest" },
      Buffer.from("payload"),
    );
    await writeFile(manifestPath, "{not json\n", "utf8");

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries[0]?.run.runId).toBe("broken-manifest");
    expect(listed.entries[0]?.execution.storage).toBe("archived");
    expect(listed.entries[0]?.execution.diagnostics).toContainEqual({
      code: "malformed-record",
      message: "The archive manifest is not valid JSON.",
    });
  });

  it("flags an unsupported archive manifest version in evidence", async () => {
    const runsRoot = await makeRunsRoot();
    await writeArchive(
      runsRoot,
      "v3-archived",
      {
        schemaVersion: 3,
        payloadFormat: "tar.gz",
        runId: "v3-archived",
        status: "completed",
        lastTimestamp: "2026-01-01T00:00:00.000Z",
      },
      Buffer.from("payload"),
    );

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    const entry = listed.entries.find((candidate) => candidate.run.runId === "v3-archived");
    expect(entry?.execution.state).toBe("unknown");
    expect(entry?.execution.diagnostics).toContainEqual({
      code: "malformed-record",
      message: "The archive manifest has an unsupported schemaVersion.",
    });
  });

  it("keeps the changed-source diagnostic for a manifest runId/file mismatch", async () => {
    const runsRoot = await makeRunsRoot();
    await writeArchive(
      runsRoot,
      "expected-run",
      { schemaVersion: 2, payloadFormat: "tar.gz", runId: "other-run", status: "completed" },
      Buffer.from("payload"),
    );

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries[0]?.run.runId).toBe("other-run");
    expect(listed.entries[0]?.execution.state).toBe("completed");
    expect(listed.entries[0]?.execution.diagnostics).toContainEqual({
      code: "changed-source",
      message: "The archive manifest run id does not match its file name.",
    });
  });

  it("checks the archive discovery deadline and abort before reading manifests", async () => {
    const runsRoot = await makeRunsRoot();
    for (let index = 0; index < 5; index += 1) {
      await writeArchive(
        runsRoot,
        `deadline-${index}`,
        {
          schemaVersion: 2,
          payloadFormat: "tar.gz",
          runId: `deadline-${index}`,
          status: "completed",
          padding: "x".repeat(4096),
        },
        Buffer.from("payload"),
      );
    }

    const deadline = await listRunEvidence({
      runsRoot,
      project,
      limits: { maxRuns: 10, deadlineMs: 0 },
    });
    expect(deadline.bytesRead).toBe(0);
    expect(deadline.scannedRuns).toBe(0);
    expect(deadline.entries).toHaveLength(0);
    expect(deadline.truncated).toBe(true);
    expect(deadline.coverage).toBe("partial");
    expect(deadline.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");

    const aborted = await listRunEvidence({
      runsRoot,
      project,
      signal: AbortSignal.abort(),
      limits: { maxRuns: 10, deadlineMs: 10_000 },
    });
    expect(aborted.bytesRead).toBe(0);
    expect(aborted.scannedRuns).toBe(0);
    expect(aborted.entries).toHaveLength(0);
    expect(aborted.truncated).toBe(true);
    expect(aborted.coverage).toBe("partial");
    expect(aborted.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
  });

  it("returns a typed budget diagnostic when the query signal is already aborted", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "aborted-run", [event("workflow.started")]);

    const listed = await listRunEvidence({
      runsRoot,
      project,
      signal: AbortSignal.abort(),
      limits: { deadlineMs: 10_000 },
    });
    expect(listed.coverage).toBe("partial");
    expect(listed.truncated).toBe(true);
    expect(listed.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
  });

  const POSIX = process.platform !== "win32";
  const CAN_CHMOD = POSIX && process.getuid?.() !== 0;
  const HOT_RUN_MESSAGE = "The hot run evidence could not be confined to the run directory.";

  function expectListedUnreadable(
    listed: Awaited<ReturnType<typeof listRunEvidence>>,
    runId: string,
    forbidden: readonly string[],
  ): void {
    const entry = listed.entries.find((candidate) => candidate.run.runId === runId);
    expect(entry).toBeDefined();
    expect(entry?.execution).toEqual({
      state: "unknown",
      storage: "unreadable",
      coverage: "unknown",
      diagnostics: [{ code: "unsupported-source", message: HOT_RUN_MESSAGE }],
    });
    expect(listed.bytesRead).toBe(0);
    const serialized = JSON.stringify(listed);
    for (const value of forbidden) {
      expect(serialized).not.toContain(value);
    }
    expect(serialized).not.toMatch(/ELOOP|EACCES|ENOENT|ENOTDIR|permission denied|realpath/u);
  }

  it.skipIf(!POSIX)("skips symlinked run-directory entries", async () => {
    const runsRoot = await makeRunsRoot();
    const outsideDir = await makeRunsRoot();
    const canary = "CANARY-SYMLINKED-RUN-ENTRY";
    await writeFile(join(outsideDir, "events.jsonl"), canary, "utf8");
    const realRunDir = await writeRun(runsRoot, "real-run", [
      event("workflow.started"),
      event("workflow.completed"),
    ]);
    expect(realRunDir).toBe(join(runsRoot, "real-run"));
    await symlink("real-run", join(runsRoot, "alias-run"), "dir");
    await symlink(outsideDir, join(runsRoot, "escape-run"), "dir");

    const listed = await listRunEvidence({
      runsRoot,
      project,
      includeArchived: false,
      limits: { deadlineMs: 10_000 },
    });
    expect(listed.entries.map((entry) => entry.run.runId)).toEqual(["real-run"]);
    expect(listed.scannedRuns).toBe(1);
    expect(JSON.stringify(listed)).not.toContain(canary);
    expect(JSON.stringify(listed)).not.toContain("alias-run");
    expect(JSON.stringify(listed)).not.toContain("escape-run");
  });

  it.skipIf(!POSIX)(
    "reports a real run with escaping evidence as unreadable without leaking bytes",
    async () => {
      const runsRoot = await makeRunsRoot();
      const outsideDir = await makeRunsRoot();
      const canary = "CANARY-LIST-ESCAPING-EVENTS";
      const outsideEvents = join(outsideDir, "events.jsonl");
      await writeFile(
        outsideEvents,
        `${JSON.stringify(event("workflow.started", { payload: { message: canary } }))}\n`,
        "utf8",
      );
      const runDir = await writeRun(runsRoot, "escape-events-run", [event("workflow.started")]);
      await unlink(join(runDir, "events.jsonl"));
      await symlink(outsideEvents, join(runDir, "events.jsonl"));

      const listed = await listRunEvidence({
        runsRoot,
        project,
        includeArchived: false,
        limits: { deadlineMs: 10_000 },
      });
      expect(listed.entries).toHaveLength(1);
      expectListedUnreadable(listed, "escape-events-run", [canary, outsideDir, outsideEvents]);
    },
  );

  it.skipIf(!POSIX)("reports ELOOP hot sources as unreadable evidence", async () => {
    const runsRoot = await makeRunsRoot();
    const eventsRunDir = await writeRun(runsRoot, "loop-events-run", [event("workflow.started")]);
    await unlink(join(eventsRunDir, "events.jsonl"));
    await symlink("events.jsonl", join(eventsRunDir, "events.jsonl"));
    const lockRunDir = await writeRun(runsRoot, "loop-lock-run", [event("workflow.started")]);
    await symlink("run.lock", join(lockRunDir, "run.lock"));

    const listed = await listRunEvidence({
      runsRoot,
      project,
      includeArchived: false,
      limits: { deadlineMs: 10_000 },
    });
    expect(listed.entries).toHaveLength(2);
    expectListedUnreadable(listed, "loop-events-run", [join(eventsRunDir, "events.jsonl")]);
    expectListedUnreadable(listed, "loop-lock-run", [join(lockRunDir, "run.lock")]);
  });

  it.skipIf(!CAN_CHMOD)("reports EACCES hot preflight as unreadable evidence", async () => {
    const runsRoot = await makeRunsRoot();
    const canary = "CANARY-LIST-DENIED";
    const runDir = await writeRun(runsRoot, "denied-run", [event("workflow.started")], {
      artifacts: { "state.json": JSON.stringify({ output: canary }) },
    });
    await chmod(runDir, 0o000);
    try {
      const listed = await listRunEvidence({
        runsRoot,
        project,
        includeArchived: false,
        limits: { deadlineMs: 10_000 },
      });
      expect(listed.entries).toHaveLength(1);
      expectListedUnreadable(listed, "denied-run", [canary, runDir]);
    } finally {
      await chmod(runDir, 0o755);
    }
  });
});
