import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  done,
  type Event,
  fail,
  type PlainObject,
  parallel,
  runWorkflow,
  step,
  type Workflow,
} from "../../../index.js";

async function readRunEvents(runDir: string): Promise<readonly Event[]> {
  const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
  return contents
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Event);
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

async function writeJsonObject(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function readPostJoinBranchId(runDir: string): Promise<string> {
  const track = await readJsonObject(join(runDir, "track.json"));
  const branchIds = Array.isArray(track.branches) ? track.branches : [];
  for (const branchId of branchIds) {
    if (typeof branchId !== "string") {
      continue;
    }
    const branch = await readJsonObject(join(runDir, "branches", `${branchId}.json`));
    if (branch.joinContinuation === true) {
      return branchId;
    }
  }
  throw new Error("expected a persisted post-join branch");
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
async function makePostJoinWaitLegacy(runDir: string, branchId: string): Promise<void> {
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

  const branchPath = join(runDir, "branches", `${branchId}.json`);
  const branch = await readJsonObject(branchPath);
  const staleWait = branch.wait;
  if (typeof staleWait !== "object" || staleWait === null) {
    throw new Error("expected the post-join branch to have a recorded wait");
  }
  await writeJsonObject(branchPath, {
    ...branch,
    latestStepIndex: 1,
    wait: {
      ...staleWait,
      artifactPaths: {
        requestFile: "steps/0001-stale/waits/approval/request.json",
        answerFile: "steps/0001-stale/waits/approval/answer.json",
      },
    },
  });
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

    // The branch record describes the wait this continue consumed, not a
    // stale earlier wait artifact path.
    const branch = await readJsonObject(join(waiting.runDir, "branches", `${branchId}.json`));
    expect(branch).toMatchObject({
      branchId,
      status: "waiting",
      latestStepId: "post-join-resume-approval",
      wait: {
        stepId: "post-join-resume-approval",
        waitId: "approval",
        artifactPaths: waiting.wait.artifactPaths,
      },
    });
  });

  it("resumes a legacy post-join wait without branch identity or fresh branch metadata", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-post-join-legacy-wait-"));
    const { workflow, waiting, branchId } = await runToPostJoinWait(cwd);
    await makePostJoinWaitLegacy(waiting.runDir, branchId);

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

    // The stale branch wait is refreshed from the wait the continue consumed.
    const branch = await readJsonObject(join(waiting.runDir, "branches", `${branchId}.json`));
    expect(branch).toMatchObject({
      status: "waiting",
      latestStepId: "post-join-resume-approval",
      wait: {
        stepId: "post-join-resume-approval",
        artifactPaths: waiting.wait.artifactPaths,
      },
    });
    expect(branch.latestStepIndex).toBeGreaterThan(1);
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
