import { chmod, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  event,
  makeRunsRoot,
  project,
  sourceRef,
  writeArchive,
  writeRun,
} from "../../../../test/fixtures/evidence-fixtures.js";
import type { Event } from "../../../contracts/events/events.types.js";
import { inspectRunEvidence } from "../inspect/inspect.js";
import { listRunEvidence } from "../list/list.js";
import { retrieveEvidence } from "./retrieve.js";

describe("bounded evidence query", () => {
  it("derives waiting, keeps wait text out of default DTOs, and never exposes prompt/output canaries", async () => {
    const runsRoot = await makeRunsRoot();
    const canary = "CANARY-WAIT-PROMPT-SECRET";
    const runDir = await writeRun(
      runsRoot,
      "waiting-run",
      [
        event("workflow.started"),
        event("step.started", { stepId: "approval" }),
        event("wait.started", {
          stepId: "approval",
          payload: {
            waitId: "approve",
            branchId: "root",
            message: canary,
            artifactPaths: { answerFile: "steps/0001-approval/waits/approve/answer.json" },
          },
        }),
      ],
      {
        track: { runId: "waiting-run", status: "running", ownerPid: 2_147_483_647 },
        artifacts: {
          "prompt.txt": canary,
          "steps/0001-approval/output.json": JSON.stringify({ output: canary }),
          "transcript.txt": canary,
          "state.json": JSON.stringify({ output: canary, token: canary, count: 2 }),
        },
      },
    );

    const listed = await listRunEvidence({ runsRoot, project, limits: { deadlineMs: 10_000 } });
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]?.execution.state).toBe("waiting");
    expect(listed.entries[0]?.execution.diagnostics).toEqual([]);
    expect(JSON.stringify(listed)).not.toContain(canary);

    const inspected = await inspectRunEvidence({ runsRoot, project, runId: "waiting-run" });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.state).toBe("waiting");
    expect(inspected.pendingWaits).toEqual([
      {
        waitId: "approve",
        branchId: "root",
        stepId: "approval",
        answerFile: "steps/0001-approval/waits/approve/answer.json",
      },
    ]);
    expect(JSON.stringify(inspected)).not.toContain(canary);

    const denied = await retrieveEvidence({
      runsRoot,
      sourceRef: sourceRef("waiting-run", { artifactPath: "prompt.txt" }),
    });
    expect(denied.status).toBe("unavailable");
    if (denied.status === "unavailable") {
      expect(denied.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "unsupported-source",
      ]);
    }

    const stateExcerpt = await retrieveEvidence({
      runsRoot,
      sourceRef: sourceRef("waiting-run", { artifactPath: "state.json" }),
    });
    expect(stateExcerpt.status).toBe("ok");
    if (stateExcerpt.status === "ok") {
      expect(stateExcerpt.excerpt).toContain('"count": 2');
      expect(stateExcerpt.excerpt).not.toContain(canary);
      expect(stateExcerpt.excerpt).not.toContain('"output"');
      expect(stateExcerpt.excerpt).not.toContain('"token"');
    }

    // Use the actual event id from the trail rather than guessing the counter.
    const waitEvent = (await readFile(join(runDir, "events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Event)
      .find((entry) => entry.type === "wait.started");
    expect(waitEvent).toBeDefined();
    const eventExcerpt = await retrieveEvidence({
      runsRoot,
      sourceRef: {
        run: { project, runId: "waiting-run", identityQuality: "explicit" },
        eventId: waitEvent?.id ?? "missing",
      },
    });
    expect(eventExcerpt.status).toBe("ok");
    if (eventExcerpt.status === "ok") {
      expect(eventExcerpt.excerpt).toContain('"waitId": "approve"');
    }
  });

  it("redacts denied JSON keys structurally when a truncated artifact cannot be parsed", async () => {
    const runsRoot = await makeRunsRoot();
    const canary = "CANARY-TRUNCATED-JSON-OUTPUT";
    const content = JSON.stringify({
      output: canary,
      nested: {
        token: canary,
        secret: { output: canary },
      },
      padding: "x".repeat(4096),
      count: 7,
    });
    await writeRun(runsRoot, "truncated-json-run", [event("workflow.started")], {
      artifacts: {
        "state.json": content,
        "branches/root.state.json": `{"output":"${canary}",`,
      },
    });

    for (const maxExcerptBytes of [64, 128, 256, 1024]) {
      const result = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("truncated-json-run", { artifactPath: "state.json" }),
        limits: { maxExcerptBytes },
      });
      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.excerpt).not.toContain(canary);
        expect(result.truncated).toBe(true);
        expect(result.redacted).toBe(true);
      }
    }

    const malformed = await retrieveEvidence({
      runsRoot,
      sourceRef: sourceRef("truncated-json-run", {
        artifactPath: "branches/root.state.json",
      }),
      limits: { maxExcerptBytes: 4096 },
    });
    expect(malformed.status).toBe("ok");
    if (malformed.status === "ok") {
      expect(malformed.excerpt).not.toContain(canary);
      expect(malformed.redacted).toBe(true);
    }

    const full = await retrieveEvidence({
      runsRoot,
      sourceRef: sourceRef("truncated-json-run", { artifactPath: "state.json" }),
      limits: { maxExcerptBytes: 8192 },
    });
    expect(full.status).toBe("ok");
    if (full.status === "ok") {
      expect(full.excerpt).not.toContain(canary);
      expect(full.excerpt).not.toContain('"output"');
      expect(full.excerpt).not.toContain('"token"');
      expect(full.excerpt).toContain('"count": 7');
    }
  });

  const POSIX = process.platform !== "win32";
  const CAN_CHMOD = POSIX && process.getuid?.() !== 0;
  const CONTAINMENT_MESSAGE =
    "The evidence source path could not be confined to the evidence directory.";

  function expectContainmentRejected(
    result: Awaited<ReturnType<typeof retrieveEvidence>>,
    forbidden: readonly string[],
  ): void {
    expect(result.status).toBe("unavailable");
    expect(result.storage).toBe("hot");
    if (result.status !== "unavailable") {
      return;
    }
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
    "fails closed when the run directory, events trail, or artifact symlink escapes the runs root",
    async () => {
      const runsRoot = await makeRunsRoot();
      const outsideDir = await makeRunsRoot();
      const canary = "CANARY-ESCAPING-HOT-EVIDENCE";
      await writeFile(
        join(outsideDir, "state.json"),
        JSON.stringify({ output: canary, count: 9 }),
        "utf8",
      );
      await writeFile(
        join(outsideDir, "events.jsonl"),
        `${JSON.stringify(event("workflow.started", { id: "evt_escape", payload: { message: canary } }))}\n`,
        "utf8",
      );
      const outsideArtifact = join(outsideDir, "state.json");
      const outsideEvents = join(outsideDir, "events.jsonl");

      const escapingRunDir = await writeRun(runsRoot, "escape-artifact-run", [
        event("workflow.started"),
      ]);
      await symlink(outsideArtifact, join(escapingRunDir, "state.json"));
      expectContainmentRejected(
        await retrieveEvidence({
          runsRoot,
          sourceRef: sourceRef("escape-artifact-run", { artifactPath: "state.json" }),
        }),
        [canary, outsideDir, outsideArtifact],
      );

      const escapingStepsDir = await writeRun(runsRoot, "escape-steps-run", [
        event("workflow.started"),
      ]);
      const outsideSteps = join(outsideDir, "steps");
      await mkdir(outsideSteps, { recursive: true });
      await writeFile(join(outsideSteps, "session-description.md"), canary, "utf8");
      await mkdir(join(escapingStepsDir, "steps"), { recursive: true });
      await symlink(outsideSteps, join(escapingStepsDir, "steps", "0001-x"), "dir");
      expectContainmentRejected(
        await retrieveEvidence({
          runsRoot,
          sourceRef: sourceRef("escape-steps-run", {
            artifactPath: "steps/0001-x/session-description.md",
          }),
        }),
        [canary, outsideDir, outsideSteps],
      );

      const escapingEventsRun = await writeRun(runsRoot, "escape-events-run", [
        event("workflow.started"),
      ]);
      await unlink(join(escapingEventsRun, "events.jsonl"));
      await symlink(outsideEvents, join(escapingEventsRun, "events.jsonl"));
      expectContainmentRejected(
        await retrieveEvidence({
          runsRoot,
          sourceRef: sourceRef("escape-events-run", { eventId: "evt_escape" }),
        }),
        [canary, outsideDir, outsideEvents],
      );

      expect(await readFile(join(outsideDir, "state.json"), "utf8")).toContain(canary);
      expect(await readFile(outsideEvents, "utf8")).toContain(canary);
    },
  );

  it.skipIf(!POSIX)(
    "rejects an escaping run-directory symlink without falling back to the archive reader",
    async () => {
      const runsRoot = await makeRunsRoot();
      const outsideDir = await makeRunsRoot();
      const canary = "CANARY-ESCAPING-RUN-DIRECTORY";
      await writeFile(join(outsideDir, "state.json"), canary, "utf8");
      await symlink(outsideDir, join(runsRoot, "escape-run"), "dir");
      await writeArchive(
        runsRoot,
        "escape-run",
        { schemaVersion: 2, payloadFormat: "tar.gz", runId: "escape-run", status: "completed" },
        Buffer.from("archive-payload"),
      );
      let archiveCalls = 0;
      const archive = {
        readArchivedRunEvents: async () => {
          archiveCalls += 1;
          throw new Error("archive reader must not run after containment failure");
        },
        readArchivedArtifact: async () => {
          archiveCalls += 1;
          throw new Error("archive reader must not run after containment failure");
        },
      };

      const eventResult = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("escape-run", { eventId: "evt_any" }),
        archive,
      });
      expectContainmentRejected(eventResult, [canary, outsideDir]);

      const artifactResult = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("escape-run", { artifactPath: "state.json" }),
        archive,
      });
      expectContainmentRejected(artifactResult, [canary, outsideDir]);
      expect(archiveCalls).toBe(0);
    },
  );

  it.skipIf(!POSIX)(
    "allows in-root artifact, event, and run-directory symlinks with equivalent results",
    async () => {
      const runsRoot = await makeRunsRoot();
      const events = [
        event("workflow.started", { id: "evt_in_root" }),
        event("workflow.completed", { id: "evt_done" }),
      ];
      const runDir = await writeRun(runsRoot, "real-run", events, {
        artifacts: { "real-state.json": JSON.stringify({ count: 4 }) },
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

      const directArtifact = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("real-run", { artifactPath: "state.json" }),
      });
      expect(directArtifact.status).toBe("ok");
      if (directArtifact.status === "ok") {
        expect(directArtifact.excerpt).toContain('"count": 4');
        expect(directArtifact.redacted).toBe(true);
      }

      const aliasArtifact = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("alias-run", { artifactPath: "state.json" }),
      });
      expect(aliasArtifact.status).toBe("ok");
      if (aliasArtifact.status === "ok" && directArtifact.status === "ok") {
        expect(aliasArtifact.excerpt).toBe(directArtifact.excerpt);
        expect(aliasArtifact.truncated).toBe(directArtifact.truncated);
        expect(aliasArtifact.redacted).toBe(directArtifact.redacted);
        expect(aliasArtifact.diagnostics).toEqual(directArtifact.diagnostics);
      }

      const eventResult = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("real-run", { eventId: "evt_done" }),
      });
      expect(eventResult.status).toBe("ok");
      if (eventResult.status === "ok") {
        expect(eventResult.excerpt).toContain("evt_done");
        expect(eventResult.diagnostics).toEqual([]);
      }
    },
  );

  it.skipIf(!POSIX)(
    "fails closed on self-symlink loops for the run directory, events trail, and artifact",
    async () => {
      const runsRoot = await makeRunsRoot();
      await writeRun(runsRoot, "loop-events-run", [event("workflow.started")]);
      await unlink(join(runsRoot, "loop-events-run", "events.jsonl"));
      await symlink("events.jsonl", join(runsRoot, "loop-events-run", "events.jsonl"));
      expectContainmentRejected(
        await retrieveEvidence({
          runsRoot,
          sourceRef: sourceRef("loop-events-run", { eventId: "evt_any" }),
        }),
        ["ELOOP", join(runsRoot, "loop-events-run")],
      );

      await writeRun(runsRoot, "loop-artifact-run", [event("workflow.started")]);
      await symlink("state.json", join(runsRoot, "loop-artifact-run", "state.json"));
      expectContainmentRejected(
        await retrieveEvidence({
          runsRoot,
          sourceRef: sourceRef("loop-artifact-run", { artifactPath: "state.json" }),
        }),
        ["ELOOP", join(runsRoot, "loop-artifact-run")],
      );

      await symlink("loop-run", join(runsRoot, "loop-run"), "dir");
      expectContainmentRejected(
        await retrieveEvidence({
          runsRoot,
          sourceRef: sourceRef("loop-run", { eventId: "evt_any" }),
        }),
        ["ELOOP", join(runsRoot, "loop-run")],
      );
    },
  );

  it.skipIf(!CAN_CHMOD)("fails closed on an EACCES preflight on the run directory", async () => {
    const runsRoot = await makeRunsRoot();
    const canary = "CANARY-PERMISSION-DENIED";
    const runDir = await writeRun(runsRoot, "denied-run", [event("workflow.started")], {
      artifacts: { "state.json": JSON.stringify({ output: canary }) },
    });
    await chmod(runDir, 0o000);
    try {
      const eventResult = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("denied-run", { eventId: "evt_any" }),
      });
      expectContainmentRejected(eventResult, [canary, runDir, "EACCES", "permission denied"]);
      const artifactResult = await retrieveEvidence({
        runsRoot,
        sourceRef: sourceRef("denied-run", { artifactPath: "state.json" }),
      });
      expectContainmentRejected(artifactResult, [canary, runDir, "EACCES", "permission denied"]);
    } finally {
      await chmod(runDir, 0o755);
    }
  });
});
