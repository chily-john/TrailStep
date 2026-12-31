import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  defineWorkflow,
  done,
  type Event,
  parallel,
  step,
  type Workflow,
} from "../../../../api/authoring.js";
import { type PlainObject, resolveWaitAnswerTarget, runWorkflow } from "../../../../index.js";
import { readRunEvents } from "../../../run-store/artifacts/artifacts.js";
import { replayToWaitingStep } from "./replay-to-waiting-step.js";

interface ScopedWaitRun {
  readonly runDir: string;
  readonly events: readonly Event[];
  readonly narrowedWorkflow: Workflow<Record<string, never>, PlainObject>;
}

/**
 * Root-parallel run where two branches deliberately reuse the same step id
 * ("scoped-shared"): the sibling branch completes it first (step index 1),
 * then the waiting branch completes its own copy (step index 2) before its
 * wait step (step index 3) parks on a wait. The waiting branch's chain is
 * reachable through `narrowedWorkflow`, whose workflow id matches the
 * run-level `workflow.started` event (the parent workflow's id).
 */
async function runScopedWaitFixture(): Promise<ScopedWaitRun> {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-scoped-wait-continue-"));

  const waitingWaitStep = step({
    id: "scoped-waiting",
  })
    .wait({
      id: "approval",
      kind: "input",
      message: "Approve scoped branch continue?",
      output: { approved: "boolean" },
    })
    .do(() => done({ value: "approved" }));

  let siblingRuns = 0;
  const siblingShared = step({ id: "scoped-shared" }).do(() => {
    siblingRuns += 1;
    return done({ value: "sibling-done" });
  });
  const waitingShared = step({ id: "scoped-shared" }).do(() => waitingWaitStep({}));

  const SiblingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
    id: "scoped-sibling-workflow",
    outputShape: { value: "string" },
    start() {
      return siblingShared({});
    },
  });
  const WaitingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
    id: "scoped-waiting-workflow",
    outputShape: { value: "string" },
    start() {
      return waitingShared({});
    },
  });

  const workflow: Workflow<Record<string, never>, PlainObject> = {
    id: "scoped-parent-workflow",
    start() {
      return [
        SiblingWorkflow({}, { branchId: "sibling" }),
        WaitingWorkflow({}, { branchId: "waiting" }),
      ];
    },
  };

  const waiting = await runWorkflow({
    workflow,
    input: {},
    runName: "scoped-wait-continue",
    cwd,
    scheduler: { workers: 1 },
  });

  expect(waiting.status).toBe("waiting");
  expect(siblingRuns).toBe(1);

  return {
    runDir: waiting.runDir,
    events: await readRunEvents(waiting.runDir),
    narrowedWorkflow: {
      id: "scoped-parent-workflow",
      start() {
        return waitingShared({});
      },
    },
  };
}

