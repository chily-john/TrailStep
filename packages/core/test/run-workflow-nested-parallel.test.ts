import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { done, parallel, step, type Workflow } from "../src/api/authoring.js";
import { runWorkflow } from "../src/index.js";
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
});
