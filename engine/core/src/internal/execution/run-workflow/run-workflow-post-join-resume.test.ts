import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  defineWorkflow,
  done,
  type Event,
  fail,
  parallel,
  state,
  step,
  type Workflow,
} from "../../../api/authoring.js";
import { type PlainObject, runWorkflow } from "../../../index.js";
import { readDerivedBranch, readDerivedRunState } from "./run-workflow.test-support.js";

async function readRunEvents(runDir: string): Promise<readonly Event[]> {
  const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
  return contents
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Event);
}

async function readPostJoinBranchId(runDir: string): Promise<string> {
  const state = await readDerivedRunState(runDir);
  const branch = state.branches.find((candidate) => candidate.joinContinuation === true);
  if (branch === undefined) {
    throw new Error("expected a persisted post-join branch");
  }
  return branch.branchId;
}

function postJoinWaitWorkflow(): Workflow<Record<string, never>, PlainObject> {
  const branchA = step({ id: "post-join-resume-branch-a" }).do(() => done({ value: "a" }));
  const branchB = step({ id: "post-join-resume-branch-b" }).do(() => done({ value: "b" }));
  const approval = step({ id: "post-join-resume-approval" })
    .wait({
      id: "approval",
      kind: "input",
      message: "Approve after the parallel join?",
      output: { approved: "boolean" },
    })
    .do(() => done({ approved: true }));
  const afterJoin = step({ id: "post-join-resume-join" }).do(
    (input: { readonly branches: Record<string, unknown> }) => {
      expect(Object.keys(input.branches)).toHaveLength(2);
      return approval({});
    },
  );
  return {
    id: "post-join-resume-workflow",
    start() {
      return parallel([branchA({}), branchB({})]).post(afterJoin);
    },
  };
}

async function runToPostJoinWait(cwd: string) {
  const workflow = postJoinWaitWorkflow();
  const waiting = await runWorkflow({
    workflow,
    input: {},
    runName: "post-join-resume",
    cwd,
    scheduler: { workers: 1 },
  });
  expect(waiting.status).toBe("waiting");
  if (waiting.status !== "waiting") {
    throw new Error("expected the post-join wait to park the run");
  }
  const branchId = await readPostJoinBranchId(waiting.runDir);
  return { workflow, waiting, branchId };
}

/**
 * Rewrites a recorded run into the legacy shape the live skip-1 run had: the
 * wait event has no branch identity and the post-join branch's persisted wait
 * still points at an earlier step.
 */
