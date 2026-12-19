import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { defineWorkflow, done, parallel, step, type Workflow } from "../src/api/authoring.js";
import { requestCancellation, runWorkflow } from "../src/index.js";
import { readRunEvents } from "../src/internal/run-store/artifacts/artifacts.js";
import { deriveRunState } from "../src/internal/run-store/run-state/run-state.js";
import type { PlainObject } from "../src/json/json.js";

async function readDerivedRunState(runDir: string) {
  return deriveRunState(await readRunEvents(runDir));
}

function nestedParallelWorkflow(options: { readonly withPost?: boolean } = {}): {
  readonly workflow: Workflow<Record<string, never>, PlainObject>;
  readonly runs: { root: number; waiting: number; quick: number };
} {
  const runs = { root: 0, waiting: 0, quick: 0 };
  const waiting = step({ id: "nested-waiting" })
    .wait({
      id: "approval",
      kind: "input",
      message: "Approve nested branch?",
      output: { approved: "boolean" },
    })
    .do((input: PlainObject) => {
      runs.waiting += 1;
      const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
      return done({ approved: waits?.approval?.approved === true });
    });
  const quick = step({ id: "nested-quick" }).do(() => {
    runs.quick += 1;
    return done({ quick: true });
  });
  const root = step({ id: "nested-root" }).do(() => {
    runs.root += 1;
    const branches = parallel([waiting({}), quick({})]);
    if (options.withPost !== true) {
      return branches;
    }
    return branches.post(({ branches: settled }) =>
      step({ id: "nested-post" }).do(() =>
        done({ joined: Object.keys(settled as Record<string, unknown>) }),
      )({}),
    );
  });
  return {
    runs,
    workflow: {
      id: options.withPost === true ? "nested-parallel-post-workflow" : "nested-parallel-workflow",
      start(input) {
        return root(input);
      },
    },
  };
}

async function writeNestedApproval(runDir: string, answerFile: string): Promise<void> {
  await writeFile(join(runDir, answerFile), `${JSON.stringify({ approved: true })}\n`, "utf8");
}

