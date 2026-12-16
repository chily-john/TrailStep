import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  event,
  makeRunsRoot,
  project,
  sourceRef,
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
});
