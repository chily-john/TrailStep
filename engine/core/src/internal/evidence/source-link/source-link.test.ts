import { readFile } from "node:fs/promises";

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
});