describe("replayToWaitingStep branch scope", () => {
  it("resumes the scoped branch's waiting step and returns its branchId", async () => {
    const fixture = await runScopedWaitFixture();

    const result = await replayToWaitingStep({
      workflow: fixture.narrowedWorkflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: "waiting",
      stepIndex: 3,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.branchId).toBe("waiting");
    expect(result.resumedStepId).toBe("scoped-waiting");
    expect(result.stepIndex).toBe(3);
    expect(result.wait.waitId).toBe("approval");
  });

  it("derives the scoped branch's step index when none is given", async () => {
    const fixture = await runScopedWaitFixture();

    const result = await replayToWaitingStep({
      workflow: fixture.narrowedWorkflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: "waiting",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.branchId).toBe("waiting");
    expect(result.stepIndex).toBe(3);
  });

  it("ignores pending waits that belong to other branches", async () => {
    const fixture = await runScopedWaitFixture();

    const result = await replayToWaitingStep({
      workflow: fixture.narrowedWorkflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: "sibling",
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected sibling-scoped replay to fail");
    }
    expect(result.failure.code).toBe("continue_target_not_waiting");
  });

  it("fails when the scoped branch's run state is unreadable", async () => {
    const fixture = await runScopedWaitFixture();
    await mkdir(join(fixture.runDir, "branches"), { recursive: true });
    await writeFile(join(fixture.runDir, "branches", "waiting.state.json"), "{ not json", "utf8");

    const result = await replayToWaitingStep({
      workflow: fixture.narrowedWorkflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: "waiting",
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected unreadable branch state to fail");
    }
    expect(result.failure.code).toBe("continue_target_not_found");
  });

  it("does not pair sibling-branch history into the scoped replay walk", async () => {
    const fixture = await runScopedWaitFixture();

    // Without the scope, the replay walk mispairs the sibling branch's
    // "scoped-shared" completion (same step id) into this branch's history
    // and then fails to reach the waiting step. With the scope, the same
    // inputs succeed (covered by the tests above).
    const unscoped = await replayToWaitingStep({
      workflow: fixture.narrowedWorkflow,
      events: fixture.events,
      runDir: fixture.runDir,
    });

    expect(unscoped.status).toBe("failure");
    if (unscoped.status !== "failure") {
      throw new Error("expected unscoped replay of branch history to fail");
    }
    expect(unscoped.failure.code).toBe("resume_step_id_drift");
  });

  it("honors an explicit scope stepIndex over the derived one", async () => {
    const fixture = await runScopedWaitFixture();

    const result = await replayToWaitingStep({
      workflow: fixture.narrowedWorkflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: "waiting",
      stepIndex: 1,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected wrong scoped stepIndex to fail");
    }
    expect(result.failure.code).toBe("resume_step_id_drift");
  });

  it("resolves the branch waiting step node from a root parallel start continuation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-scoped-parallel-wait-"));

    const answeredWaitStep = step({ id: "answered-parallel-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve answered parallel branch?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const quickStep = step({ id: "answered-parallel-quick" }).do(() => done({ value: "quick" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "answered-parallel-workflow",
      start() {
        return parallel([answeredWaitStep({}), quickStep({})]);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "answered-parallel",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(waiting.status).toBe("waiting");
    const result = await replayToWaitingStep({
      workflow,
      events: await readRunEvents(waiting.runDir),
      runDir: waiting.runDir,
      branchId: "answered-parallel-wait-1",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.branchId).toBe("answered-parallel-wait-1");
    expect(result.resumedStepId).toBe("answered-parallel-wait");
    expect(result.stepIndex).toBe(1);
  });

  it("resolves the branch waiting step node from a root continuation array of invoked branches", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-scoped-array-wait-"));

    const answeredWaitStep = step({ id: "answered-array-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve answered array branch?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const quickStep = step({ id: "answered-array-quick" }).do(() => done({ value: "quick" }));
    const AnsweredWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "answered-array-workflow",
      outputShape: { value: "string" },
      start() {
        return answeredWaitStep({});
      },
    });
    const QuickWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "answered-quick-workflow",
      outputShape: { value: "string" },
      start() {
        return quickStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "answered-array-parent-workflow",
      start() {
        return [
          AnsweredWorkflow({}, { branchId: "answered-array-branch" }),
          QuickWorkflow({}, { branchId: "answered-array-quick-branch" }),
        ];
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "answered-array",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(waiting.status).toBe("waiting");
    const result = await replayToWaitingStep({
      workflow,
      events: await readRunEvents(waiting.runDir),
      runDir: waiting.runDir,
      branchId: "answered-array-branch",
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.branchId).toBe("answered-array-branch");
    expect(result.resumedStepId).toBe("answered-array-wait");
  });
});

// Gap 3: branch-state hydration + non-parallel path byte-identical verification.
// The branch-scoped positive case is the branch-scope suite's "resumes the scoped
// branch's waiting step and returns its branchId" test: its first await is
// `readBranchRunState`, and the suite's unreadable-state test pins the negative
// side of that same read. The non-parallel, no-scope path is asserted here.

describe("replayToWaitingStep without a branch scope", () => {
  it("replays a non-parallel run's waiting step through the unfiltered event source", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-plain-wait-"));

    const waitingStep = step({ id: "plain-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve the plain run?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const workflow = defineWorkflow<Record<string, never>, { approved: boolean }>({
      id: "plain-wait-workflow",
      outputShape: { approved: "boolean" },
      start() {
        return waitingStep({});
      },
    });

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "plain-wait",
      cwd,
    });

    expect(waiting.status).toBe("waiting");
    const result = await replayToWaitingStep({
      workflow,
      events: await readRunEvents(waiting.runDir),
      runDir: waiting.runDir,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.resumedStepId).toBe("plain-wait");
    expect(result.wait.waitId).toBe("approval");
    // No scope given: the replay walked the event list unfiltered, so no branch
    // take is reported and the sibling-filtered path was not taken.
    expect(result.branchId).toBeUndefined();
  });
});

describe("replayToWaitingStep after a parallel post join", () => {
  it("continues a wait that belongs to the post-join branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-post-join-wait-"));

    const branchA = step({ id: "post-wait-branch-a" }).do(() => done({ value: "a" }));
    const branchB = step({ id: "post-wait-branch-b" }).do(() => done({ value: "b" }));
    const approval = step({ id: "post-wait-approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve after the parallel join?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const afterJoin = step({ id: "post-wait-after-join" }).do(
      (input: { readonly branches: Record<string, unknown> }) => {
        expect(Object.keys(input.branches)).toHaveLength(2);
        return approval({});
      },
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "post-wait-workflow",
      start() {
        return parallel([branchA({}), branchB({})]).post(afterJoin);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "post-wait",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected the post-join wait to park the run");
    }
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

    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ approved: true });
  });
});

describe("replayToWaitingStep same-id parallel children", () => {
  it("resolves each branch by persisted branchKey so work-2 receives its own input", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-same-id-parallel-"));
    const observed: string[] = [];
    const work = step({ id: "work" })
      .wait({
        id: "go",
        kind: "input",
        message: "Proceed?",
        output: { ok: "boolean" },
      })
      .do((input: PlainObject) => {
        observed.push(String(input.tag));
        return done({ tag: input.tag, ok: true });
      });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "same-id-parallel-workflow",
      start() {
        return parallel([work({ tag: "one" }), work({ tag: "two" })]);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "same-id-parallel",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected waiting, received ${waiting.status}`);
    }

    const waitStarts = waiting.events.filter((event) => event.type === "wait.started");
    expect(waitStarts).toHaveLength(2);
    for (const waitStart of waitStarts) {
      const artifactPaths = waitStart.payload.artifactPaths as
        | { readonly answerFile?: string }
        | undefined;
      const answerFile = artifactPaths?.answerFile;
      if (answerFile === undefined) {
        throw new Error("expected wait answer file");
      }
      await writeFile(join(waiting.runDir, answerFile), JSON.stringify({ ok: true }), "utf8");
    }

    const continued = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
    });
    expect(continued.status).toBe("success");
    if (continued.status !== "success") {
      throw new Error(continued.failure.message);
    }
    expect([...observed].sort()).toEqual(["one", "two"]);
  });

  it("answers and resumes a colon-containing parallel branch wait", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-colon-branch-wait-"));
    const branchId = "feature:a:b";
    const waitingStep = step({ id: "colon-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve colon branch?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const quickStep = step({ id: "colon-quick" }).do(() => done({ value: "quick" }));
    const WaitingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "colon-wait-workflow",
      outputShape: { value: "string" },
      start() {
        return waitingStep({});
      },
    });
    const QuickWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "colon-quick-workflow",
      outputShape: { value: "string" },
      start() {
        return quickStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "colon-branch-parent-workflow",
      start() {
        return [
          WaitingWorkflow({}, { branchId }),
          QuickWorkflow({}, { branchId: "feature:quick" }),
        ];
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "colon-branch-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("Expected colon branch run to wait.");
    }
    expect(waiting.events.find((event) => event.type === "wait.started")?.payload.branchId).toBe(
      branchId,
    );

    const target = resolveWaitAnswerTarget({
      events: waiting.events,
      waitId: "approval",
      branchId,
    });
    expect(target.status).toBe("found");
    if (target.status !== "found") {
      throw new Error("Expected colon branch wait target.");
    }
    expect(target.branchId).toBe(branchId);
    await writeFile(
      join(waiting.runDir, target.answerFile),
      `${JSON.stringify({ approved: true }, null, 2)}\n`,
      "utf8",
    );

    const continued = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(continued.status).toBe("success");
    if (continued.status !== "success") {
      throw new Error(continued.failure.message);
    }
  });
});

describe("replayToWaitingStep dynamic parallel branch history", () => {
  async function runDynamicBranchWait(): Promise<{
    readonly workflow: Workflow<Record<string, never>, PlainObject>;
    readonly runDir: string;
    readonly events: readonly Event[];
    readonly branchId: string;
  }> {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-dynamic-parallel-wait-"));
    const waitingStep = step({ id: "dynamic-cell-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve dynamic branch wait?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const prepareStep = step({ id: "dynamic-cell-prepare" }).do(() => waitingStep({}));
    const DynamicCellWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "dynamic-cell-workflow",
      start() {
        return prepareStep({});
      },
    });
    const siblingStep = step({ id: "dynamic-sibling" }).do(() => done({ sibling: true }));
    const afterJoin = step({ id: "dynamic-after-join" }).do((input: PlainObject) =>
      done({ joinedKeys: Object.keys((input as { branches?: object }).branches ?? {}).sort() }),
    );
    const starterStep = step({ id: "dynamic-starter" }).do(() =>
      parallel(
        [
          DynamicCellWorkflow({}, { branchId: "dynamic-cell-branch" }),
          siblingStep({}, { branchId: "dynamic-sibling-branch" }),
        ],
        { failurePolicy: "all-settled" },
      ).post(() => afterJoin({})),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "dynamic-parallel-branch-wait-workflow",
      start() {
        return starterStep({});
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "dynamic-parallel-branch-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected dynamic branch wait, received ${waiting.status}`);
    }
    expect(waiting.wait).toMatchObject({
      stepId: "dynamic-cell-wait",
      waitId: "approval",
    });
    return {
      workflow,
      runDir: waiting.runDir,
      events: await readRunEvents(waiting.runDir),
      branchId: "dynamic-cell-branch",
    };
  }

  it("answers and resumes a wait inside a dynamic parallel workflow-invocation branch", async () => {
    const fixture = await runDynamicBranchWait();

    const result = await replayToWaitingStep({
      workflow: fixture.workflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: fixture.branchId,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(`${result.failure.code}: ${result.failure.message}`);
    }
    expect(result.branchId).toBe("dynamic-cell-branch");
    expect(result.resumedStepId).toBe("dynamic-cell-wait");
    expect(result.node.config.id).toBe("dynamic-cell-wait");
    expect(result.wait.waitId).toBe("approval");
  });

  it("keeps continue_target_not_waiting for a missing dynamic branch target", async () => {
    const fixture = await runDynamicBranchWait();

    const result = await replayToWaitingStep({
      workflow: fixture.workflow,
      events: fixture.events,
      runDir: fixture.runDir,
      branchId: "missing-dynamic-branch",
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected missing dynamic branch target to fail");
    }
    expect(result.failure.code).toBe("continue_target_not_waiting");
  });

  it("keeps resume_step_id_drift when the dynamic branch key no longer resolves", async () => {
    const fixture = await runDynamicBranchWait();
    const mutated = fixture.events.map((event) =>
      event.type === "branch.created" && event.payload.branchId === fixture.branchId
        ? { ...event, payload: { ...event.payload, branchKey: "stale-branch-key" } }
        : event,
    );

    const result = await replayToWaitingStep({
      workflow: fixture.workflow,
      events: mutated,
      runDir: fixture.runDir,
      branchId: fixture.branchId,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected stale dynamic branch key to fail");
    }
    expect(result.failure.code).toBe("resume_step_id_drift");
  });
});

describe("replayToWaitingStep invoked-stage waits", () => {
  async function runInvokedStageWaitFixture() {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invoked-stage-wait-"));
    const stageWait = step({ id: "invoked-stage-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve invoked stage wait?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const StageWorkflow = defineWorkflow<{ value: number }, { approved: boolean }>({
      id: "invoked-stage-wait-workflow",
      inputShape: { value: "number" },
      outputShape: { approved: "boolean" },
      start() {
        return stageWait({});
      },
    });
    const boundary = step({ id: "invoked-stage-wait-boundary" }).do((input: { value: number }) =>
      StageWorkflow(input),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "invoked-stage-wait-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };
    const waiting = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invoked-stage-wait",
      cwd,
    });
    expect(waiting.status).toBe("waiting");
    return {
      workflow,
      runDir: waiting.runDir,
      events: await readRunEvents(waiting.runDir),
    };
  }

  it("returns the invocation frame and stage context for a wait inside an invoked stage", async () => {
    const fixture = await runInvokedStageWaitFixture();
    const result = await replayToWaitingStep({
      workflow: fixture.workflow,
      events: fixture.events,
      runDir: fixture.runDir,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(`${result.failure.code}: ${result.failure.message}`);
    }
    expect(result.resumedStepId).toBe("invoked-stage-wait");
    expect(result.invocationFrames).toHaveLength(1);
    expect(result.invocationFrames[0]?.invocationWorkflowId).toBe("invoked-stage-wait-workflow");
    expect(result.workflowContext.workflowId).toBe("invoked-stage-wait-workflow");
    expect(result.branchWorkflowContext).toBeUndefined();
  });

  it("replays a wait in a post-join stage whose workflow has parallel(...).post(...)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invoked-post-join-wait-"));
    const branchA = step({ id: "invoked-post-wait-a" }).do(() => done({ value: "a" }));
    const branchB = step({ id: "invoked-post-wait-b" }).do(() => done({ value: "b" }));
    const joinWait = step({ id: "invoked-post-join-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve post join wait?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const StageWorkflow = defineWorkflow<{ value: number }, { approved: boolean }>({
      id: "invoked-post-join-workflow",
      inputShape: { value: "number" },
      outputShape: { approved: "boolean" },
      start() {
        return parallel<{ approved: boolean }>([branchA({}), branchB({})]).post(() => joinWait({}));
      },
    });
    const boundary = step({ id: "invoked-post-join-boundary" }).do((input: { value: number }) =>
      StageWorkflow(input),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "invoked-post-join-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };
    const waiting = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invoked-post-join-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected waiting, received ${waiting.status}`);
    }
    const events = await readRunEvents(waiting.runDir);
    const result = await replayToWaitingStep({
      workflow,
      events,
      runDir: waiting.runDir,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(`${result.failure.code}: ${result.failure.message}`);
    }
    expect(result.resumedStepId).toBe("invoked-post-join-wait");
    expect(result.workflowContext.workflowId).toBe("invoked-post-join-workflow");
    expect(result.invocationFrames).toHaveLength(1);
  });

  it("returns the stage container context for a branch-scoped wait inside a stage parallel", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invoked-stage-branch-wait-"));
    const waitBranch = step({ id: "invoked-stage-branch-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve stage branch?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "waited" }));
    const quickBranch = step({ id: "invoked-stage-branch-quick" }).do(() =>
      done({ value: "quick" }),
    );
    const StageWorkflow = defineWorkflow<{ value: number }, PlainObject>({
      id: "invoked-stage-branch-workflow",
      inputShape: { value: "number" },
      start() {
        return parallel<PlainObject>([waitBranch({}), quickBranch({})]);
      },
    });
    const boundary = step({ id: "invoked-stage-branch-boundary" }).do((input: { value: number }) =>
      StageWorkflow(input),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "invoked-stage-branch-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };
    const waiting = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invoked-stage-branch-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected waiting, received ${waiting.status}`);
    }
    const events = await readRunEvents(waiting.runDir);
    const waitStart = events.find((event) => event.type === "wait.started");
    const branchId = waitStart?.payload.branchId;
    expect(typeof branchId).toBe("string");
    if (typeof branchId !== "string") {
      throw new Error("expected wait branch identity");
    }
    const result = await replayToWaitingStep({
      workflow,
      events,
      runDir: waiting.runDir,
      branchId,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(`${result.failure.code}: ${result.failure.message}`);
    }
    expect(result.resumedStepId).toBe("invoked-stage-branch-wait");
    expect(result.branchWorkflowContext?.workflowId).toBe("invoked-stage-branch-workflow");
  });
});