describe("nested do-parallel recoverability", () => {
  it("continues a waiting step inside a do-returned parallel", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-nested-parallel-continue-"));
    const { workflow, runs } = nestedParallelWorkflow();

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-parallel-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected nested waiting branch to park");
    }
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
    expect(runs.waiting).toBe(1);
    expect(runs.quick).toBe(1);
    const state = await readDerivedRunState(waiting.runDir);
    expect(state.branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          latestStepId: "nested-waiting",
          status: "done",
          output: { approved: true },
        }),
      ]),
    );
  });

  it("retries a failed step inside a do-returned parallel", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-nested-parallel-retry-"));
    let shouldFail = true;
    let failingRuns = 0;
    const failing = step({ id: "nested-failing" }).do(() => {
      failingRuns += 1;
      if (shouldFail) {
        throw new Error("nested branch failed");
      }
      return done({ recovered: true });
    });
    const quick = step({ id: "nested-retry-quick" }).do(() => done({ quick: true }));
    const root = step({ id: "nested-retry-root" }).do(() => parallel([failing({}), quick({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "nested-parallel-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-parallel-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");
    expect(failingRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(failingRuns).toBe(2);
    const state = await readDerivedRunState(failed.runDir);
    expect(state.branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          latestStepId: "nested-failing",
          status: "done",
          output: { recovered: true },
        }),
        expect.objectContaining({
          latestStepId: "nested-retry-quick",
          status: "done",
          output: { quick: true },
        }),
      ]),
    );
  });

  it("continues a wait in a post-join branch created by a do-returned parallel", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-nested-parallel-post-wait-"));
    const branchA = step({ id: "nested-post-wait-a" }).do(() => done({ value: "a" }));
    const branchB = step({ id: "nested-post-wait-b" }).do(() => done({ value: "b" }));
    const approval = step({ id: "nested-post-wait-approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve nested post join?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const root = step({ id: "nested-post-wait-root" }).do(() => {
      return parallel([branchA({}), branchB({})]).post(({ branches }) =>
        step({ id: "nested-post-wait-join" }).do(() => approval({}))({
          branches: Object.keys(branches as Record<string, unknown>),
        }),
      );
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "nested-parallel-post-wait-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-parallel-post-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected nested post-join branch to park");
    }
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
  });

  it("reports an explicit unsupported error for a nested .post wait retry rather than branch-not-found", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-nested-parallel-post-retry-guard-"));
    const { workflow, runs } = nestedParallelWorkflow({ withPost: true });

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-parallel-post-retry-guard",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected nested .post waiting branch to park");
    }
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);
    const folded = await readDerivedRunState(waiting.runDir);
    expect(folded.branches.some((branch) => branch.pendingPostJoin === true)).toBe(true);

    const retried = await runWorkflow({
      workflow,
      retry: { runDir: waiting.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("expected nested .post wait retry to be refused explicitly");
    }
    expect(retried.failure.code).toBe("retry_parallel_post_join_unsupported");
    expect(runs.waiting).toBe(0);
  });

  it("reports an explicit unsupported error for a nested .post wait continue rather than drift", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-nested-parallel-post-guard-"));
    const { workflow, runs } = nestedParallelWorkflow({ withPost: true });

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-parallel-post-guard",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected nested .post waiting branch to park");
    }
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(resumed.status).toBe("failure");
    if (resumed.status !== "failure") {
      throw new Error("expected nested .post wait continue to be refused explicitly");
    }
    expect(resumed.failure.code).toBe("retry_parallel_post_join_unsupported");
    expect(runs.waiting).toBe(0);
  });

  it("continues and retries a waiting leaf two do-parallel levels deep", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-depth2-continue-"));
    let leafRuns = 0;
    const waitingLeaf = step({ id: "depth2-leaf" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve depth-2 leaf?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        leafRuns += 1;
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const quick = step({ id: "depth2-quick" }).do(() => done({ quick: true }));
    const mid = step({ id: "depth2-mid" }).do(() => parallel([waitingLeaf({}), quick({})]));
    const sibling = step({ id: "depth2-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "depth2-root" }).do(() => parallel([mid({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "depth2-nested-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "depth2-nested-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected depth-2 waiting leaf to park");
    }
    expect(leafRuns).toBe(0);
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
    expect(leafRuns).toBe(1);
    expect(resumed.output).toEqual({ approved: true });
  });

  it("retries a failed leaf two do-parallel levels deep", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-depth2-retry-"));
    let shouldFail = true;
    let leafRuns = 0;
    const failingLeaf = step({ id: "depth2-retry-leaf" }).do(() => {
      leafRuns += 1;
      if (shouldFail) {
        throw new Error("depth-2 leaf failed");
      }
      return done({ recovered: true });
    });
    const quick = step({ id: "depth2-retry-quick" }).do(() => done({ quick: true }));
    const mid = step({ id: "depth2-retry-mid" }).do(() => parallel([failingLeaf({}), quick({})]));
    const sibling = step({ id: "depth2-retry-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "depth2-retry-root" }).do(() => parallel([mid({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "depth2-nested-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "depth2-nested-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");
    expect(leafRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(leafRuns).toBe(2);
    expect(retried.output).toEqual({ recovered: true });
  });

  it("continues a waiting leaf three do-parallel levels deep", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-depth3-continue-"));
    let leafRuns = 0;
    const waitingLeaf = step({ id: "depth3-leaf" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve depth-3 leaf?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        leafRuns += 1;
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const leafQuick = step({ id: "depth3-quick" }).do(() => done({ quick: true }));
    const inner = step({ id: "depth3-mid" }).do(() => parallel([waitingLeaf({}), leafQuick({})]));
    const innerSibling = step({ id: "depth3-mid-sibling" }).do(() => done({ innerSibling: true }));
    const middle = step({ id: "depth3-outer" }).do(() => parallel([inner({}), innerSibling({})]));
    const outerSibling = step({ id: "depth3-outer-sibling" }).do(() =>
      done({ outerSibling: true }),
    );
    const root = step({ id: "depth3-root" }).do(() => parallel([middle({}), outerSibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "depth3-nested-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "depth3-nested-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected depth-3 waiting leaf to park");
    }
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
    expect(leafRuns).toBe(1);
    expect(resumed.output).toEqual({ approved: true });
  });

  it("retries a failed leaf three do-parallel levels deep", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-depth3-retry-"));
    let shouldFail = true;
    let leafRuns = 0;
    const failingLeaf = step({ id: "depth3-retry-leaf" }).do(() => {
      leafRuns += 1;
      if (shouldFail) {
        throw new Error("depth-3 leaf failed");
      }
      return done({ recovered: true });
    });
    const leafQuick = step({ id: "depth3-retry-quick" }).do(() => done({ quick: true }));
    const inner = step({ id: "depth3-retry-mid" }).do(() =>
      parallel([failingLeaf({}), leafQuick({})]),
    );
    const innerSibling = step({ id: "depth3-retry-mid-sibling" }).do(() =>
      done({ innerSibling: true }),
    );
    const middle = step({ id: "depth3-retry-outer" }).do(() =>
      parallel([inner({}), innerSibling({})]),
    );
    const outerSibling = step({ id: "depth3-retry-outer-sibling" }).do(() =>
      done({ outerSibling: true }),
    );
    const root = step({ id: "depth3-retry-root" }).do(() =>
      parallel([middle({}), outerSibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "depth3-nested-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "depth3-nested-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");
    expect(leafRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(leafRuns).toBe(2);
    expect(retried.output).toEqual({ recovered: true });
  });

  it("continues a wait in a depth-2 branch post join", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-depth2-post-wait-"));
    const approval = step({ id: "depth2-post-approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve depth-2 post join?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const branchA = step({ id: "depth2-post-a" }).do(() => done({ a: true }));
    const branchB = step({ id: "depth2-post-b" }).do(() => done({ b: true }));
    const mid = step({ id: "depth2-post-mid" }).do(() =>
      parallel([branchA({}), branchB({})]).post(({ branches }) =>
        step({ id: "depth2-post-join" }).do(() => approval({}))({
          branches: Object.keys(branches as Record<string, unknown>),
        }),
      ),
    );
    const sibling = step({ id: "depth2-post-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "depth2-post-root" }).do(() => parallel([mid({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "depth2-nested-post-wait-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "depth2-nested-post-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected depth-2 post-join wait to park");
    }
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
  });

  it("refuses direct-split workflow invocation branch continue explicitly", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-continue-"));
    let leafRuns = 0;
    const waitingLeaf = step({ id: "direct-split-leaf" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve direct-split leaf?",
        output: { approved: "boolean" },
      })
      .do(() => {
        leafRuns += 1;
        return done({ approved: true });
      });
    const quick = step({ id: "direct-split-quick" }).do(() => done({ quick: true }));
    const invoked = defineWorkflow({
      id: "invoked-direct-parallel",
      start: () => parallel([waitingLeaf({}), quick({})]),
    });
    const sibling = step({ id: "direct-split-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "direct-split-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-invocation-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected direct-split waiting leaf to park");
    }
    expect(leafRuns).toBe(0);
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("failure");
    if (resumed.status !== "failure") {
      throw new Error("expected direct-split continue to be refused explicitly");
    }
    expect(resumed.failure.code).toBe("resume_nested_branch_unsupported");
    expect(leafRuns).toBe(0);
  });

  it("refuses direct-split workflow invocation branch retry explicitly", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-retry-"));
    let shouldFail = true;
    let leafRuns = 0;
    const failingLeaf = step({ id: "direct-split-retry-leaf" }).do(() => {
      leafRuns += 1;
      if (shouldFail) {
        throw new Error("direct-split leaf failed");
      }
      return done({ recovered: true });
    });
    const quick = step({ id: "direct-split-retry-quick" }).do(() => done({ quick: true }));
    const invoked = defineWorkflow({
      id: "invoked-direct-parallel-retry",
      start: () => parallel([failingLeaf({}), quick({})]),
    });
    const sibling = step({ id: "direct-split-retry-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "direct-split-retry-root" }).do(() =>
      parallel([invoked({}), sibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-invocation-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");
    expect(leafRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("expected direct-split retry to be refused explicitly");
    }
    expect(retried.failure.code).toBe("resume_nested_branch_unsupported");
    expect(leafRuns).toBe(1);
  });

  it("refuses step-split workflow invocation branch continue explicitly", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-split-continue-"));
    let leafRuns = 0;
    const waitingLeaf = step({ id: "step-split-leaf" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve step-split leaf?",
        output: { approved: "boolean" },
      })
      .do(() => {
        leafRuns += 1;
        return done({ approved: true });
      });
    const quick = step({ id: "step-split-quick" }).do(() => done({ quick: true }));
    const invoked = defineWorkflow({
      id: "invoked-step-parallel",
      start: () =>
        step({ id: "step-split-inner" }).do(() => parallel([waitingLeaf({}), quick({})]))({}),
    });
    const sibling = step({ id: "step-split-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "step-split-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-split-invocation-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "step-split-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected step-split waiting leaf to park");
    }
    expect(leafRuns).toBe(0);
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("failure");
    if (resumed.status !== "failure") {
      throw new Error("expected step-split continue to be refused explicitly");
    }
    expect(resumed.failure.code).toBe("resume_nested_branch_unsupported");
    expect(leafRuns).toBe(0);
  });

  it("refuses step-split workflow invocation branch retry explicitly", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-split-retry-"));
    let shouldFail = true;
    let leafRuns = 0;
    const failingLeaf = step({ id: "step-split-retry-leaf" }).do(() => {
      leafRuns += 1;
      if (shouldFail) {
        throw new Error("step-split leaf failed");
      }
      return done({ recovered: true });
    });
    const quick = step({ id: "step-split-retry-quick" }).do(() => done({ quick: true }));
    const invoked = defineWorkflow({
      id: "invoked-step-parallel-retry",
      start: () =>
        step({ id: "step-split-retry-inner" }).do(() => parallel([failingLeaf({}), quick({})]))({}),
    });
    const sibling = step({ id: "step-split-retry-sibling" }).do(() => done({ sibling: true }));
    const root = step({ id: "step-split-retry-root" }).do(() =>
      parallel([invoked({}), sibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-split-invocation-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "step-split-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");
    expect(leafRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("expected step-split retry to be refused explicitly");
    }
    expect(retried.failure.code).toBe("resume_nested_branch_unsupported");
    expect(leafRuns).toBe(1);
  });

  it("retries a failing sibling after a completed direct-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-sibling-retry-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibRuns = 0;
    let shouldFail = true;
    let releaseSibling: (() => void) | undefined;
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    const releaseWhenInvocationComplete = (): void => {
      if (doneRuns === 1 && quickRuns === 1) {
        releaseSibling?.();
      }
    };
    const doneLeaf = step({ id: "direct-split-sib-done" }).do(() => {
      doneRuns += 1;
      releaseWhenInvocationComplete();
      return done({ done: true });
    });
    const quickLeaf = step({ id: "direct-split-sib-quick" }).do(() => {
      quickRuns += 1;
      releaseWhenInvocationComplete();
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-direct-sibling-parallel",
      start: () => parallel([doneLeaf({}), quickLeaf({})]),
    });
    const sibling = step({ id: "direct-split-sib-sibling" }).do(async () => {
      sibRuns += 1;
      await siblingGate;
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (shouldFail) {
        throw new Error("sibling failed");
      }
      return done({ sib: true });
    });
    const root = step({ id: "direct-split-sib-root" }).do(() =>
      parallel([invoked({}), sibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-sibling-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-sibling-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(failed.status).toBe("failure");
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(retried.output).toEqual({ sib: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(2);
  });

  it("continues a waiting sibling after a completed direct-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-sibling-continue-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibRuns = 0;
    const doneLeaf = step({ id: "direct-split-wait-done" }).do(() => {
      doneRuns += 1;
      return done({ done: true });
    });
    const quickLeaf = step({ id: "direct-split-wait-quick" }).do(() => {
      quickRuns += 1;
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-direct-wait-parallel",
      start: () => parallel([doneLeaf({}), quickLeaf({})]),
    });
    const sibling = step({ id: "direct-split-wait-sibling" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve sibling?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        sibRuns += 1;
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ sib: waits?.approval?.approved === true });
      });
    const root = step({ id: "direct-split-wait-root" }).do(() =>
      parallel([invoked({}), sibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-sibling-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-sibling-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected sibling wait to park");
    }
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(0);
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
    expect(resumed.output).toEqual({ sib: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(1);
  });

  it("retries a failing sibling after a completed step-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-split-sibling-retry-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibRuns = 0;
    let shouldFail = true;
    let releaseSibling: (() => void) | undefined;
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    const releaseWhenInvocationComplete = (): void => {
      if (doneRuns === 1 && quickRuns === 1) {
        releaseSibling?.();
      }
    };
    const doneLeaf = step({ id: "step-split-sib-done" }).do(() => {
      doneRuns += 1;
      releaseWhenInvocationComplete();
      return done({ done: true });
    });
    const quickLeaf = step({ id: "step-split-sib-quick" }).do(() => {
      quickRuns += 1;
      releaseWhenInvocationComplete();
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-step-sibling-parallel",
      start: () =>
        step({ id: "step-split-sib-inner" }).do(() => parallel([doneLeaf({}), quickLeaf({})]))({}),
    });
    const sibling = step({ id: "step-split-sib-sibling" }).do(async () => {
      sibRuns += 1;
      await siblingGate;
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (shouldFail) {
        throw new Error("sibling failed");
      }
      return done({ sib: true });
    });
    const root = step({ id: "step-split-sib-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-split-sibling-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "step-split-sibling-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(failed.status).toBe("failure");
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(retried.output).toEqual({ sib: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(2);
  });

  it("continues a waiting sibling after a completed step-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-split-sibling-continue-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibRuns = 0;
    const doneLeaf = step({ id: "step-split-wait-done" }).do(() => {
      doneRuns += 1;
      return done({ done: true });
    });
    const quickLeaf = step({ id: "step-split-wait-quick" }).do(() => {
      quickRuns += 1;
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-step-wait-parallel",
      start: () =>
        step({ id: "step-split-wait-inner" }).do(() => parallel([doneLeaf({}), quickLeaf({})]))({}),
    });
    const sibling = step({ id: "step-split-wait-sibling" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve sibling?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        sibRuns += 1;
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ sib: waits?.approval?.approved === true });
      });
    const root = step({ id: "step-split-wait-root" }).do(() =>
      parallel([invoked({}), sibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-split-sibling-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "step-split-sibling-continue",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected sibling wait to park");
    }
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(0);
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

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
    expect(resumed.output).toEqual({ sib: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(1);
  });

  it("retries a duplicate-step-id failing sibling after a completed direct-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-dup-sibling-retry-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibRuns = 0;
    let shouldFail = true;
    let releaseSibling: (() => void) | undefined;
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    const releaseWhenInvocationComplete = (): void => {
      if (doneRuns === 1 && quickRuns === 1) {
        releaseSibling?.();
      }
    };
    const doneLeaf = step({ id: "shared" }).do(() => {
      doneRuns += 1;
      releaseWhenInvocationComplete();
      return done({ done: true });
    });
    const quickLeaf = step({ id: "dup-dir-quick" }).do(() => {
      quickRuns += 1;
      releaseWhenInvocationComplete();
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-direct-dup-sibling-parallel",
      start: () => parallel([doneLeaf({}), quickLeaf({})]),
    });
    const sibling = step({ id: "shared" }).do(async () => {
      sibRuns += 1;
      await siblingGate;
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (shouldFail) {
        throw new Error("sibling failed");
      }
      return done({ sib: true });
    });
    const root = step({ id: "dup-dir-sib-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-dup-sibling-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-dup-sibling-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(failed.status).toBe("failure");
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(1);
    const failureEvents = (await readRunEvents(failed.runDir)).filter(
      (event) => event.type === "step.failed" && event.stepId === "shared",
    );
    expect(failureEvents).toHaveLength(1);
    expect(typeof failureEvents[0]?.payload.branchId).toBe("string");

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(retried.output).toEqual({ sib: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(2);
  });

  it("retries a duplicate-step-id failing sibling after a completed step-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-split-dup-sibling-retry-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibRuns = 0;
    let shouldFail = true;
    let releaseSibling: (() => void) | undefined;
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    const releaseWhenInvocationComplete = (): void => {
      if (doneRuns === 1 && quickRuns === 1) {
        releaseSibling?.();
      }
    };
    const doneLeaf = step({ id: "shared" }).do(() => {
      doneRuns += 1;
      releaseWhenInvocationComplete();
      return done({ done: true });
    });
    const quickLeaf = step({ id: "dup-step-quick" }).do(() => {
      quickRuns += 1;
      releaseWhenInvocationComplete();
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-step-dup-sibling-parallel",
      start: () =>
        step({ id: "dup-step-inner" }).do(() => parallel([doneLeaf({}), quickLeaf({})]))({}),
    });
    const sibling = step({ id: "shared" }).do(async () => {
      sibRuns += 1;
      await siblingGate;
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (shouldFail) {
        throw new Error("sibling failed");
      }
      return done({ sib: true });
    });
    const root = step({ id: "dup-step-sib-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-split-dup-sibling-retry-workflow",
      start(input) {
        return root(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "step-split-dup-sibling-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(failed.status).toBe("failure");
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(retried.output).toEqual({ sib: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibRuns).toBe(2);
  });

  it("refuses a duplicate-step-id waiting target inside a direct-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-dup-target-continue-"));
    let leafRuns = 0;
    let sibRuns = 0;
    const waitingLeaf = step({ id: "shared" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve duplicate-id leaf?",
        output: { approved: "boolean" },
      })
      .do(() => {
        leafRuns += 1;
        return done({ approved: true });
      });
    const quick = step({ id: "dup-wait-quick" }).do(() => done({ quick: true }));
    const invoked = defineWorkflow({
      id: "invoked-direct-dup-target-parallel",
      start: () => parallel([waitingLeaf({}), quick({})]),
    });
    const sibling = step({ id: "shared" }).do(async () => {
      sibRuns += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return done({ sib: true });
    });
    const root = step({ id: "dup-wait-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-dup-target-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-dup-target-continue",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected duplicate-id waiting leaf to park");
    }
    expect(leafRuns).toBe(0);
    expect(sibRuns).toBe(1);
    await writeNestedApproval(waiting.runDir, waiting.wait.artifactPaths.answerFile);

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("failure");
    if (resumed.status !== "failure") {
      throw new Error("expected duplicate-id nested target continue to be refused explicitly");
    }
    expect(resumed.failure.code).toBe("resume_nested_branch_unsupported");
    expect(leafRuns).toBe(0);
    expect(sibRuns).toBe(1);
  });

  it("refuses multiple nested waiting branch continue explicitly instead of partial success", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-nested-multi-wait-"));
    let aRuns = 0;
    let bRuns = 0;
    const leafA = step({ id: "multi-wait-a" })
      .wait({
        id: "approve-a",
        kind: "input",
        message: "Approve branch A?",
        output: { approved: "boolean" },
      })
      .do(() => {
        aRuns += 1;
        return done({ id: "multi-wait-a", approved: true });
      });
    const quickA = step({ id: "multi-wait-qa" }).do(() => done({ quick: "a" }));
    const leafB = step({ id: "multi-wait-b" })
      .wait({
        id: "approve-b",
        kind: "input",
        message: "Approve branch B?",
        output: { approved: "boolean" },
      })
      .do(() => {
        bRuns += 1;
        return done({ id: "multi-wait-b", approved: true });
      });
    const quickB = step({ id: "multi-wait-qb" }).do(() => done({ quick: "b" }));
    const midA = step({ id: "multi-wait-mid-a" }).do(() => parallel([leafA({}), quickA({})]));
    const midB = step({ id: "multi-wait-mid-b" }).do(() => parallel([leafB({}), quickB({})]));
    const root = step({ id: "multi-wait-root" }).do(() => parallel([midA({}), midB({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "nested-multi-wait-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-multi-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected both nested waiting leaves to park");
    }
    const state = await readDerivedRunState(waiting.runDir);
    const waitingBranches = state.branches.filter((branch) => branch.status === "waiting");
    expect(waitingBranches).toHaveLength(2);
    for (const branch of waitingBranches) {
      const answerFile = branch.wait?.artifactPaths.answerFile;
      if (answerFile === undefined) {
        throw new Error(`expected waiting branch ${branch.branchId} to record answer paths`);
      }
      await writeNestedApproval(waiting.runDir, answerFile);
    }

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("failure");
    if (resumed.status !== "failure") {
      throw new Error("expected multiple nested waiting branches to be refused explicitly");
    }
    expect(resumed.failure.code).toBe("resume_nested_branch_unsupported");
    expect(aRuns).toBe(0);
    expect(bRuns).toBe(0);
  });

  it("continues a retried cancelled duplicate-id sibling after a completed direct-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-direct-split-dup-cancel-retry-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibDoRuns = 0;
    const doneLeaf = step({ id: "shared" }).do(() => {
      doneRuns += 1;
      return done({ done: true });
    });
    const quickLeaf = step({ id: "dup-cancel-quick" }).do(() => {
      quickRuns += 1;
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-cancel-dup-1",
      start: () => parallel([doneLeaf({}), quickLeaf({})]),
    });
    const sibling = step({ id: "shared" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve duplicate-id sibling?",
        output: { approved: "boolean" },
      })
      .do(() => {
        sibDoRuns += 1;
        return done({ approved: true });
      });
    const root = step({ id: "dup-cancel-root" }).do(() => parallel([invoked({}), sibling({})]));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "direct-split-dup-cancel-retry-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "direct-split-dup-cancel-retry-continue",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected duplicate-id sibling wait to park");
    }
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibDoRuns).toBe(0);
    const state = await readDerivedRunState(waiting.runDir);
    const waitingBranch = state.branches.find((branch) => branch.status === "waiting");
    expect(waitingBranch?.latestStepId).toBe("shared");
    const waitingBranchId = waitingBranch?.branchId;
    if (waitingBranchId === undefined) {
      throw new Error("expected waiting sibling branch to record a branchId");
    }

    const cancellation = await requestCancellation(waiting.runDir, "cancel duplicate-id sibling");
    expect(cancellation.status).toBe("requested");

    const retried = await runWorkflow({
      workflow,
      retry: { runDir: waiting.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("waiting");
    if (retried.status !== "waiting") {
      throw new Error(
        `expected retried duplicate-id sibling to park waiting: ${retried.status === "failure" ? `${retried.failure.code}: ${retried.failure.message}` : retried.status}`,
      );
    }
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibDoRuns).toBe(0);

    await writeNestedApproval(retried.runDir, retried.wait.artifactPaths.answerFile);

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: retried.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ approved: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibDoRuns).toBe(1);

    const retriedEvents = await readRunEvents(waiting.runDir);
    const freshStart = retriedEvents
      .filter((event) => event.type === "step.started" && event.stepId === "shared")
      .at(-1);
    expect(freshStart?.payload.branchId).toBe(waitingBranchId);
    const freshWait = retriedEvents
      .filter((event) => event.type === "wait.started" && event.stepId === "shared")
      .at(-1);
    expect(freshWait?.payload.branchId).toBe(waitingBranchId);
  });

  it("continues a retried cancelled duplicate-id sibling after a completed step-split invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-split-dup-cancel-retry-"));
    let doneRuns = 0;
    let quickRuns = 0;
    let sibDoRuns = 0;
    const doneLeaf = step({ id: "shared" }).do(() => {
      doneRuns += 1;
      return done({ done: true });
    });
    const quickLeaf = step({ id: "dup-step-cancel-quick" }).do(() => {
      quickRuns += 1;
      return done({ quick: true });
    });
    const invoked = defineWorkflow({
      id: "invoked-step-cancel-dup-1",
      start: () =>
        step({ id: "dup-step-cancel-inner" }).do(() => parallel([doneLeaf({}), quickLeaf({})]))({}),
    });
    const sibling = step({ id: "shared" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve duplicate-id step-split sibling?",
        output: { approved: "boolean" },
      })
      .do(() => {
        sibDoRuns += 1;
        return done({ approved: true });
      });
    const root = step({ id: "dup-step-cancel-root" }).do(() =>
      parallel([invoked({}), sibling({})]),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-split-dup-cancel-retry-continue-workflow",
      start(input) {
        return root(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "step-split-dup-cancel-retry-continue",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected duplicate-id step-split sibling wait to park");
    }
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibDoRuns).toBe(0);
    const state = await readDerivedRunState(waiting.runDir);
    const waitingBranch = state.branches.find((branch) => branch.status === "waiting");
    const waitingBranchId = waitingBranch?.branchId;
    if (waitingBranchId === undefined) {
      throw new Error("expected waiting step-split sibling branch to record a branchId");
    }

    const cancellation = await requestCancellation(waiting.runDir, "cancel step-split sibling");
    expect(cancellation.status).toBe("requested");

    const retried = await runWorkflow({
      workflow,
      retry: { runDir: waiting.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(retried.status).toBe("waiting");
    if (retried.status !== "waiting") {
      throw new Error(
        `expected retried step-split sibling to park waiting: ${retried.status === "failure" ? `${retried.failure.code}: ${retried.failure.message}` : retried.status}`,
      );
    }
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibDoRuns).toBe(0);

    await writeNestedApproval(retried.runDir, retried.wait.artifactPaths.answerFile);

    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: retried.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ approved: true });
    expect(doneRuns).toBe(1);
    expect(quickRuns).toBe(1);
    expect(sibDoRuns).toBe(1);

    const retriedEvents = await readRunEvents(waiting.runDir);
    const freshWait = retriedEvents
      .filter((event) => event.type === "wait.started" && event.stepId === "shared")
      .at(-1);
    expect(freshWait?.payload.branchId).toBe(waitingBranchId);
  });
});
