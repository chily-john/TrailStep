import { chmod, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  event,
  makeRunsRoot,
  project,
  snapshot,
  sourceRef,
  writeArchive,
  writeRun,
} from "../../../../test/fixtures/evidence-fixtures.js";
import type { RunEvidenceRunRef } from "../../../contracts/evidence/evidence.js";
import { parseRunEvidence } from "../../../contracts/evidence/evidence.js";
import { inspectRunEvidence } from "../inspect/inspect.js";
import { listRunEvidence } from "../list/list.js";
import { retrieveEvidence } from "../retrieve/retrieve.js";
import { resolveSourceLink } from "./source-link.js";

describe("bounded evidence query", () => {
  it("keeps archive source links stable, manifest-only, and read-only", async () => {
    const runsRoot = await makeRunsRoot();
    const payloadBytes = Buffer.from("synthetic-archive-payload");
    const { payloadPath, manifestPath } = await writeArchive(
      runsRoot,
      "archived-run",
      {
        schemaVersion: 2,
        payloadFormat: "tar.gz",
        runId: "archived-run",
        archivedAt: "2026-01-02T00:00:00.000Z",
        sourceRunDir: "/tmp/source",
        workflowId: "workflow-1",
        lastTimestamp: "2026-01-01T00:00:00.000Z",
        status: "failed",
      },
      payloadBytes,
    );
    const before = await snapshot(runsRoot);
    const run: RunEvidenceRunRef = {
      project,
      runId: "archived-run",
      workflowId: "workflow-1",
      identityQuality: "unknown",
    };

    const resolved = await resolveSourceLink({
      runsRoot,
      run,
      artifactPath: "state.json",
    });
    expect(resolved.storage).toBe("archived");
    expect(resolved.exists).toBe(true);
    expect(resolved.coverage).toBe("unknown");
    expect(resolved.sourceRef.artifactPath).toBe("state.json");
    expect(resolved.sourceRef.run).toEqual(run);
    expect(JSON.stringify(resolved)).not.toContain(".tar.gz");

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]?.run.runId).toBe("archived-run");
    expect(listed.entries[0]?.execution.state).toBe("failed");
    expect(listed.entries[0]?.execution.storage).toBe("archived");
    expect(listed.entries[0]?.execution.coverage).toBe("unknown");
    expect(parseRunEvidence(listed.entries[0]).status).toBe("valid");

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "archived-run",
    });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.storage).toBe("archived");

    const unavailable = await retrieveEvidence({
      runsRoot,
      sourceRef: sourceRef("archived-run", { artifactPath: "state.json" }),
    });
    expect(unavailable.status).toBe("unavailable");
    if (unavailable.status === "unavailable") {
      expect(unavailable.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
        "unsupported-source",
      );
    }

    expect((await readFile(payloadPath)).equals(payloadBytes)).toBe(true);
    expect(await readFile(manifestPath, "utf8")).toContain('"archived-run"');
    expect(await snapshot(runsRoot)).toEqual(before);
  });

  it("returns a stable hot source ref and refuses unsafe artifact selectors", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "hot-run", [event("workflow.started", { id: "evt_original" })], {
      artifacts: { "state.json": JSON.stringify({ count: 1 }) },
    });
    const run: RunEvidenceRunRef = {
      project,
      runId: "hot-run",
      startedEventId: "evt_original",
      workflowId: "workflow-1",
      identityQuality: "explicit",
    };

    const artifact = await resolveSourceLink({
      runsRoot,
      run,
      artifactPath: "state.json",
    });
    expect(artifact.storage).toBe("hot");
    expect(artifact.exists).toBe(true);
    expect(artifact.sourceRef).toMatchObject({ artifactPath: "state.json" });

    const eventLink = await resolveSourceLink({
      runsRoot,
      run,
      eventId: "evt_original",
    });
    expect(eventLink.storage).toBe("hot");
    expect(eventLink.exists).toBe(true);
    expect(eventLink.sourceRef).toMatchObject({ eventId: "evt_original" });

    await expect(resolveSourceLink({ runsRoot, run, artifactPath: "../escape" })).rejects.toThrow(
      TypeError,
    );
  });

  const POSIX = process.platform !== "win32";
  const CAN_CHMOD = POSIX && process.getuid?.() !== 0;
  const CONTAINMENT_MESSAGE =
    "The evidence source path could not be confined to the evidence directory.";

  function expectHotContainmentRejected(
    result: Awaited<ReturnType<typeof resolveSourceLink>>,
    forbidden: readonly string[],
  ): void {
    expect(result.storage).toBe("hot");
    expect(result.exists).toBe(false);
    expect(result.coverage).toBe("unknown");
    expect(result.diagnostics).toEqual([
      { code: "unsupported-source", message: CONTAINMENT_MESSAGE },
    ]);
    const serialized = JSON.stringify(result);
    for (const value of forbidden) {
      expect(serialized).not.toContain(value);
    }
    expect(serialized).not.toMatch(/ELOOP|EACCES|ENOENT|ENOTDIR|permission denied|realpath/u);
  }

  it.skipIf(!POSIX)(
    "rejects escaping run-directory, artifact, and events symlinks without archive fallback",
    async () => {
      const runsRoot = await makeRunsRoot();
      const outsideDir = await makeRunsRoot();
      const canary = "CANARY-ESCAPING-SOURCE-LINK";
      const outsideArtifact = join(outsideDir, "state.json");
      const outsideEvents = join(outsideDir, "events.jsonl");
      await writeFile(outsideArtifact, JSON.stringify({ output: canary }), "utf8");
      await writeFile(
        outsideEvents,
        `${JSON.stringify(event("workflow.started", { id: "evt_escape", payload: { message: canary } }))}\n`,
        "utf8",
      );

      await symlink(outsideDir, join(runsRoot, "escape-run"), "dir");
      await writeArchive(
        runsRoot,
        "escape-run",
        { schemaVersion: 2, payloadFormat: "tar.gz", runId: "escape-run", status: "completed" },
        Buffer.from("payload"),
      );
      const run: RunEvidenceRunRef = {
        project,
        runId: "escape-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run, artifactPath: "state.json" }),
        [canary, outsideDir, outsideArtifact],
      );
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run, eventId: "evt_escape" }),
        [canary, outsideDir, outsideEvents],
      );

      const artifactRunDir = await writeRun(runsRoot, "escape-artifact-run", [
        event("workflow.started"),
      ]);
      await symlink(outsideArtifact, join(artifactRunDir, "state.json"));
      const artifactRun: RunEvidenceRunRef = {
        project,
        runId: "escape-artifact-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run: artifactRun, artifactPath: "state.json" }),
        [canary, outsideDir, outsideArtifact],
      );

      const stepsRunDir = await writeRun(runsRoot, "escape-steps-run", [event("workflow.started")]);
      const outsideSteps = join(outsideDir, "steps");
      await mkdir(outsideSteps, { recursive: true });
      await writeFile(join(outsideSteps, "session-description.md"), canary, "utf8");
      await mkdir(join(stepsRunDir, "steps"), { recursive: true });
      await symlink(outsideSteps, join(stepsRunDir, "steps", "0001-x"), "dir");
      const stepsRun: RunEvidenceRunRef = {
        project,
        runId: "escape-steps-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({
          runsRoot,
          run: stepsRun,
          artifactPath: "steps/0001-x/session-description.md",
        }),
        [canary, outsideDir, outsideSteps],
      );

      const eventsRunDir = await writeRun(runsRoot, "escape-events-run", [
        event("workflow.started"),
      ]);
      await unlink(join(eventsRunDir, "events.jsonl"));
      await symlink(outsideEvents, join(eventsRunDir, "events.jsonl"));
      const eventsRun: RunEvidenceRunRef = {
        project,
        runId: "escape-events-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run: eventsRun, eventId: "evt_escape" }),
        [canary, outsideDir, outsideEvents],
      );
    },
  );

  it.skipIf(!POSIX)("allows in-root artifact, events, and run-directory symlinks", async () => {
    const runsRoot = await makeRunsRoot();
    const events = [
      event("workflow.started", { id: "evt_in_root" }),
      event("workflow.completed", { id: "evt_done" }),
    ];
    const runDir = await writeRun(runsRoot, "real-run", events, {
      artifacts: { "real-state.json": JSON.stringify({ count: 1 }) },
    });
    await symlink("real-state.json", join(runDir, "state.json"));
    await unlink(join(runDir, "events.jsonl"));
    await writeFile(
      join(runDir, "events-real.jsonl"),
      `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
      "utf8",
    );
    await symlink("events-real.jsonl", join(runDir, "events.jsonl"));
    await symlink("real-run", join(runsRoot, "alias-run"), "dir");

    const run: RunEvidenceRunRef = {
      project,
      runId: "real-run",
      identityQuality: "explicit",
    };
    const artifact = await resolveSourceLink({
      runsRoot,
      run,
      artifactPath: "state.json",
    });
    expect(artifact.storage).toBe("hot");
    expect(artifact.exists).toBe(true);
    expect(artifact.coverage).toBe("complete");
    expect(artifact.diagnostics).toEqual([]);

    const eventLink = await resolveSourceLink({
      runsRoot,
      run,
      eventId: "evt_done",
    });
    expect(eventLink.storage).toBe("hot");
    expect(eventLink.exists).toBe(true);
    expect(eventLink.coverage).toBe("complete");
    expect(eventLink.diagnostics).toEqual([]);

    const aliasRun: RunEvidenceRunRef = {
      project,
      runId: "alias-run",
      identityQuality: "explicit",
    };
    const aliasArtifact = await resolveSourceLink({
      runsRoot,
      run: aliasRun,
      artifactPath: "state.json",
    });
    expect(aliasArtifact.storage).toBe("hot");
    expect(aliasArtifact.exists).toBe(true);
    expect(aliasArtifact.coverage).toBe("complete");
    expect(aliasArtifact.diagnostics).toEqual([]);
  });

  it.skipIf(!POSIX)(
    "fails closed on self-symlink loops for the run directory and hot sources",
    async () => {
      const runsRoot = await makeRunsRoot();
      await symlink("loop-run", join(runsRoot, "loop-run"), "dir");
      const loopRun: RunEvidenceRunRef = {
        project,
        runId: "loop-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run: loopRun, eventId: "evt_any" }),
        ["ELOOP", join(runsRoot, "loop-run")],
      );

      const eventsRunDir = await writeRun(runsRoot, "loop-events-run", [event("workflow.started")]);
      await unlink(join(eventsRunDir, "events.jsonl"));
      await symlink("events.jsonl", join(eventsRunDir, "events.jsonl"));
      const eventsRun: RunEvidenceRunRef = {
        project,
        runId: "loop-events-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run: eventsRun, eventId: "evt_any" }),
        ["ELOOP", join(eventsRunDir, "events.jsonl")],
      );

      const artifactRunDir = await writeRun(runsRoot, "loop-artifact-run", [
        event("workflow.started"),
      ]);
      await symlink("state.json", join(artifactRunDir, "state.json"));
      const artifactRun: RunEvidenceRunRef = {
        project,
        runId: "loop-artifact-run",
        identityQuality: "explicit",
      };
      expectHotContainmentRejected(
        await resolveSourceLink({
          runsRoot,
          run: artifactRun,
          artifactPath: "state.json",
        }),
        ["ELOOP", join(artifactRunDir, "state.json")],
      );
    },
  );

  it.skipIf(!CAN_CHMOD)("fails closed on EACCES permission errors", async () => {
    const runsRoot = await makeRunsRoot();
    const canary = "CANARY-SOURCE-LINK-DENIED";
    const runDir = await writeRun(runsRoot, "denied-run", [event("workflow.started")], {
      artifacts: { "state.json": JSON.stringify({ output: canary }) },
    });
    const run: RunEvidenceRunRef = {
      project,
      runId: "denied-run",
      identityQuality: "explicit",
    };
    await chmod(runDir, 0o000);
    try {
      expectHotContainmentRejected(
        await resolveSourceLink({ runsRoot, run, artifactPath: "state.json" }),
        [canary, runDir],
      );
      expectHotContainmentRejected(await resolveSourceLink({ runsRoot, run, eventId: "evt_any" }), [
        canary,
        runDir,
      ]);
    } finally {
      await chmod(runDir, 0o755);
    }
  });
});