async function makePostJoinWaitLegacy(runDir: string): Promise<void> {
  const eventsPath = join(runDir, "events.jsonl");
  const events = (await readRunEvents(runDir)) as readonly Event[];
  const waitIndex = events.reduce(
    (lastIndex, event, index) => (event.type === "wait.started" ? index : lastIndex),
    -1,
  );
  expect(waitIndex).toBeGreaterThanOrEqual(0);
  const wait = events[waitIndex];
  if (wait === undefined) {
    throw new Error("expected a recorded wait.started event");
  }
  const payload = { ...wait.payload };
  for (const key of ["branchId", "trackId", "stepIndex", "stepArtifactId", "stepArtifactPath"]) {
    delete payload[key];
  }
  const legacyEvents = events.map((event, index) =>
    index === waitIndex ? { ...event, payload } : event,
  );
  const failedEvent: Event = {
    id: "evt_legacy_post_join_workflow_failed",
    runId: wait.runId,
    workflowId: wait.workflowId,
    type: "workflow.failed",
    timestamp: new Date().toISOString(),
    schemaVersion: "v0",
    payload: {
      failure: {
        code: "retry_parallel_post_join_unsupported",
        message: "Retrying parallel tracks with pending or completed parallel .post joins...",
      },
    },
  };
  await writeFile(
    eventsPath,
    `${[...legacyEvents, failedEvent].map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
}

function resumedBranchEvents(events: readonly Event[], stepId: string): readonly Event[] {
  const resumedIndex = events.findIndex((event) => event.type === "workflow.resumed");
  expect(resumedIndex).toBeGreaterThanOrEqual(0);
  return events
    .slice(resumedIndex + 1)
    .filter(
      (event) =>
        event.stepId === stepId &&
        (event.type === "step.started" ||
          event.type === "step.completed" ||
          event.type === "wait.satisfied"),
    );
}

describe("runWorkflow post-join resume", () => {
  it("continues a post-join wait and tags resumed events with the branch identity", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-post-join-resume-"));
    const { workflow, waiting, branchId } = await runToPostJoinWait(cwd);

    const initialEvents = await readRunEvents(waiting.runDir);
    const initialWait = initialEvents.filter((event) => event.type === "wait.started").at(-1);
    expect(initialWait?.payload.branchId).toBe(branchId);

    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      `${JSON.stringify({ approved: true }, null, 2)}\n`,
      "utf8",
    );

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ approved: true });

    const events = await readRunEvents(waiting.runDir);
    const resumedEvents = resumedBranchEvents(events, "post-join-resume-approval");
    expect(resumedEvents.length).toBeGreaterThan(0);
    expect(resumedEvents.every((event) => event.payload.branchId === branchId)).toBe(true);

    // The branch trail records the wait this continue consumed, not a
    // stale earlier wait artifact path; satisfying it clears the branch wait.
    const branch = await readDerivedBranch(waiting.runDir, branchId);
    expect(branch).toMatchObject({
      branchId,
      status: "done",
      latestStepId: "post-join-resume-approval",
    });
    const consumedWait = events
      .filter(
        (event) =>
          event.type === "branch.statusChanged" &&
          event.payload.branchId === branchId &&
          typeof event.payload.wait === "object" &&
          event.payload.wait !== null,
      )
      .at(-1)?.payload.wait as { readonly artifactPaths?: unknown } | undefined;
    expect(consumedWait?.artifactPaths).toEqual(waiting.wait.artifactPaths);
  });

  it("keeps the post-join branch's persisted state when continuing its wait", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-post-join-branch-state-"));
    const branchA = step({ id: "post-join-state-branch-a" }).do(() => done({ value: "a" }));
    const branchB = step({ id: "post-join-state-branch-b" }).do(() => done({ value: "b" }));
    const approval = step({ id: "post-join-state-approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve after the parallel join?",
        output: { approved: "boolean" },
      })
      .do(async () => done({ value: await state.get<string>("postJoinBranchState") }));
    const afterJoin = step({ id: "post-join-state-join" }).do(async () => {
      await state.set("postJoinBranchState", "preserved");
      return approval({});
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "post-join-branch-state-workflow",
      start() {
        return parallel([branchA({}), branchB({})]).post(afterJoin);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "post-join-branch-state",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected the post-join wait to park the run");
    }
    const branchId = await readPostJoinBranchId(waiting.runDir);

    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      `${JSON.stringify({ approved: true }, null, 2)}\n`,
      "utf8",
    );

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ value: "preserved" });
    const branchState = JSON.parse(
      await readFile(join(waiting.runDir, "branches", `${branchId}.state.json`), "utf8"),
    ) as Record<string, unknown>;
    expect(branchState.postJoinBranchState).toBe("preserved");
  });

  it("resumes a legacy post-join wait without branch identity or fresh branch metadata", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-post-join-legacy-wait-"));
    const { workflow, waiting, branchId } = await runToPostJoinWait(cwd);
    await makePostJoinWaitLegacy(waiting.runDir);

    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      `${JSON.stringify({ approved: true }, null, 2)}\n`,
      "utf8",
    );

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ approved: true });

    const events = await readRunEvents(waiting.runDir);
    const resumedIndex = events.findIndex((event) => event.type === "workflow.resumed");
    expect(resumedIndex).toBeGreaterThanOrEqual(0);
    expect(events.slice(resumedIndex + 1).some((event) => event.type === "workflow.failed")).toBe(
      false,
    );
    const resumedEvents = resumedBranchEvents(events, "post-join-resume-approval");
    expect(resumedEvents.length).toBeGreaterThan(0);
    expect(resumedEvents.every((event) => event.payload.branchId === branchId)).toBe(true);

    // The branch trail records the wait the continue consumed rather than a
    // stale earlier wait path; satisfying it clears the branch wait.
    const branch = await readDerivedBranch(waiting.runDir, branchId);
    expect(branch).toMatchObject({
      status: "done",
      latestStepId: "post-join-resume-approval",
    });
    expect(branch.wait).toBeUndefined();
    expect(branch.latestStepIndex).toBeGreaterThan(1);
    const consumedWait = events
      .filter(
        (event) =>
          event.type === "branch.statusChanged" &&
          event.payload.branchId === branchId &&
          typeof event.payload.wait === "object" &&
          event.payload.wait !== null,
      )
      .at(-1)?.payload.wait as { readonly artifactPaths?: unknown } | undefined;
    expect(consumedWait?.artifactPaths).toEqual(waiting.wait.artifactPaths);
  });

  it("continues a wait inside a later post-join parallel split", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-later-round-wait-"));
    const roundOne = step({ id: "later-round-one" }).do(() => done({ round: 1 }));
    const roundTwoWait = step({ id: "later-round-two-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve the later round branch?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const RoundTwoWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "later-round-two-workflow",
      outputShape: { approved: "boolean" },
      start() {
        return roundTwoWait({});
      },
    });
    const roundTwoFinal = step({ id: "later-round-two-final" }).do((input: PlainObject) =>
      done({
        roundTwoKeys: Object.keys((input as { readonly branches?: object }).branches ?? {}),
      }),
    );
    const roundOneJoin = step({ id: "later-round-one-join" }).do(() =>
      parallel([RoundTwoWorkflow({})]).post(roundTwoFinal),
    );
    const root = step({ id: "later-round-root" }).do(() =>
      parallel([roundOne({})]).post(roundOneJoin),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "later-round-post-join-wait-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "later-round-post-join-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected the later-round wait to park, received ${waiting.status}`);
    }
    expect(waiting.wait).toMatchObject({
      stepId: "later-round-two-wait",
      waitId: "approval",
    });

    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      `${JSON.stringify({ approved: true })}\n`,
      "utf8",
    );

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    const roundTwoKeys = (resumed.output as { readonly roundTwoKeys?: readonly string[] })
      .roundTwoKeys;
    expect(roundTwoKeys).toHaveLength(1);
    expect(roundTwoKeys?.[0]).toContain("later-round-two");

    const state = await readDerivedRunState(waiting.runDir);
    expect(state.branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          latestStepId: "later-round-two-wait",
          status: "done",
          output: { approved: true },
        }),
      ]),
    );
  });

  it("still rejects retrying a failed post-join branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-post-join-retry-"));
    const branchA = step({ id: "post-join-retry-branch-a" }).do(() => done({ value: "a" }));
    const branchB = step({ id: "post-join-retry-branch-b" }).do(() => done({ value: "b" }));
    const failingPost = step({ id: "post-join-retry-post" }).do(() =>
      fail({ code: "post_join_failed", message: "post join failed" }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "post-join-retry-workflow",
      start() {
        return parallel([branchA({}), branchB({})]).post(failingPost);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "post-join-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");

    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("expected the post-join retry to be rejected");
    }
    expect(retried.failure).toMatchObject({
      code: "retry_parallel_post_join_unsupported",
      message: expect.stringContaining("parallel .post joins is not yet supported"),
    });
  });
});
