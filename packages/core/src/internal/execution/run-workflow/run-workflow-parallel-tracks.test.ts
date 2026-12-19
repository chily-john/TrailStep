import { mkdir, mkdtemp, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  absoluteDone,
  absoluteFail,
  defineWorkflow,
  done,
  type Event,
  fail,
  globalState,
  parallel,
  promptTemplate,
  state,
  step,
  type Workflow,
} from "../../../api/authoring.js";
import * as Core from "../../../index.js";
import {
  type PlainObject,
  parseTrailStepConfig,
  runWorkflow,
  TrailStepFailureError,
  type WorkingAgentProcessRequest,
} from "../../../index.js";
import {
  readDerivedBranch,
  readDerivedRunState,
  readDerivedTrack,
} from "./run-workflow.test-support.js";

function readJsonObject(path: string): Promise<Record<string, unknown>> {
  return readFile(path, "utf8").then((contents) => JSON.parse(contents) as Record<string, unknown>);
}

async function readJsonLines(path: string): Promise<readonly Record<string, unknown>[]> {
  const contents = await readFile(path, "utf8");
  return contents
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function createDeferred(): Deferred {
  let resolvePromise: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: resolvePromise,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolves with the promise's value, or with `"timed out"` when it does not settle in time.
 * Used to prove the scheduler cannot hang after a thrown branch instead of hanging the suite.
 */
async function settleWithin<T>(promise: Promise<T>, ms: number): Promise<T | "timed out"> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timed out">((resolve) => {
    timeoutId = setTimeout(() => resolve("timed out"), ms);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}

function expectDefinedValue<T>(value: T | undefined): T {
  expect(value).toBeDefined();
  if (value === undefined) {
    throw new Error("Expected value to be defined.");
  }
  return value;
}

function resolveStartedGate(
  starts: readonly string[],
  gates: ReadonlyMap<string, Deferred>,
  index: number,
): void {
  gates.get(expectDefinedValue(starts[index]))?.resolve();
}

/** Latest `wait.started` event for a branch, for answer-file and resumed-source lookups. */
function latestWaitStartedForBranch(events: readonly Event[], branchId: string): Event | undefined {
  return events
    .filter((event) => event.type === "wait.started" && event.payload.branchId === branchId)
    .at(-1);
}

describe("runWorkflow parallel tracks", () => {
  it("executes a workflow invocation on the same branch without creating a branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-same-branch-"));
    const branchIds: string[] = [];

    const childStep = step({ id: "child-step" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );
    const ChildWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "same-branch-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return childStep(input);
      },
    });
    const parentStep = step({ id: "parent-step" }).do((input: { value: number }) =>
      ChildWorkflow({ value: input.value }),
    );
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "same-branch-parent-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return parentStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 41 },
      runName: "invocation-same-branch",
      cwd,
      eventSink(event) {
        if (event.type === "step.started") {
          branchIds.push(String(event.payload.branchId));
        }
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ value: 42 });
    expect(branchIds).toEqual(["root", "root"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({ splitOccurred: false, branches: ["root"] });
    const rootBranch = await readDerivedBranch(result.runDir, "root");
    expect(rootBranch).toMatchObject({ branchId: "root", status: "done", output: { value: 42 } });
  });

  it("routes invocation post on the same branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-ondone-same-branch-"));
    const observedOutputs: PlainObject[] = [];
    const branchIds: string[] = [];

    const childStep = step({ id: "child-on-done-step" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );
    const followUpStep = step({ id: "follow-up-on-done-step" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );
    const ChildWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "on-done-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return childStep(input);
      },
    });
    const parentStep = step({ id: "parent-on-done-step" }).do((input: { value: number }) =>
      ChildWorkflow(input).post((output) => {
        observedOutputs.push(output);
        return followUpStep(output);
      }),
    );
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "on-done-parent-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return parentStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 40 },
      runName: "invocation-on-done-same-branch",
      cwd,
      eventSink(event) {
        if (event.type === "step.started") {
          branchIds.push(String(event.payload.branchId));
        }
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(observedOutputs).toEqual([{ value: 41 }]);
    expect(result.output).toEqual({ value: 42 });
    expect(branchIds).toEqual(["root", "root", "root"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({ splitOccurred: false, branches: ["root"] });
    const branchDirEntries = await readdir(join(result.runDir, "branches")).catch(() => []);
    expect(
      branchDirEntries.filter((entry) => entry.endsWith(".json") && !entry.endsWith(".state.json")),
    ).toEqual([]);
    const rootBranch = await readDerivedBranch(result.runDir, "root");
    expect(rootBranch).toMatchObject({
      branchId: "root",
      status: "done",
      output: { value: 42 },
      latestStepIndex: 3,
    });
  });

  it("runs workflow invocation post after invoked workflow parallel branches join", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-post-child-parallel-"));
    const observed: string[] = [];

    const branchStep = step({ id: "child-parallel-post-branch" }).do(
      (input: { readonly branch: string; readonly value: number }) => {
        observed.push(input.branch);
        return done({ value: input.value });
      },
    );
    const childFinalizeStep = step({ id: "child-parallel-post-finalize" }).do(
      (input: {
        readonly status: string;
        readonly branches: Record<string, { readonly value: number }>;
      }) => {
        observed.push(`child-post:${Object.keys(input.branches).length}`);
        return done({
          total: Object.values(input.branches).reduce((sum, output) => sum + output.value, 0),
        });
      },
    );
    const parentFinalizeStep = step({ id: "parent-post-after-child-parallel-post" }).do(
      (input: { readonly total: number }) => {
        observed.push(`parent-post:${input.total}`);
        return done({ doubled: input.total * 2 });
      },
    );
    const ChildWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "child-parallel-post-child-workflow",
      start() {
        return parallel<{ readonly status: string; readonly branches: PlainObject }>([
          branchStep({ branch: "a", value: 2 }),
          branchStep({ branch: "b", value: 3 }),
        ]).post((output) =>
          childFinalizeStep(
            output as {
              readonly status: string;
              readonly branches: Record<string, { value: number }>;
            },
          ),
        );
      },
    });
    const parentStep = step({ id: "child-parallel-post-parent-step" }).do(() =>
      ChildWorkflow({}).post((output) => parentFinalizeStep(output as { readonly total: number })),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "child-parallel-post-parent-workflow",
      start() {
        return parentStep();
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "invocation-post-child-parallel",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ doubled: 10 });
    expect(observed).toEqual(expect.arrayContaining(["a", "b", "child-post:2", "parent-post:5"]));
  });

  it("preserves parent invocation post when a nested child parallel post joins", async () => {
    const cwd = await mkdtemp(
      join(tmpdir(), "trailstep-core-nested-invocation-post-child-parallel-"),
    );
    const observed: string[] = [];

    const branchStep = step({ id: "nested-child-parallel-branch" }).do(
      (input: { readonly value: number }) => done({ value: input.value }),
    );
    const childPostStep = step({ id: "nested-child-post" }).do(
      (input: {
        readonly status: string;
        readonly branches: Record<string, { value: number }>;
      }) => {
        observed.push("child-post");
        return done({
          total: Object.values(input.branches).reduce((sum, item) => sum + item.value, 0),
        });
      },
    );
    const parentPostStep = step({ id: "nested-parent-post" }).do(
      (input: { readonly total: number }) => {
        observed.push("parent-post");
        return done({ total: input.total + 1 });
      },
    );
    const ChildWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "nested-post-child-workflow",
      start() {
        return parallel<{ readonly status: string; readonly branches: PlainObject }>([
          branchStep({ value: 2 }),
          branchStep({ value: 3 }),
        ]).post((output) =>
          childPostStep(
            output as {
              readonly status: string;
              readonly branches: Record<string, { value: number }>;
            },
          ),
        );
      },
    });
    const ParentWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "nested-post-parent-workflow",
      start() {
        return ChildWorkflow({}).post((output) => parentPostStep(output as { total: number }));
      },
    });
    const grandparentStep = step({ id: "nested-grandparent-step" }).do(() => ParentWorkflow({}));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "nested-post-grandparent-workflow",
      start() {
        return grandparentStep();
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-invocation-post-child-parallel",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ total: 6 });
    expect(observed).toEqual(["child-post", "parent-post"]);
  });

  it("composes every enclosing invocation post after a nested split join (inner->outer)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-post-chain-"));
    const observed: string[] = [];

    const branchStep = step({ id: "chain-branch" }).do((input: { readonly value: number }) =>
      done({ value: input.value }),
    );
    const nodePostStep = step({ id: "chain-node-post" }).do(
      (input: {
        readonly status: string;
        readonly branches: Record<string, { readonly value: number }>;
      }) => {
        observed.push("node-post");
        return done({
          nested: Object.values(input.branches).reduce((sum, branch) => sum + branch.value, 0),
        });
      },
    );
    const innerPostStep = step({ id: "chain-inner-post" }).do(
      (input: { readonly nested: number }) => {
        observed.push("inner-post");
        return done({ inner: input.nested + 1 });
      },
    );
    const outerPostStep = step({ id: "chain-outer-post" }).do(
      (input: { readonly inner: number }) => {
        observed.push("outer-post");
        return done({ final: input.inner * 2 });
      },
    );
    const ChildWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "chain-child-workflow",
      start() {
        return parallel<{
          readonly status: string;
          readonly branches: Record<string, { readonly value: number }>;
        }>([branchStep({ value: 4 }), branchStep({ value: 6 })]).post((output) =>
          nodePostStep(
            output as {
              readonly status: string;
              readonly branches: Record<string, { readonly value: number }>;
            },
          ),
        );
      },
    });
    const MiddleWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "chain-middle-workflow",
      start() {
        return ChildWorkflow({}).post((output) => {
          observed.push("inner-post-callback");
          return innerPostStep(output as { readonly nested: number });
        });
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "chain-root-workflow",
      start() {
        return MiddleWorkflow({}).post((output) => {
          observed.push("outer-post-callback");
          return outerPostStep(output as { readonly inner: number });
        });
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-invocation-post-chain",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ final: 22 });
    expect(observed).toEqual([
      "node-post",
      "inner-post-callback",
      "inner-post",
      "outer-post-callback",
      "outer-post",
    ]);
  });

  it("preserves the validation failure shape for a nested split invocation post", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-post-schema-"));
    const branchStep = step({ id: "schema-chain-branch" }).do((input: Record<string, never>) =>
      done(input),
    );
    const ChildWorkflow = defineWorkflow<Record<string, never>, { readonly value: number }>({
      id: "schema-chain-child-workflow",
      outputShape: { value: "number" },
      start() {
        return [branchStep({}), branchStep({})];
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "schema-chain-root-workflow",
      start() {
        return ChildWorkflow({});
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "nested-invocation-post-schema",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected nested split output schema failure");
    }
    expect(result.failure.code).toBe("validation_failed");
    expect(result.failure.message).toContain(
      "invoked workflow schema-chain-child-workflow output failed schema validation",
    );
    expect(result.failure.message).not.toContain("[object Object]");
  });

  it("runs an outer invocation post across a post-less intermediate invocation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-postless-middle-"));
    const observed: string[] = [];

    const outerPostStep = step({ id: "postless-outer-post-step" }).do(
      (input: { readonly value: number }) => {
        observed.push("outer-post");
        return done({ final: input.value + 1 });
      },
    );
    const ChildWorkflow = defineWorkflow<{ readonly value: number }, { readonly value: number }>({
      id: "postless-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return done({ value: input.value });
      },
    });
    const MiddleWorkflow = defineWorkflow<{ readonly value: number }, { readonly value: number }>({
      id: "postless-middle-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return ChildWorkflow(input);
      },
    });
    const workflow: Workflow<{ readonly value: number }, { readonly final: number }> = {
      id: "postless-root-workflow",
      inputShape: { value: "number" },
      outputShape: { final: "number" },
      start(input) {
        return MiddleWorkflow(input).post((output) => {
          observed.push("outer-post-callback");
          return outerPostStep(output);
        });
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 5 },
      runName: "nested-invocation-postless-middle",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ final: 6 });
    expect(observed).toEqual(["outer-post-callback", "outer-post"]);
  });

  it("schedules an post continuation array after same-branch workflow invocation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-ondone-array-"));
    const observed: string[] = [];
    const branchIds: string[] = [];
    const gates = new Map(["a", "b"].map((branch) => [branch, createDeferred()]));
    let active = 0;
    let maxActive = 0;

    const childStep = step({ id: "on-done-array-child-step" }).do((input: { value: number }) => {
      observed.push("child");
      return done({ value: input.value + 1 });
    });
    const branchA = step({ id: "on-done-array-branch-a" }).do(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      observed.push("a");
      await gates.get("a")?.promise;
      active -= 1;
      return done({ branch: "a" });
    });
    const branchB = step({ id: "on-done-array-branch-b" }).do(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      observed.push("b");
      await gates.get("b")?.promise;
      active -= 1;
      return done({ branch: "b" });
    });
    const ChildWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "on-done-array-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return childStep(input);
      },
    });
    const parentStep = step({ id: "on-done-array-parent-step" }).do((input: { value: number }) =>
      ChildWorkflow(input).post((output) => {
        observed.push(`post:${output.value}`);
        return [branchA(), branchB()];
      }),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "on-done-array-parent-workflow",
      inputShape: { value: "number" },
      start(input) {
        return parentStep(input);
      },
    };

    const run = runWorkflow({
      workflow,
      input: { value: 40 },
      runName: "invocation-on-done-array",
      cwd,
      eventSink(event) {
        if (event.type === "step.started") {
          branchIds.push(String(event.payload.branchId));
        }
      },
      scheduler: { workers: 1 },
    });

    try {
      await expect.poll(() => observed, { timeout: 15_000 }).toEqual(["child", "post:41", "a"]);
      await delay(25);
      expect(observed).toEqual(["child", "post:41", "a"]);
      gates.get("a")?.resolve();
      await expect
        .poll(() => observed, { timeout: 15_000 })
        .toEqual(["child", "post:41", "a", "b"]);
      gates.get("b")?.resolve();
    } catch (error) {
      gates.get("a")?.resolve();
      gates.get("b")?.resolve();
      await run.catch(() => undefined);
      throw error;
    }

    const result = await run;
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(maxActive).toBe(1);
    expect(branchIds).toEqual([
      "root",
      "root",
      "on-done-array-branch-a-1",
      "on-done-array-branch-b-1",
    ]);
    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { branch: "a" } }),
        expect.objectContaining({ status: "done", output: { branch: "b" } }),
      ]),
    );

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      splitOccurred: true,
      branches: ["root", "on-done-array-branch-a-1", "on-done-array-branch-b-1"],
    });
    const rootBranch = await readDerivedBranch(result.runDir, "root");
    expect(rootBranch).toMatchObject({
      branchId: "root",
      status: "split",
      splitSource: "post for workflow invocation on-done-array-child-workflow",
      latestStepId: "on-done-array-child-step",
    });
    for (const branchId of ["on-done-array-branch-a-1", "on-done-array-branch-b-1"]) {
      const branch = await readDerivedBranch(result.runDir, branchId);
      expect(branch).toMatchObject({
        branchId,
        parentBranchId: "root",
        source: "post for workflow invocation on-done-array-child-workflow",
        status: "done",
      });
    }

    const stepDirs = await readdir(join(result.runDir, "steps"));
    expect(stepDirs).toEqual(expect.arrayContaining(["0002-on-done-array-child-step"]));
    expect(stepDirs).toContainEqual(expect.stringMatching(/^000[34]-on-done-array-branch-a$/));
    expect(stepDirs).toContainEqual(expect.stringMatching(/^000[34]-on-done-array-branch-b$/));
    expect(new Set(stepDirs).size).toBe(stepDirs.length);
  });

  it("terminalizes the same branch when invocation post returns done", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-ondone-done-"));
    const observedOutputs: PlainObject[] = [];
    const branchIds: string[] = [];

    const childStep = step({ id: "child-on-done-terminal-step" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );
    const ChildWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "on-done-terminal-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return childStep(input);
      },
    });
    const parentStep = step({ id: "parent-on-done-terminal-step" }).do((input: { value: number }) =>
      ChildWorkflow(input).post((output) => {
        observedOutputs.push(output);
        return done({ value: output.value + 1 });
      }),
    );
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "on-done-terminal-parent-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return parentStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 40 },
      runName: "invocation-on-done-terminal-same-branch",
      cwd,
      eventSink(event) {
        if (event.type === "step.started") {
          branchIds.push(String(event.payload.branchId));
        }
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(observedOutputs).toEqual([{ value: 41 }]);
    expect(result.output).toEqual({ value: 42 });
    expect(branchIds).toEqual(["root", "root"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({ splitOccurred: false, branches: ["root"] });
    const rootBranch = await readDerivedBranch(result.runDir, "root");
    expect(rootBranch).toMatchObject({
      branchId: "root",
      status: "done",
      output: { value: 42 },
    });
  });

  it("bounds branch concurrency by the scheduler worker limit", async () => {
    async function runScenario(workers: number): Promise<{
      readonly result: Awaited<ReturnType<typeof runWorkflow>>;
      readonly maxActive: number;
      readonly starts: readonly string[];
    }> {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-core-parallel-workers-${workers}-`));
      const branches = ["a", "b", "c"] as const;
      const gates = new Map<string, Deferred>(branches.map((branch) => [branch, createDeferred()]));
      const starts: string[] = [];
      let active = 0;
      let maxActive = 0;

      const branchSteps = branches.map((branch) =>
        step({ id: `branch-${branch}` }).do(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          starts.push(branch);
          await gates.get(branch)?.promise;
          active -= 1;
          return done({ branch });
        }),
      );

      const workflow: Workflow<Record<string, never>, PlainObject> = {
        id: `parallel-worker-limit-${workers}-workflow`,
        start() {
          return branchSteps.map((branchStep) => branchStep({}));
        },
      };

      const run = runWorkflow({
        workflow,
        input: {},
        runName: `parallel-worker-limit-${workers}`,
        cwd,
        scheduler: { workers },
      });

      try {
        if (workers === 1) {
          await expect.poll(() => starts.length, { timeout: 15_000 }).toBe(1);
          await delay(25);
          expect(starts).toHaveLength(1);
          resolveStartedGate(starts, gates, 0);

          await expect.poll(() => starts.length, { timeout: 15_000 }).toBe(2);
          await delay(25);
          expect(starts).toHaveLength(2);
          resolveStartedGate(starts, gates, 1);

          await expect.poll(() => starts.length, { timeout: 15_000 }).toBe(3);
          await delay(25);
          expect(starts).toHaveLength(3);
          resolveStartedGate(starts, gates, 2);
        } else {
          await expect.poll(() => starts.length, { timeout: 15_000 }).toBe(2);
          resolveStartedGate(starts, gates, 0);
          resolveStartedGate(starts, gates, 1);
          await expect.poll(() => starts.length, { timeout: 15_000 }).toBe(3);
          resolveStartedGate(starts, gates, 2);
        }
      } catch (error) {
        for (const gate of gates.values()) {
          gate.resolve();
        }
        await run.catch(() => undefined);
        throw error;
      }

      const result = await run;
      return { result, maxActive, starts };
    }

    const serial = await runScenario(1);
    expect(serial.result.status).toBe("success");
    if (serial.result.status !== "success") {
      throw new Error(serial.result.failure.message);
    }
    expect(serial.maxActive).toBe(1);
    expect(serial.result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(serial.result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ output: { branch: "a" } }),
        expect.objectContaining({ output: { branch: "b" } }),
        expect.objectContaining({ output: { branch: "c" } }),
      ]),
    );

    const parallel = await runScenario(2);
    expect(parallel.result.status).toBe("success");
    if (parallel.result.status !== "success") {
      throw new Error(parallel.result.failure.message);
    }
    expect(parallel.maxActive).toBe(2);
    expect(parallel.result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(parallel.result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ output: { branch: "a" } }),
        expect.objectContaining({ output: { branch: "b" } }),
        expect.objectContaining({ output: { branch: "c" } }),
      ]),
    );
  });

  it("normal done completes only the current branch and waits for siblings", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-branch-done-waits-"));
    const slowGate = createDeferred();
    const observed: string[] = [];
    let settled = false;

    const fastBranch = step({ id: "done-waits-fast" }).do(() => {
      observed.push("fast");
      return done({ branch: "fast" });
    });
    const slowBranch = step({ id: "done-waits-slow" }).do(async () => {
      observed.push("slow-start");
      await slowGate.promise;
      observed.push("slow-done");
      return done({ branch: "slow" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "branch-done-waits-workflow",
      start() {
        return [fastBranch(), slowBranch()];
      },
    };

    const run = runWorkflow({
      workflow,
      input: {},
      runName: "branch-done-waits",
      cwd,
      scheduler: { workers: 2 },
    }).then((result) => {
      settled = true;
      return result;
    });

    try {
      await expect.poll(() => observed, { timeout: 15_000 }).toHaveLength(2);
      expect(observed).toEqual(expect.arrayContaining(["fast", "slow-start"]));
      await delay(25);
      expect(settled).toBe(false);
      slowGate.resolve();
    } catch (error) {
      slowGate.resolve();
      await run.catch(() => undefined);
      throw error;
    }

    const result = await run;
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(observed).toEqual(expect.arrayContaining(["fast", "slow-start", "slow-done"]));
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { branch: "fast" } }),
        expect.objectContaining({ status: "done", output: { branch: "slow" } }),
      ]),
    );
  });

  it("branch fail triggers fail-fast and preserves completed sibling state", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-branch-fail-fast-"));
    const observed: string[] = [];

    const completedBranch = step({ id: "fail-fast-completed" }).do(() => {
      observed.push("completed");
      return done({ branch: "completed" });
    });
    const failingBranch = step({ id: "fail-fast-failing" }).do(() => {
      observed.push("failing");
      return fail({ code: "branch_failed", message: "branch failed intentionally" });
    });
    const queuedBranch = step({ id: "fail-fast-queued" }).do(() => {
      observed.push("queued");
      return done({ branch: "queued" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "branch-fail-fast-workflow",
      start() {
        return [completedBranch(), failingBranch(), queuedBranch()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "branch-fail-fast",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected fail-fast run to fail");
    }
    expect(result.failure).toMatchObject({
      code: "branch_failed",
      message: "branch failed intentionally",
    });
    expect(observed).toEqual(["completed", "failing"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "failed",
      terminalKind: "failure",
      terminalBranchId: expect.any(String),
      failure: { code: "branch_failed", message: "branch failed intentionally" },
    });
    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { branch: "completed" } }),
        expect.objectContaining({
          branchId: track.terminalBranchId,
          status: "failed",
          failure: { code: "branch_failed", message: "branch failed intentionally" },
        }),
        expect.objectContaining({ status: "cancelled", latestStepIndex: 0 }),
      ]),
    );
  });

  it("honors an all-settled failure policy returned from a step, joining the failed branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-step-all-settled-"));
    const observed: string[] = [];

    const successfulBranch = step({ id: "all-settled-success" }).do(() => {
      observed.push("success");
      return done({ branch: "success" });
    });
    const failingBranch = step({ id: "all-settled-failing" }).do(() => {
      observed.push("failing");
      return fail({ code: "branch_failed", message: "research branch failed" });
    });

    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "step-all-settled-workflow",
      start() {
        return step({ id: "fan-out" }).do(() =>
          parallel<PlainObject>([successfulBranch(), failingBranch()], {
            failurePolicy: "all-settled",
          }).post((joined) => done({ joined })),
        )();
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "step-all-settled",
      cwd,
      scheduler: { workers: 2 },
    });

    // The failed branch settles into the join; it does not fail the track.
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(observed).toEqual(expect.arrayContaining(["success", "failing"]));
    const joined = result.output.joined as {
      readonly branches: Readonly<Record<string, PlainObject>>;
    };
    expect(Object.values(joined.branches)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { branch: "success" } }),
        expect.objectContaining({
          status: "failed",
          failure: { code: "branch_failed", message: "research branch failed" },
        }),
      ]),
    );

    const track = await readDerivedTrack(result.runDir);
    expect(track.status).toBe("completed");
  });

  it("absoluteDone completes the whole track and cancels queued siblings", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-absolute-done-"));
    const observed: string[] = [];

    const winningBranch = step({ id: "absolute-done-winner" }).do(() => {
      observed.push("winner");
      return absoluteDone({ value: "winner" });
    });
    const queuedBranch = step({ id: "absolute-done-queued" }).do(() => {
      observed.push("queued");
      return done({ value: "queued" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "absolute-done-workflow",
      start() {
        return [winningBranch(), queuedBranch()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "absolute-done-track-terminal",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ value: "winner" });
    expect(observed).toEqual(["winner"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "completed",
      terminalKind: "absoluteDone",
      terminalBranchId: expect.any(String),
      terminalOutput: { value: "winner" },
    });
    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "done",
          output: { value: "winner" },
          terminalKind: "absoluteDone",
        }),
        expect.objectContaining({ status: "cancelled", latestStepIndex: 0 }),
      ]),
    );
  });

  it("absoluteFail fails the whole track and cancels queued siblings", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-absolute-fail-"));
    const observed: string[] = [];
    const failure = { code: "absolute_failed", message: "absolute failure" };

    const failingBranch = step({ id: "absolute-fail-loser" }).do(() => {
      observed.push("loser");
      return absoluteFail(failure);
    });
    const queuedBranch = step({ id: "absolute-fail-queued" }).do(() => {
      observed.push("queued");
      return done({ value: "queued" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "absolute-fail-workflow",
      start() {
        return [failingBranch(), queuedBranch()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "absolute-fail-track-terminal",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected absoluteFail run to fail");
    }
    expect(result.failure).toMatchObject(failure);
    expect(observed).toEqual(["loser"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "failed",
      failure,
      terminalKind: "absoluteFail",
      terminalBranchId: expect.any(String),
    });
    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "failed", failure, terminalKind: "absoluteFail" }),
        expect.objectContaining({ status: "cancelled", latestStepIndex: 0 }),
      ]),
    );
  });

  it("concurrent fail-fast prevents a running sibling from queuing split children", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-concurrent-fail-fast-"));
    const failGate = createDeferred();
    const splitGate = createDeferred();
    const observed: string[] = [];

    const failingBranch = step({ id: "concurrent-fail-fast-failing" }).do(async () => {
      observed.push("failing-start");
      await failGate.promise;
      observed.push("failing-done");
      return fail({ code: "concurrent_branch_failed", message: "concurrent failure" });
    });
    const splitChildA = step({ id: "concurrent-fail-fast-child-a" }).do(() => {
      observed.push("child-a");
      return done({ branch: "child-a" });
    });
    const splitChildB = step({ id: "concurrent-fail-fast-child-b" }).do(() => {
      observed.push("child-b");
      return done({ branch: "child-b" });
    });
    const splittingBranch = step({ id: "concurrent-fail-fast-splitter" }).do(async () => {
      observed.push("splitter-start");
      await splitGate.promise;
      observed.push("splitter-done");
      return [splitChildA(), splitChildB()];
    });
    const queuedBranch = step({ id: "concurrent-fail-fast-queued" }).do(() => {
      observed.push("queued");
      return done({ branch: "queued" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "concurrent-branch-fail-fast-workflow",
      start() {
        return [failingBranch(), splittingBranch(), queuedBranch()];
      },
    };

    const run = runWorkflow({
      workflow,
      input: {},
      runName: "concurrent-branch-fail-fast",
      cwd,
      scheduler: { workers: 2 },
    });

    try {
      await expect
        .poll(() => observed, { timeout: 15_000 })
        .toEqual(expect.arrayContaining(["failing-start", "splitter-start"]));
      failGate.resolve();
      await expect
        .poll(
          async () => {
            const queued = await readDerivedBranch(
              join(cwd, ".trailstep", "runs", "concurrent-branch-fail-fast"),
              "concurrent-fail-fast-queued-1",
            );
            return queued.status;
          },
          { timeout: 15_000 },
        )
        .toBe("cancelled");
      splitGate.resolve();
    } catch (error) {
      failGate.resolve();
      splitGate.resolve();
      await run.catch(() => undefined);
      throw error;
    }

    const result = await run;
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected fail-fast run to fail");
    }
    expect(result.failure).toMatchObject({
      code: "concurrent_branch_failed",
      message: "concurrent failure",
    });
    expect(observed).not.toEqual(expect.arrayContaining(["child-a", "child-b", "queued"]));

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "failed",
      terminalKind: "failure",
      terminalBranchId: expect.any(String),
      failure: { code: "concurrent_branch_failed", message: "concurrent failure" },
    });
    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          failure: { code: "concurrent_branch_failed", message: "concurrent failure" },
        }),
      ]),
    );
    expect(branches.every((branch) => branch.status !== "queued")).toBe(true);
    expect(
      branches.filter((branch) => branch.status === "cancelled").length,
    ).toBeGreaterThanOrEqual(2);
    expect(branches).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "step concurrent-fail-fast-splitter" }),
      ]),
    );
  });

  it("manual retry preserves completed sibling branches and retries the failed branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-retry-preserve-sibling-"));
    const sideEffects: string[] = [];
    let shouldFailBranchB = true;

    const branchAStep = step({ id: "retry-preserved-branch-a" }).do(async () => {
      expect(globalState).toBeDefined();
      sideEffects.push("branch-a-dispatched");
      await state.set("branch-local", "a-only");
      const sharedLog = await expectDefinedValue(globalState).update<readonly string[]>(
        "shared-log",
        (current) => [...(current ?? []), "a"],
      );
      return done({ branch: "a", branchLocal: await state.get<string>("branch-local"), sharedLog });
    });
    const branchBStep = step({ id: "retry-failed-branch-b" }).do(async () => {
      expect(globalState).toBeDefined();
      sideEffects.push("branch-b-dispatched");
      if (shouldFailBranchB) {
        return fail({ code: "branch_b_failed", message: "branch B failed on first attempt" });
      }
      await state.set("branch-local", "b-only");
      const sharedLogBefore =
        await expectDefinedValue(globalState).get<readonly string[]>("shared-log");
      const sharedLogAfter = await expectDefinedValue(globalState).update<readonly string[]>(
        "shared-log",
        (current) => [...(current ?? []), "b"],
      );
      return done({
        branch: "b",
        branchLocal: await state.get<string>("branch-local"),
        sharedLogBefore,
        sharedLogAfter,
      });
    });
    const BranchAWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-preserved-branch-a-workflow",
      start() {
        return branchAStep({});
      },
    });
    const BranchBWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-failed-branch-b-workflow",
      start() {
        return branchBStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-retry-preserve-sibling-workflow",
      start() {
        return [
          BranchAWorkflow({}, { branchId: "preserved-a" }),
          BranchBWorkflow({}, { branchId: "retried-b" }),
        ];
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-retry-preserve-sibling",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(failed.status).toBe("failure");
    expect(sideEffects).toEqual(["branch-a-dispatched", "branch-b-dispatched"]);
    const failedTrack = await readDerivedTrack(failed.runDir);
    const failedBranches = await Promise.all(
      (failedTrack.branches as readonly string[]).map((branchId) =>
        readDerivedBranch(failed.runDir, branchId),
      ),
    );
    expect(failedBranches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestedBranchId: "preserved-a",
          status: "done",
          output: expect.objectContaining({ branch: "a", branchLocal: "a-only" }),
        }),
        expect.objectContaining({
          requestedBranchId: "retried-b",
          status: "failed",
          failure: { code: "branch_b_failed", message: "branch B failed on first attempt" },
        }),
      ]),
    );

    shouldFailBranchB = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(sideEffects.filter((effect) => effect === "branch-a-dispatched")).toHaveLength(1);
    expect(sideEffects.filter((effect) => effect === "branch-b-dispatched")).toHaveLength(2);
    expect(Object.values(retried.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({ branch: "a", branchLocal: "a-only" }),
        }),
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({
            branch: "b",
            branchLocal: "b-only",
            sharedLogBefore: ["a"],
            sharedLogAfter: ["a", "b"],
          }),
        }),
      ]),
    );

    const retriedTrack = await readDerivedTrack(retried.runDir);
    expect(retriedTrack).toMatchObject({ status: "completed", splitOccurred: true });
    const retriedBranches = await Promise.all(
      (retriedTrack.branches as readonly string[]).map((branchId) =>
        readDerivedBranch(retried.runDir, branchId),
      ),
    );
    expect(retriedBranches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestedBranchId: "preserved-a",
          status: "done",
          output: expect.objectContaining({ branch: "a", branchLocal: "a-only" }),
        }),
        expect.objectContaining({
          requestedBranchId: "retried-b",
          status: "done",
          output: expect.objectContaining({ branch: "b", branchLocal: "b-only" }),
        }),
      ]),
    );
    await expect(readJsonObject(join(retried.runDir, "global-state.json"))).resolves.toMatchObject({
      "shared-log": ["a", "b"],
    });
  });

  it("manual retry supports a root parallel node without a post join", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-root-parallel-node-retry-"));
    const observed: string[] = [];
    let failBranchB = true;

    const branchAStep = step({ id: "root-parallel-node-retry-a" }).do(() => {
      observed.push("a");
      return done({ branch: "a" });
    });
    const branchBStep = step({ id: "root-parallel-node-retry-b" }).do(() => {
      observed.push("b");
      return failBranchB
        ? fail({ code: "root_parallel_b_failed", message: "root parallel B failed" })
        : done({ branch: "b" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "root-parallel-node-retry-workflow",
      start() {
        return parallel([branchAStep(), branchBStep()]);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "root-parallel-node-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");
    expect(observed).toEqual(["a", "b"]);

    failBranchB = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(observed).toEqual(["a", "b", "b"]);
    expect(Object.values(retried.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { branch: "a" } }),
        expect.objectContaining({ status: "done", output: { branch: "b" } }),
      ]),
    );
  });

  it("rejects retry for root parallel post joins with a clear unsupported error", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-root-parallel-post-retry-"));
    let failBranchB = true;

    const branchAStep = step({ id: "root-parallel-post-retry-a" }).do(() => done({ branch: "a" }));
    const branchBStep = step({ id: "root-parallel-post-retry-b" }).do(() =>
      failBranchB
        ? fail({ code: "root_parallel_post_b_failed", message: "root parallel post B failed" })
        : done({ branch: "b" }),
    );
    const postStep = step({ id: "root-parallel-post-retry-post" }).do((input: PlainObject) =>
      done(input),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "root-parallel-post-retry-workflow",
      start() {
        return parallel([branchAStep(), branchBStep()]).post(postStep);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "root-parallel-post-retry",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(failed.status).toBe("failure");

    failBranchB = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
      scheduler: { workers: 1 },
    });

    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("expected root parallel post retry to fail");
    }
    expect(retried.failure).toMatchObject({
      code: "retry_parallel_post_join_unsupported",
      message: expect.stringContaining("parallel .post joins is not yet supported"),
    });
  });

  it("failed-only track retry retries failed branches while preserving completed and cancelled siblings", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-retry-failed-only-"));
    const sideEffects: string[] = [];
    let shouldFailBranchB = true;

    const branchAStep = step({ id: "retry-failed-only-preserved-a" }).do(() => {
      sideEffects.push("branch-a-dispatched");
      return done({ branch: "a" });
    });
    const branchBStep = step({ id: "retry-failed-only-failed-b" }).do(() => {
      sideEffects.push("branch-b-dispatched");
      if (shouldFailBranchB) {
        return fail({
          code: "branch_b_failed",
          message: "branch B failed before failed-only retry",
        });
      }
      return done({ branch: "b" });
    });
    const branchCStep = step({ id: "retry-failed-only-cancelled-c" }).do(() => {
      sideEffects.push("branch-c-dispatched");
      return done({ branch: "c" });
    });
    const BranchAWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-failed-only-preserved-a-workflow",
      start() {
        return branchAStep({});
      },
    });
    const BranchBWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-failed-only-failed-b-workflow",
      start() {
        return branchBStep({});
      },
    });
    const BranchCWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-failed-only-cancelled-c-workflow",
      start() {
        return branchCStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-retry-failed-only-workflow",
      start() {
        return [
          BranchAWorkflow({}, { branchId: "preserved-a" }),
          BranchBWorkflow({}, { branchId: "retried-b" }),
          BranchCWorkflow({}, { branchId: "retried-c" }),
        ];
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-retry-failed-only",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(failed.status).toBe("failure");
    expect(sideEffects).toEqual(["branch-a-dispatched", "branch-b-dispatched"]);

    shouldFailBranchB = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual", track: { mode: "failed-only" } },
      cwd,
      scheduler: { workers: 1 },
    } as never);

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(sideEffects).toEqual([
      "branch-a-dispatched",
      "branch-b-dispatched",
      "branch-b-dispatched",
    ]);
    expect(Object.values(retried.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({ branch: "a" }),
        }),
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({ branch: "b" }),
        }),
        expect.objectContaining({
          status: "cancelled",
          output: {},
        }),
      ]),
    );
  });

  it("branch-specific track retry dispatches only the selected persisted branch id", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-retry-branch-id-"));
    const sideEffects: string[] = [];
    let allowBranchB = false;

    const branchAStep = step({ id: "retry-branch-id-failed-a" }).do(() => {
      sideEffects.push("branch-a-dispatched");
      return fail({ code: "branch_a_failed", message: "branch A should not rerun" });
    });
    const branchBStep = step({ id: "retry-branch-id-failed-b" }).do(() => {
      sideEffects.push("branch-b-dispatched");
      if (!allowBranchB) {
        return fail({ code: "branch_b_failed", message: "branch B failed before targeted retry" });
      }
      return done({ branch: "b" });
    });
    const BranchAWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-branch-id-failed-a-workflow",
      start() {
        return branchAStep({});
      },
    });
    const BranchBWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-branch-id-failed-b-workflow",
      start() {
        return branchBStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-retry-branch-id-workflow",
      start() {
        return [
          BranchAWorkflow({}, { branchId: "target-a" }),
          BranchBWorkflow({}, { branchId: "target-b" }),
        ];
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-retry-branch-id",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(failed.status).toBe("failure");
    const failedTrack = await readDerivedTrack(failed.runDir);
    const failedBranches = await Promise.all(
      (failedTrack.branches as readonly string[]).map((branchId) =>
        readDerivedBranch(failed.runDir, branchId),
      ),
    );
    const targetBranch = failedBranches.find((branch) => branch.requestedBranchId === "target-b");
    expect(targetBranch?.branchId).toEqual(expect.any(String));
    const sideEffectsBeforeRetry = [...sideEffects];

    allowBranchB = true;
    const retried = await runWorkflow({
      workflow,
      retry: {
        runDir: failed.runDir,
        kind: "manual",
        track: { mode: "branch", branchId: targetBranch?.branchId },
      },
      cwd,
      scheduler: { workers: 2 },
    } as never);

    expect(retried.status).toBe("success");
    expect(sideEffects.slice(0, sideEffectsBeforeRetry.length)).toEqual(sideEffectsBeforeRetry);
    expect(sideEffects.slice(sideEffectsBeforeRetry.length)).toEqual(["branch-b-dispatched"]);
  });

  it("branch-specific track retry rejects an unknown persisted branch id", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-retry-missing-branch-id-"));
    const sideEffects: string[] = [];

    const branchStep = step({ id: "retry-missing-branch-id-failed" }).do(() => {
      sideEffects.push("branch-dispatched");
      return fail({ code: "branch_failed", message: "branch failed before missing-id retry" });
    });
    const BranchWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "retry-missing-branch-id-workflow",
      start() {
        return branchStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-retry-missing-branch-id-workflow",
      start() {
        return [BranchWorkflow({}, { branchId: "target" })];
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-retry-missing-branch-id",
      cwd,
    });

    expect(failed.status).toBe("failure");
    const retried = await runWorkflow({
      workflow,
      retry: {
        runDir: failed.runDir,
        kind: "manual",
        track: { mode: "branch", branchId: "branch-does-not-exist" },
      },
      cwd,
    } as never);

    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("Expected unknown branch retry to fail.");
    }
    expect(retried.failure).toMatchObject({
      code: "retry_track_branch_not_found",
      message: expect.stringContaining("branch-does-not-exist"),
    });
    expect(sideEffects).toEqual(["branch-dispatched"]);
  });

  it("forwards getRunState to scheduler branches so persisted attempt budget is honored on retry", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-branch-budget-"));
    const runName = "parallel-branch-attempt-budget";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const ts = "2026-01-01T00:00:00.000Z";
    const workflowStarted = {
      id: "evt-started",
      runId: runName,
      workflowId: "parallel-attempt-budget-workflow",
      type: "workflow.started",
      timestamp: ts,
      schemaVersion: "v0",
      payload: { input: {} },
    };
    const trail = [
      workflowStarted,
      {
        id: "evt-created-flaky",
        runId: runName,
        workflowId: "parallel-attempt-budget-workflow",
        type: "branch.created",
        timestamp: ts,
        schemaVersion: "v0",
        payload: {
          branchId: "flaky-branch",
          branchKey: "flaky-branch",
          parentBranchId: "root",
          workflowId: "parallel-flaky-branch-workflow",
          source: "split",
          failurePolicy: "fail-fast",
        },
      },
      {
        id: "evt-running-flaky",
        runId: runName,
        workflowId: "parallel-attempt-budget-workflow",
        type: "branch.statusChanged",
        timestamp: ts,
        schemaVersion: "v0",
        payload: { branchId: "flaky-branch", status: "running", latestStepIndex: 1 },
      },
      {
        id: "evt-step-started",
        runId: runName,
        workflowId: "parallel-flaky-branch-workflow",
        stepId: "parallel-flaky",
        type: "step.started",
        timestamp: ts,
        schemaVersion: "v0",
        payload: { branchId: "flaky-branch", stepName: "parallel-flaky" },
      },
      {
        id: "evt-attempt-1",
        runId: runName,
        workflowId: "parallel-flaky-branch-workflow",
        stepId: "parallel-flaky",
        type: "step.attemptFailed",
        timestamp: ts,
        schemaVersion: "v0",
        payload: {
          branchId: "flaky-branch",
          attempt: 1,
          maxAttempts: 3,
          failure: { code: "agent_provider_unavailable", message: "provider unavailable" },
        },
      },
      {
        id: "evt-attempt-2",
        runId: runName,
        workflowId: "parallel-flaky-branch-workflow",
        stepId: "parallel-flaky",
        type: "step.attemptFailed",
        timestamp: ts,
        schemaVersion: "v0",
        payload: {
          branchId: "flaky-branch",
          attempt: 2,
          maxAttempts: 3,
          failure: { code: "agent_provider_unavailable", message: "provider unavailable" },
        },
      },
      {
        id: "evt-failed-flaky",
        runId: runName,
        workflowId: "parallel-attempt-budget-workflow",
        type: "branch.statusChanged",
        timestamp: ts,
        schemaVersion: "v0",
        payload: {
          branchId: "flaky-branch",
          status: "failed",
          latestStepIndex: 1,
          latestStepId: "parallel-flaky",
          failure: { code: "agent_provider_unavailable", message: "provider unavailable" },
        },
      },
      {
        id: "evt-created-done",
        runId: runName,
        workflowId: "parallel-attempt-budget-workflow",
        type: "branch.created",
        timestamp: ts,
        schemaVersion: "v0",
        payload: {
          branchId: "done-branch",
          branchKey: "done-branch",
          parentBranchId: "root",
          workflowId: "parallel-done-branch-workflow",
          source: "split",
          failurePolicy: "fail-fast",
        },
      },
      {
        id: "evt-done-branch",
        runId: runName,
        workflowId: "parallel-attempt-budget-workflow",
        type: "branch.statusChanged",
        timestamp: ts,
        schemaVersion: "v0",
        payload: {
          branchId: "done-branch",
          status: "done",
          latestStepIndex: 2,
          latestStepId: "parallel-done-branch",
          output: { value: "done" },
        },
      },
      {
        id: "evt-workflow-failed",
        runId: runName,
        workflowId: "parallel-attempt-budget-workflow",
        type: "workflow.failed",
        timestamp: ts,
        schemaVersion: "v0",
        payload: { failure: { code: "branch_failed", message: "failed" } },
      },
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${trail.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
      "utf8",
    );

    let calls = 0;
    const flakyStep = step({
      id: "parallel-flaky",
      retry: { maxAttempts: 3, retryOn: "always" },
    }).do(() => {
      calls += 1;
      throw new TrailStepFailureError({
        code: "agent_provider_unavailable",
        message: "provider unavailable",
      });
    });
    const BranchAWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "parallel-flaky-branch-workflow",
      start() {
        return flakyStep({});
      },
    });
    const doneStep = step({ id: "parallel-done-branch" }).do(() => done({ value: "done" }));
    const BranchBWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "parallel-done-branch-workflow",
      start() {
        return doneStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-attempt-budget-workflow",
      start() {
        return [
          BranchAWorkflow({}, { branchId: "flaky-branch" }),
          BranchBWorkflow({}, { branchId: "done-branch" }),
        ];
      },
    };

    const retried = await runWorkflow({
      workflow,
      retry: { runDir, kind: "manual", track: { mode: "failed-only" } },
      cwd,
      scheduler: { workers: 1 },
    } as never);

    expect(retried.status).toBe("failure");
    // Attempt 3 was the last budgeted attempt, so the do phase ran once. With
    // getRunState dropped it would have restarted at attempt 1 and run 3 times.
    expect(calls).toBe(1);
    expect(retried.events.filter((event) => event.type === "step.attemptFailed")).toHaveLength(2);
  });

  it("refuses legacy parallel runs without branch events with an explicit recovery message", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-legacy-parallel-"));
    const waitingA = step({ id: "legacy-parallel-a" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve A?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "a" }));
    const waitingB = step({ id: "legacy-parallel-b" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve B?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "b" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "legacy-parallel-workflow",
      start() {
        return [waitingA({ branchId: "legacy-a" }), waitingB({ branchId: "legacy-b" })];
      },
    };
    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "legacy-parallel",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    const events = await readFile(join(waiting.runDir, "events.jsonl"), "utf8");
    const legacyEvents = events
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as { readonly type?: string })
      .filter((entry) => entry.type !== "branch.created" && entry.type !== "branch.statusChanged");
    await writeFile(
      join(waiting.runDir, "events.jsonl"),
      `${legacyEvents.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
      "utf8",
    );
    await writeFile(
      join(waiting.runDir, "track.json"),
      `${JSON.stringify({ runId: waiting.runId, status: "waiting", splitOccurred: true, branches: ["legacy-a", "legacy-b"] })}\n`,
      "utf8",
    );
    const waitEvent = legacyEvents.find((entry) => entry.type === "wait.started") as
      | { readonly payload?: { readonly artifactPaths?: { readonly answerFile?: string } } }
      | undefined;
    const answerFile = waitEvent?.payload?.artifactPaths?.answerFile;
    expect(answerFile).toBeDefined();
    if (answerFile === undefined) throw new Error("expected answer file");
    await writeFile(join(waiting.runDir, answerFile), JSON.stringify({ approved: true }), "utf8");

    const continued = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
    });
    expect(continued.status).toBe("failure");
    if (continued.status !== "failure") throw new Error("expected legacy failure");
    expect(continued.failure.code).toBe("legacy_parallel_run_unsupported");
    expect(continued.failure.code).not.toBe("resume_step_id_drift");
    expect(continued.failure.message).toContain("branch.created");
    expect(continued.failure.message).toContain("Restart");

    const retried = await runWorkflow({
      workflow,
      retry: { runDir: waiting.runDir, kind: "manual" },
      cwd,
    });
    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") throw new Error("expected legacy retry failure");
    expect(retried.failure.code).toBe("legacy_parallel_run_unsupported");
  });

  it("thrown branch errors trigger fail-fast and persist branch failure", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-thrown-fail-fast-"));
    const observed: string[] = [];

    const throwingBranch = step({ id: "thrown-fail-fast-throwing" }).do(() => {
      observed.push("throwing");
      throw new Error("branch exploded");
    });
    const queuedBranch = step({ id: "thrown-fail-fast-queued" }).do(() => {
      observed.push("queued");
      return done({ branch: "queued" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "thrown-branch-fail-fast-workflow",
      start() {
        return [throwingBranch(), queuedBranch()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "thrown-branch-fail-fast",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected thrown branch error to fail the track");
    }
    expect(result.failure.message).toContain("branch exploded");
    expect(observed).toEqual(["throwing"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "failed",
      terminalKind: "failure",
      terminalBranchId: expect.any(String),
      failure: expect.objectContaining({ message: expect.stringContaining("branch exploded") }),
    });
    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          failure: expect.objectContaining({ message: expect.stringContaining("branch exploded") }),
        }),
        expect.objectContaining({ status: "cancelled", latestStepIndex: 0 }),
      ]),
    );
  });

  it("fails the track with branch_failed when a branch throws outside step execution", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-thrown-branch-failure-"));
    let failFirstStepStart = true;

    const explodingBranch = step({ id: "thrown-terminal-exploding" }).do(() =>
      done({ value: "unreached" }),
    );
    const queuedBranch = step({ id: "thrown-terminal-queued" }).do(() => done({ value: "queued" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "thrown-branch-terminal-workflow",
      start() {
        return [explodingBranch(), queuedBranch()];
      },
    };

    const settled = await settleWithin(
      runWorkflow({
        workflow,
        input: {},
        runName: "thrown-branch-terminal",
        cwd,
        scheduler: { workers: 1 },
        eventSink(event) {
          // Throwing here makes the branch throw from OUTSIDE step execution's own try/catch,
          // which is the scheduler's worker-failure path rather than the normal step-failure
          // path. That is the path that used to drop the error on the floor.
          if (event.type === "step.started" && failFirstStepStart) {
            failFirstStepStart = false;
            throw new Error("event sink exploded");
          }
        },
      }),
      10_000,
    );

    expect(settled).not.toBe("timed out");
    if (settled === "timed out") {
      throw new Error("the scheduler hung after a thrown branch");
    }
    expect(settled.status).toBe("failure");
    if (settled.status !== "failure") {
      throw new Error("expected the thrown branch to fail the track");
    }
    expect(settled.failure).toMatchObject({
      code: "branch_failed",
      message: expect.stringContaining("event sink exploded"),
    });

    const track = await readDerivedTrack(settled.runDir);
    expect(track).toMatchObject({
      status: "failed",
      terminalKind: "failure",
      failure: expect.objectContaining({
        code: "branch_failed",
        message: expect.stringContaining("event sink exploded"),
      }),
    });

    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(settled.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          failure: expect.objectContaining({ code: "branch_failed" }),
        }),
        expect.objectContaining({ status: "cancelled" }),
      ]),
    );
  });

  it("fails with max_steps_exceeded when the scheduler step budget is exhausted", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-max-steps-guard-"));
    const firstBranch = step({ id: "max-steps-first" }).do(() => done({ value: "first" }));
    const secondBranch = step({ id: "max-steps-second" }).do(() => done({ value: "second" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "max-steps-guard-workflow",
      start() {
        return [firstBranch(), secondBranch()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "max-steps-guard",
      cwd,
      scheduler: { workers: 1 },
      maxSteps: 1,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected the maxSteps guard to fail the track");
    }
    expect(result.failure.code).toBe("max_steps_exceeded");
    expect(result.failure.details).toMatchObject({
      maxSteps: 1,
      branchId: "max-steps-second-1",
    });

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "failed",
      failure: expect.objectContaining({ code: "max_steps_exceeded" }),
    });
  });

  it.each([
    ["done", () => done({ value: "not-runnable" })],
    ["fail", () => fail({ code: "not_runnable", message: "not runnable" })],
    ["malformed", () => ({ nope: true }) as never],
  ])(
    "rejects arrays containing non-runnable candidates clearly (%s)",
    async (_label, makeCandidate) => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invalid-array-candidate-"));
      const runnable = step({ id: "valid-array-candidate" }).do(() => done({ value: "ok" }));
      const workflow: Workflow<Record<string, never>, PlainObject> = {
        id: "invalid-array-candidate-workflow",
        start() {
          return [runnable(), makeCandidate()] as never;
        },
      };

      const result = await runWorkflow({
        workflow,
        input: {},
        runName: `invalid-array-candidate-${_label}`,
        cwd,
        scheduler: { workers: 2 },
      });

      expect(result.status).toBe("failure");
      if (result.status !== "failure") {
        throw new Error("expected invalid array candidate to fail");
      }
      expect(result.failure).toMatchObject({
        code: "invalid_continuation",
        message: expect.stringContaining("array candidates must be runnable"),
      });
    },
  );

  it.each([0, 1.5, Infinity])(
    "fails clearly when scheduler.workers is invalid (%s)",
    async (workers) => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-invalid-workers-"));
      const branchStep = step({ id: "branch" }).do(() => done({ value: "unused" }));
      const workflow: Workflow<Record<string, never>, PlainObject> = {
        id: "parallel-invalid-workers-workflow",
        start() {
          return [branchStep({})];
        },
      };

      const result = await runWorkflow({
        workflow,
        input: {},
        runName: "parallel-invalid-workers",
        cwd,
        scheduler: { workers },
      });

      expect(result.status).toBe("failure");
      if (result.status !== "failure") {
        throw new Error("expected invalid scheduler workers to fail");
      }
      expect(result.failure).toMatchObject({
        code: "invalid_scheduler_workers",
        message: expect.stringContaining(
          "scheduler.workers must be an integer greater than or equal to 1",
        ),
      });
    },
  );

  it("uses and persists the default scheduler worker count when omitted", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-default-workers-"));
    const branchStep = step({ id: "default-worker-branch" }).do(() => done({ value: "ok" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-default-workers-workflow",
      start() {
        return [branchStep({})];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-default-workers",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      runId: result.runId,
      status: "completed",
      splitOccurred: true,
    });
  });

  it("runs parallel post after all branches finish with aggregate output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-post-"));
    const observed: string[] = [];
    const branchStep = step({ id: "parallel-post-branch" }).do(
      (input: { readonly branch: string; readonly value: number }) => {
        observed.push(input.branch);
        return done({ value: input.value });
      },
    );
    const finalizeStep = step({ id: "parallel-post-finalize" }).do(
      (input: {
        readonly status: string;
        readonly branches: Record<string, { value: number }>;
      }) => {
        observed.push(`post:${Object.keys(input.branches).length}`);
        return done({
          total: Object.values(input.branches).reduce((sum, output) => sum + output.value, 0),
        });
      },
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-post-workflow",
      start() {
        return parallel<{
          readonly status: string;
          readonly branches: Record<string, { value: number }>;
        }>([branchStep({ branch: "a", value: 2 }), branchStep({ branch: "b", value: 3 })]).post(
          (output) => finalizeStep(output),
        );
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-post",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ total: 5 });
    expect(observed).toEqual(expect.arrayContaining(["a", "b", "post:2"]));
  });

  it("schedules an array returned by a non-root step", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-non-root-"));
    const observed: string[] = [];

    const branchA = step({ id: "branch-a" }).do(() => {
      observed.push("a");
      return done({ value: "a" });
    });
    const branchB = step({ id: "branch-b" }).do(() => {
      observed.push("b");
      return done({ value: "b" });
    });
    const starter = step({ id: "starter" }).do(() => {
      observed.push("starter");
      return [branchA(), branchB()];
    });

    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-non-root-array-workflow",
      start() {
        return starter();
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-non-root-array",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(observed[0]).toBe("starter");
    expect(observed).toEqual(expect.arrayContaining(["starter", "a", "b"]));
    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { value: "a" } }),
        expect.objectContaining({ status: "done", output: { value: "b" } }),
      ]),
    );

    const stepDirs = await readdir(join(result.runDir, "steps"));
    expect(stepDirs).toEqual(expect.arrayContaining(["0001-starter"]));
    expect(stepDirs).toContainEqual(expect.stringMatching(/^000[23]-branch-a$/));
    expect(stepDirs).toContainEqual(expect.stringMatching(/^000[23]-branch-b$/));
    expect(new Set(stepDirs).size).toBe(stepDirs.length);
  });

  it("schedules an array returned by a later branch step", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-nested-split-"));
    const observed: string[] = [];

    const leafC = step({ id: "leaf-c" }).do(() => {
      observed.push("c");
      return done({ value: "c" });
    });
    const leafD = step({ id: "leaf-d" }).do(() => {
      observed.push("d");
      return done({ value: "d" });
    });
    const splitter = step({ id: "splitter" }).do(() => {
      observed.push("splitter");
      return [leafC(), leafD()];
    });
    const linearStart = step({ id: "linear-start" }).do(() => {
      observed.push("linear-start");
      return splitter();
    });
    const immediate = step({ id: "immediate" }).do(() => {
      observed.push("immediate");
      return done({ value: "immediate" });
    });
    const starter = step({ id: "nested-starter" }).do(() => {
      observed.push("starter");
      return [linearStart(), immediate()];
    });

    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-nested-array-workflow",
      start() {
        return starter();
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-nested-array",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(observed).toEqual(
      expect.arrayContaining(["starter", "linear-start", "splitter", "immediate", "c", "d"]),
    );
    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { value: "immediate" } }),
        expect.objectContaining({ status: "done", output: { value: "c" } }),
        expect.objectContaining({ status: "done", output: { value: "d" } }),
      ]),
    );

    const stepDirs = await readdir(join(result.runDir, "steps"));
    expect(new Set(stepDirs).size).toBe(stepDirs.length);
  });

  it("schedules workflow invocations inside continuation arrays as branch candidates", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-array-invocations-"));
    const branchStepsByValue = new Map<string, string[]>();

    const workerStepA = step({ id: "array-invocation-worker-a" }).do((input: { value: string }) =>
      done({ value: `${input.value}-done` }),
    );
    const workerStepB = step({ id: "array-invocation-worker-b" }).do((input: { value: string }) =>
      done({ value: `${input.value}-done` }),
    );
    const WorkerWorkflowA = defineWorkflow<{ value: string }, { value: string }>({
      id: "array-invocation-worker-workflow-a",
      inputShape: { value: "string" },
      outputShape: { value: "string" },
      start(input) {
        return workerStepA(input);
      },
    });
    const WorkerWorkflowB = defineWorkflow<{ value: string }, { value: string }>({
      id: "array-invocation-worker-workflow-b",
      inputShape: { value: "string" },
      outputShape: { value: "string" },
      start(input) {
        return workerStepB(input);
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "array-invocation-parent-workflow",
      start() {
        return [WorkerWorkflowA({ value: "a" }), WorkerWorkflowB({ value: "b" })];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "array-invocations",
      cwd,
      eventSink(event) {
        if (event.type === "step.started") {
          const branchId = String(event.payload.branchId);
          const observed = branchStepsByValue.get(branchId) ?? [];
          observed.push(event.stepId ?? "");
          branchStepsByValue.set(branchId, observed);
        }
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { value: "a-done" } }),
        expect.objectContaining({ status: "done", output: { value: "b-done" } }),
      ]),
    );

    expect(branchStepsByValue.size).toBe(2);
    for (const stepIds of branchStepsByValue.values()) {
      expect(stepIds).toHaveLength(1);
    }
  });

  it("persists requested branch identifiers for array candidates", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-array-requested-branches-"));
    const stepEvents: Event[] = [];

    const workerStep = step({ id: "requested-branch-worker-step" }).do((input: { value: string }) =>
      done({ value: input.value }),
    );
    const WorkerWorkflow = defineWorkflow<{ value: string }, { value: string }>({
      id: "requested-branch-worker-workflow",
      inputShape: { value: "string" },
      outputShape: { value: "string" },
      start(input) {
        return workerStep(input);
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "requested-branch-parent-workflow",
      start() {
        return [
          WorkerWorkflow({ value: "a" }, { branchId: "human-readable-a" }),
          WorkerWorkflow({ value: "b" }, { branchId: "human-readable-b" }),
          WorkerWorkflow({ value: "c" }, { branchId: "human-readable-c" }),
        ];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "array-requested-branches",
      cwd,
      eventSink(event) {
        if (event.type === "step.started" || event.type === "step.completed") {
          stepEvents.push(event);
        }
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const track = await readDerivedTrack(result.runDir);
    const branchIds = track.branches as readonly string[];
    expect(new Set(branchIds).size).toBe(branchIds.length);

    const requestedByBranch = new Map<string, unknown>();
    for (const branchId of branchIds) {
      const branch = await readDerivedBranch(result.runDir, branchId);
      requestedByBranch.set(branchId, branch.requestedBranchId);
    }
    expect([...requestedByBranch.values()]).toEqual(
      expect.arrayContaining(["human-readable-a", "human-readable-b", "human-readable-c"]),
    );

    expect(stepEvents).toHaveLength(6);
    for (const event of stepEvents) {
      const branchId = String(event.payload.branchId);
      expect(event.payload).toMatchObject({
        branchId,
        requestedBranchId: requestedByBranch.get(branchId),
      });
    }
  });

  it("returns waiting for the track when a parallel branch reaches an external wait", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-"));
    const observed: string[] = [];

    const waitingStep = step({ id: "parallel-waiting-branch" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve parallel branch?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const queuedSiblingStep = step({ id: "parallel-queued-sibling" }).do(() => {
      observed.push("queued-sibling-ran");
      return done({ value: "sibling" });
    });
    const WaitingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "parallel-waiting-workflow",
      outputShape: { value: "string" },
      start() {
        observed.push("waiting-started");
        return waitingStep({});
      },
    });
    const SiblingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "parallel-queued-sibling-workflow",
      outputShape: { value: "string" },
      start() {
        return queuedSiblingStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-wait-parent-workflow",
      start() {
        return [
          WaitingWorkflow({}, { branchId: "waiting-human-branch" }),
          SiblingWorkflow({}, { branchId: "queued-human-branch" }),
        ];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("expected waiting result");
    }
    expect(result.wait).toMatchObject({
      stepId: "parallel-waiting-branch",
      waitId: "approval",
      message: "Approve parallel branch?",
    });
    expect(observed).toEqual(["waiting-started", "queued-sibling-ran"]);

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      status: "waiting",
      splitOccurred: true,
    });

    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestedBranchId: "waiting-human-branch",
          status: "waiting",
          wait: expect.objectContaining({
            stepId: "parallel-waiting-branch",
            waitId: "approval",
            message: "Approve parallel branch?",
          }),
        }),
        expect.objectContaining({
          requestedBranchId: "queued-human-branch",
          status: "done",
          output: { value: "sibling" },
        }),
      ]),
    );
  });

  it("decorates wait events on split tracks with branch identity", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-events-"));
    const waitEvents: Event[] = [];

    const waitingStep = step({ id: "branch-wait-events-step" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve branch wait events?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const siblingStep = step({ id: "branch-wait-events-sibling" }).do(() =>
      done({ value: "sibling" }),
    );
    const WaitingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "branch-wait-events-workflow",
      outputShape: { value: "string" },
      start() {
        return waitingStep({});
      },
    });
    const SiblingWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "branch-wait-events-sibling-workflow",
      outputShape: { value: "string" },
      start() {
        return siblingStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "branch-wait-events-parent-workflow",
      start() {
        return [
          WaitingWorkflow({}, { branchId: "branch-wait-events-human" }),
          SiblingWorkflow({}, { branchId: "branch-wait-events-sibling-human" }),
        ];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "branch-wait-events",
      cwd,
      eventSink(event) {
        if (
          event.type === "wait.started" ||
          event.type === "wait.satisfied" ||
          event.type === "wait.failed"
        ) {
          waitEvents.push(event);
        }
      },
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("expected waiting result");
    }
    expect(waitEvents).toHaveLength(1);
    expect(waitEvents[0]).toMatchObject({
      type: "wait.started",
      stepId: "branch-wait-events-step",
      payload: {
        waitId: "approval",
        trackId: result.runId,
        branchId: expect.any(String),
        requestedBranchId: "branch-wait-events-human",
        stepIndex: expect.any(Number),
        stepArtifactId: expect.stringContaining("branch-wait-events-step"),
        stepArtifactPath: expect.stringContaining("steps/"),
      },
    });
    expect(waitEvents[0]?.payload.stepIndex).toBeGreaterThanOrEqual(1);
  });

  it("keeps wait events undecorated for non-parallel runs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-single-wait-events-"));
    const waitEvents: Event[] = [];

    const waitingStep = step({ id: "single-wait-events-step" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve single wait events?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "single-wait-events-workflow",
      start() {
        return waitingStep({});
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "single-wait-events",
      cwd,
      eventSink(event) {
        if (event.type === "wait.started") {
          waitEvents.push(event);
        }
      },
    });

    expect(result.status).toBe("waiting");
    expect(waitEvents).toHaveLength(1);
    expect(waitEvents[0]?.payload.waitId).toBe("approval");
    expect(waitEvents[0]?.payload.branchId).toBeUndefined();
    expect(waitEvents[0]?.payload.trackId).toBeUndefined();
    expect(waitEvents[0]?.payload.stepIndex).toBeUndefined();
  });

  it("re-parks in waiting when continue targets a waiting parallel track before an answer lands", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-continue-"));

    const waitingStep = step({ id: "parallel-wait-continue-branch" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve parallel branch continue?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const siblingStep = step({ id: "parallel-wait-continue-sibling" }).do(() =>
      done({ value: "sibling" }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-wait-continue-parent-workflow",
      start() {
        return parallel([waitingStep({}), siblingStep({})]);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait-continue",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(waiting.status).toBe("waiting");
    const continued = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });

    expect(continued.status).toBe("waiting");
    if (continued.status !== "waiting") {
      throw new Error("expected parallel wait continue to re-park in waiting");
    }
    expect(continued.wait).toMatchObject({
      waitId: "approval",
      kind: "input",
      message: "Approve parallel branch continue?",
    });
  });

  it("resumes the answered parallel branch on continue after an answer", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-continue-answer-"));
    const observed: string[] = [];

    const waitingStep = step({ id: "parallel-wait-answered-branch" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve answered parallel branch?",
        output: { approved: "boolean" },
      })
      .do(() => {
        observed.push("answered-branch-resumed");
        return done({ value: "approved" });
      });
    const siblingStep = step({ id: "parallel-wait-answered-sibling" }).do(() => {
      observed.push("sibling");
      return done({ value: "sibling" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-wait-answered-workflow",
      start() {
        return parallel([waitingStep({}), siblingStep({})]);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait-answered",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected waiting result");
    }
    expect(waiting.wait).toMatchObject({ waitId: "approval" });
    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );

    const continued = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });

    expect(continued.status).toBe("success");
    if (continued.status !== "success") {
      throw new Error(continued.failure.message);
    }
    expect(observed).toEqual(["sibling", "answered-branch-resumed"]);

    // The answered-branch continue reuses the loop replay of the answered
    // branch instead of replaying it a second time: exactly one workflow.resumed
    // is emitted, sourced from the branch's waiting step.
    const resumedEvents = continued.events.filter((event) => event.type === "workflow.resumed");
    expect(resumedEvents).toHaveLength(1);
    const sourceWaitStarted = waiting.events.find((event) => event.type === "wait.started");
    expect(sourceWaitStarted).toBeDefined();
    expect(resumedEvents[0]).toMatchObject({
      type: "workflow.resumed",
      payload: {
        resumeKind: "wait",
        resumedFromRunDir: waiting.runDir,
        resumedStepId: "parallel-wait-answered-branch",
        sourceWaitEventId: sourceWaitStarted?.id,
      },
    });
  });

  it("continues the answered branch that is not the first waiting branch and keeps the other branch waiting", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-answered-not-first-"));
    const observed: string[] = [];

    const answeredStep = step({ id: "parallel-not-first-answered" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve the not-first parallel branch?",
        output: { approved: "boolean" },
      })
      .do(() => {
        observed.push("not-first-answered-resumed");
        return done({ value: "approved" });
      });
    const pendingStep = step({ id: "parallel-not-first-pending" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve the pending parallel branch?",
        output: { approved: "boolean" },
      })
      .do(() => {
        observed.push("not-first-pending-resumed");
        return done({ value: "pending" });
      });
    const AnsweredWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "parallel-not-first-answered-workflow",
      outputShape: { value: "string" },
      start() {
        return answeredStep({ branchId: "answered-not-first-branch" });
      },
    });
    const PendingWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "parallel-not-first-pending-workflow",
      outputShape: { value: "string" },
      start() {
        return pendingStep({ branchId: "pending-not-first-branch" });
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-not-first-parent-workflow",
      start() {
        // The answered branch holds the later slot; the pending branch keeps the
        // earlier slot, so the answered branch is demonstrably not the first.
        return [
          PendingWorkflow({}, { branchId: "pending-not-first-branch" }),
          AnsweredWorkflow({}, { branchId: "answered-not-first-branch" }),
        ];
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait-not-first",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected waiting result");
    }
    expect(waiting.wait).toMatchObject({ waitId: "approval" });
    const answeredWaitStarted = latestWaitStartedForBranch(
      waiting.events,
      "answered-not-first-branch",
    );
    expect(answeredWaitStarted).toBeDefined();
    if (answeredWaitStarted === undefined) {
      throw new Error("expected answered branch wait.started event");
    }
    const answeredAnswerFile = (
      answeredWaitStarted.payload.artifactPaths as { readonly answerFile?: string }
    ).answerFile;
    expect(answeredAnswerFile).toBeDefined();
    if (answeredAnswerFile === undefined) {
      throw new Error("expected answered branch wait answer file");
    }
    await writeFile(
      join(waiting.runDir, answeredAnswerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );

    const continued = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });
    // The pending (earlier) branch has no answer yet, so the track re-parks on it.
    expect(continued.status).toBe("waiting");
    if (continued.status !== "waiting") {
      throw new Error("expected the answered branch to resume while the other branch waits");
    }
    expect(observed).toEqual(["not-first-answered-resumed"]);

    const pendingWaitBefore = latestWaitStartedForBranch(
      waiting.events,
      "pending-not-first-branch",
    );
    const pendingWaitAfter = latestWaitStartedForBranch(
      continued.events,
      "pending-not-first-branch",
    );
    expect(pendingWaitAfter?.id).toBe(pendingWaitBefore?.id);
    expect(pendingWaitAfter?.payload.artifactPaths).toEqual(
      pendingWaitBefore?.payload.artifactPaths,
    );
    expect(
      continued.events.filter(
        (event) =>
          event.type === "wait.started" && event.payload.branchId === "pending-not-first-branch",
      ),
    ).toHaveLength(1);
    expect(continued.events.filter((event) => event.type === "wait.satisfied")).toHaveLength(1);

    const resumedEvents = continued.events.filter((event) => event.type === "workflow.resumed");
    expect(resumedEvents).toHaveLength(1);
    expect(resumedEvents[0]).toMatchObject({
      type: "workflow.resumed",
      payload: {
        resumeKind: "wait",
        resumedFromRunDir: waiting.runDir,
        resumedStepId: "parallel-not-first-answered",
        sourceWaitEventId: answeredWaitStarted.id,
      },
    });

    const pendingBranchState = await readDerivedBranch(waiting.runDir, "pending-not-first-branch");
    expect(pendingBranchState.status).toBe("waiting");
    const pendingBranchWait = pendingBranchState.wait as {
      readonly artifactPaths?: { readonly answerFile?: string };
    };
    const pendingAnswerFile = pendingBranchWait.artifactPaths?.answerFile;
    expect(pendingAnswerFile).toBeDefined();
    if (pendingAnswerFile === undefined) {
      throw new Error("expected pending branch wait answer file");
    }

    // The unanswered sibling wait stays addressable at the operator surface
    // after another branch's continue (AS1-2 end to end).
    const classifiedAfterFirst = await Core.classifyRunState({
      runDir: waiting.runDir,
      events: continued.events,
      lock: null,
    });
    expect(classifiedAfterFirst.state).toBe("waiting");
    expect(classifiedAfterFirst.pendingWaits).toHaveLength(1);
    expect(Core.waitEventBranchId(classifiedAfterFirst.pendingWaits[0] as Event)).toBe(
      "pending-not-first-branch",
    );
    const pendingTarget = Core.resolveWaitAnswerTarget({
      events: continued.events,
      waitId: "approval",
      branchId: "pending-not-first-branch",
    });
    expect(pendingTarget.status).toBe("found");
    if (pendingTarget.status === "found") {
      expect(pendingTarget.answerFile).toBe(pendingAnswerFile);
    }
    const summaryAfterFirst = (await Core.listRunSummaries({ cwd })).find(
      (summary) => summary.runDir === waiting.runDir,
    );
    expect(
      summaryAfterFirst?.track?.branches.find(
        (branch) => branch.branchId === "pending-not-first-branch",
      ),
    ).toMatchObject({
      branchId: "pending-not-first-branch",
      status: "waiting",
      wait: expect.objectContaining({ waitId: "approval" }),
    });
    expect(
      summaryAfterFirst?.track?.branches.find(
        (branch) => branch.branchId === "answered-not-first-branch",
      ),
    ).toMatchObject({ branchId: "answered-not-first-branch", status: "done" });
    await writeFile(
      join(waiting.runDir, pendingAnswerFile),
      JSON.stringify({ approved: false }),
      "utf8",
    );
    const finalResult = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });
    expect(finalResult.status).toBe("success");
    if (finalResult.status !== "success") {
      throw new Error(finalResult.failure.message);
    }
    expect(observed).toEqual(["not-first-answered-resumed", "not-first-pending-resumed"]);
  });

  it("rejects non-positive parallel concurrency instead of stranding branches", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-invalid-concurrency-"));
    const branchA = step({ id: "invalid-concurrency-a" }).do(() => done({ value: "a" }));
    const branchB = step({ id: "invalid-concurrency-b" }).do(() => done({ value: "b" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-invalid-concurrency-workflow",
      start() {
        return parallel([branchA({}), branchB({})], { concurrency: 0 });
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-invalid-concurrency",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected invalid concurrency to fail");
    }
    expect(result.failure.code).toBe("invalid_parallel_concurrency");
  });

  it("derives parallel branch ids from sanitized step ids and invoked workflow ids", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-derived-branch-ids-"));

    const branchA = step({ id: "Approve_Feature Beta" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve the mixed-case/punctuated branch?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const branchB = step({ id: "review_feature v2" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Review the mixed-case branch v2?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-derived-branch-id-parent-workflow",
      start() {
        return [branchA({}), branchB({})];
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-derived-branch-id",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(waiting.status).toBe("waiting");
    const track = await readDerivedTrack(waiting.runDir);
    const branchIds = track.branches as readonly string[];
    expect(branchIds).toContain("Approve_Feature-Beta-1");
    expect(branchIds).toContain("review_feature-v2-1");

    const branchAState = await readDerivedBranch(waiting.runDir, "Approve_Feature-Beta-1");
    const branchAWait = branchAState.wait as {
      readonly artifactPaths?: { readonly answerFile?: string };
    };
    const branchAAnswerFile = branchAWait.artifactPaths?.answerFile;
    expect(branchAAnswerFile).toBeDefined();
    if (branchAAnswerFile === undefined) {
      throw new Error("expected derived branch wait answer file");
    }
    await writeFile(
      join(waiting.runDir, branchAAnswerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );

    const branchAContinued = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
    });
    expect(branchAContinued.status).toBe("waiting");

    const branchBState = await readDerivedBranch(waiting.runDir, "review_feature-v2-1");
    const branchBWait = branchBState.wait as {
      readonly artifactPaths?: { readonly answerFile?: string };
    };
    const branchBAnswerFile = branchBWait.artifactPaths?.answerFile;
    expect(branchBAnswerFile).toBeDefined();
    if (branchBAnswerFile === undefined) {
      throw new Error("expected derived branch wait answer file");
    }
    await writeFile(
      join(waiting.runDir, branchBAnswerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );
    const finalDerivedResult = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
    });
    expect(finalDerivedResult.status).toBe("success");
    if (finalDerivedResult.status !== "success") {
      throw new Error(finalDerivedResult.failure.message);
    }
  });

  it("re-runs a pending check wait on a parallel branch during continue", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-check-continue-"));
    let checkCalls = 0;
    const checkStep = step({ id: "ci" })
      .wait(
        async ({ wait }) => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return wait.pending({
              id: "check-0",
              message: "Waiting for CI",
              retryAfterSeconds: 30,
            });
          }
          return wait.done({ status: "passed" });
        },
        { output: { status: "string" } },
      )
      .do(({ waits }) => done({ status: String(waits["check-0"]?.status ?? "missing") }));
    const quickStep = step({ id: "parallel-check-quick" }).do(() => done({ status: "quick" }));
    const CheckWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "parallel-check-workflow",
      outputShape: { status: "string" },
      start() {
        return checkStep({ branchId: "parallel-check-branch" });
      },
    });
    const QuickWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "parallel-check-quick-workflow",
      outputShape: { status: "string" },
      start() {
        return quickStep({ branchId: "parallel-check-quick-branch" });
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-check-parent-workflow",
      start() {
        return [
          CheckWorkflow({}, { branchId: "parallel-check-branch" }),
          QuickWorkflow({}, { branchId: "parallel-check-quick-branch" }),
        ];
      },
    };

    const first = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-check-continue",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(first.status).toBe("waiting");

    const second = await runWorkflow({ workflow, continue: { runDir: first.runDir }, cwd });
    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(second.failure.message);
    }
    expect(checkCalls).toBe(2);
    expect(second.output).toEqual(
      expect.objectContaining({
        status: "completed",
      }),
    );
  });

  it("surfaces the answered branch's replay failure instead of silently skipping it", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-continue-answer-fail-"));

    const waitingStep = step({ id: "parallel-wait-answer-fail-branch" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve answered parallel branch that fails replay?",
        output: { approved: "boolean" },
      })
      .do(() => done({ value: "approved" }));
    const siblingStep = step({ id: "parallel-wait-answer-fail-sibling" }).do(() =>
      done({ value: "sibling" }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-wait-answer-fail-workflow",
      start() {
        return [
          waitingStep({ branchId: "answered-fail-branch" }),
          siblingStep({ branchId: "answered-fail-sibling" }),
        ];
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait-answer-fail",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected waiting result");
    }
    expect(waiting.wait).toMatchObject({ waitId: "approval" });
    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );
    // Make the answered branch's branch-scoped replay fail: the wait request
    // artifact it replays from is gone, which the continue path must surface as
    // a resume validation failure instead of silently skipping.
    await unlink(join(waiting.runDir, waiting.wait.artifactPaths.requestFile));

    const continued = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });

    expect(continued.status).toBe("failure");
    if (continued.status !== "failure") {
      throw new Error("expected parallel wait continue to fail");
    }
    expect(continued.failure).toMatchObject({
      code: "continue_wait_invalid",
      message: expect.stringContaining("approval"),
    });
  });

  it("fails continue with continue_target_not_waiting when no parallel branch is waiting", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-continue-completed-"));

    const quickStep = step({ id: "parallel-quick-branch" }).do(() => done({ value: "quick" }));
    const QuickWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "parallel-quick-workflow",
      outputShape: { value: "string" },
      start() {
        return quickStep({});
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-quick-parent-workflow",
      start() {
        return [QuickWorkflow({}, { branchId: "quick" })];
      },
    };

    const run = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-quick",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(run.status).toBe("success");
    const continued = await runWorkflow({ workflow, continue: { runDir: run.runDir }, cwd });

    expect(continued.status).toBe("failure");
    if (continued.status !== "failure") {
      throw new Error("expected parallel wait continue to fail");
    }
    expect(continued.failure).toMatchObject({
      code: "continue_target_not_waiting",
      message: "Continue target has no pending wait.",
    });
  });

  it("persists observable branch and track lifecycle state", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-observable-track-state-"));

    const slowStep = step({ id: "observable-slow-branch" }).do(async () => {
      await delay(50);
      return done({ value: "too-late" });
    });
    const failingStep = step({ id: "observable-failing-branch" }).do(() =>
      fail({ code: "observable_branch_failed", message: "observable failure" }),
    );
    const SlowWorkflow = defineWorkflow<Record<string, never>, { value: string }>({
      id: "observable-slow-workflow",
      outputShape: { value: "string" },
      start() {
        return slowStep();
      },
    });
    const FailingWorkflow = defineWorkflow<Record<string, never>, PlainObject>({
      id: "observable-failing-workflow",
      start() {
        return failingStep();
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "observable-parent-workflow",
      start() {
        return [
          SlowWorkflow({}, { branchId: "slow-human-branch" }),
          FailingWorkflow({}, { branchId: "failing-human-branch" }),
        ];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "observable-track-state",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected failure result");
    }

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      runId: result.runId,
      status: "failed",
      failurePolicy: "fail-fast",
      rootBranchId: "root",
      splitOccurred: true,
      terminalKind: "failure",
      terminalBranchId: expect.any(String),
      failure: { code: "observable_branch_failed", message: "observable failure" },
    });
    expect(track.branches).toEqual(
      expect.arrayContaining([expect.any(String), expect.any(String)]),
    );

    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          branchId: expect.any(String),
          parentBranchId: "root",
          requestedBranchId: "failing-human-branch",
          workflowId: "observable-failing-workflow",
          status: "failed",
          latestStepIndex: expect.any(Number),
          failure: { code: "observable_branch_failed", message: "observable failure" },
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        }),
        expect.objectContaining({
          branchId: expect.any(String),
          parentBranchId: "root",
          requestedBranchId: "slow-human-branch",
          workflowId: "observable-slow-workflow",
          status: "cancelled",
          latestStepIndex: expect.any(Number),
          output: {},
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        }),
      ]),
    );
  });

  it("emits branch-aware step metadata without changing event names", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-branch-event-metadata-"));
    const stepEvents: Event[] = [];

    const workerStep = step({ id: "metadata-worker-step" }).do((input: { value: string }) =>
      done({ value: input.value }),
    );
    const WorkerWorkflow = defineWorkflow<{ value: string }, { value: string }>({
      id: "metadata-worker-workflow",
      inputShape: { value: "string" },
      outputShape: { value: "string" },
      start(input) {
        return workerStep(input);
      },
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "metadata-parent-workflow",
      start() {
        return [
          WorkerWorkflow({ value: "a" }, { branchId: "requested-a" }),
          WorkerWorkflow({ value: "b" }, { branchId: "requested-b" }),
        ];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "branch-event-metadata",
      cwd,
      eventSink(event) {
        if (event.type === "step.started" || event.type === "step.completed") {
          stepEvents.push(event);
        }
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    expect(stepEvents.map((event) => event.type).sort()).toEqual([
      "step.completed",
      "step.completed",
      "step.started",
      "step.started",
    ]);
    for (const event of stepEvents) {
      expect(event.payload).toMatchObject({
        trackId: result.runId,
        branchId: expect.any(String),
        requestedBranchId: expect.stringMatching(/^requested-[ab]$/),
        stepIndex: expect.any(Number),
        stepArtifactId: expect.stringMatching(/^000[12]-metadata-worker-step$/),
        stepArtifactPath: expect.stringMatching(/^steps\/000[12]-metadata-worker-step$/),
      });
    }
  });

  it("allocates unique step artifact directories under concurrent branch execution", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-concurrent-artifacts-"));

    const sameIdStepA = step({ id: "concurrent-same-id" }).do(async () => {
      await delay(25);
      return done({ value: "a" });
    });
    const sameIdStepB = step({ id: "concurrent-same-id" }).do(async () => {
      await delay(25);
      return done({ value: "b" });
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "concurrent-artifact-workflow",
      start() {
        return [sameIdStepA(), sameIdStepB()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "concurrent-artifacts",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    const stepDirs = await readdir(join(result.runDir, "steps"));
    expect(stepDirs).toEqual(
      expect.arrayContaining(["0001-concurrent-same-id", "0002-concurrent-same-id"]),
    );
    expect(new Set(stepDirs).size).toBe(stepDirs.length);
  });

  it("lets parallel branches atomically claim unique shared items with globalState.update", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-global-state-claims-"));

    type ClaimState = {
      readonly remaining: readonly string[];
      readonly claimed: readonly string[];
    };

    const claimStep = step({ id: "claim-shared-item" }).do(
      async (input: { readonly branch: string }) => {
        expect(globalState).toBeDefined();
        const next = await expectDefinedValue(globalState).update<ClaimState>(
          "claims",
          async (current) => {
            await delay(25);
            const stateValue = current ?? {
              remaining: ["item-1", "item-2", "item-3", "item-4"],
              claimed: [],
            };
            const [claim, ...remaining] = stateValue.remaining;
            expect(claim).toBeDefined();
            return { remaining, claimed: [...stateValue.claimed, expectDefinedValue(claim)] };
          },
        );
        return done({ branch: input.branch, claimed: next.claimed.at(-1) });
      },
    );

    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "global-state-claim-workflow",
      start() {
        return ["a", "b", "c", "d"].map((branch) => claimStep({ branch }));
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "global-state-claims",
      cwd,
      scheduler: { workers: 4 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const aggregateBranches = (result.output.branches ?? {}) as Record<
      string,
      { readonly output?: { readonly claimed?: string } }
    >;
    const claimed = Object.values(aggregateBranches).map((branch) => branch.output?.claimed);
    expect(claimed).toHaveLength(4);
    expect(new Set(claimed)).toEqual(new Set(["item-1", "item-2", "item-3", "item-4"]));

    const persisted = (await readJsonObject(join(result.runDir, "global-state.json"))) as {
      readonly claims?: ClaimState;
    };
    expect(persisted.claims?.remaining).toEqual([]);
    expect(persisted.claims?.claimed).toHaveLength(4);
    expect(new Set(persisted.claims?.claimed)).toEqual(
      new Set(["item-1", "item-2", "item-3", "item-4"]),
    );
  });

  it("shares globalState between a parent branch step and a workflow invocation branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-global-state-invocation-"));

    const childStep = step({ id: "child-global-state-step" }).do(async () => {
      expect(globalState).toBeDefined();
      const sharedLog = await expectDefinedValue(globalState).update<readonly string[]>(
        "shared-log",
        (current) => [...(current ?? []), "child"],
      );
      return done({ childSaw: sharedLog });
    });
    const ChildWorkflow = defineWorkflow<
      Record<string, never>,
      { readonly childSaw: readonly string[] }
    >({
      id: "global-state-child-workflow",
      start() {
        return childStep({});
      },
    });
    const parentReadStep = step({ id: "parent-global-state-read-step" }).do(async () => {
      expect(globalState).toBeDefined();
      return done({
        parentSaw: await expectDefinedValue(globalState).get<readonly string[]>("shared-log"),
      });
    });
    const parentStep = step({ id: "parent-global-state-step" }).do(async () => {
      expect(globalState).toBeDefined();
      await expectDefinedValue(globalState).set("shared-log", ["parent"]);
      return [parentReadStep({}), ChildWorkflow({}, { branchId: "child-invocation" })];
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "global-state-parent-workflow",
      start() {
        return parentStep({});
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "global-state-invocation",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(await readJsonObject(join(result.runDir, "global-state.json"))).toMatchObject({
      "shared-log": ["parent", "child"],
    });
  });

  it("keeps state branch-local while sibling branches share globalState", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-branch-local-state-"));

    const setAndReadStep = step({ id: "set-and-read-branch-state" }).do(
      async (input: { readonly branch: string }) => {
        expect(globalState).toBeDefined();
        await state.set("branchValue", input.branch);
        const sharedBranches = await expectDefinedValue(globalState).update<readonly string[]>(
          "branches",
          (current) => [...(current ?? []), input.branch],
        );
        await delay(25);
        return done({
          branch: input.branch,
          branchValue: await state.get<string>("branchValue"),
          sharedBranches,
        });
      },
    );

    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "branch-local-state-global-state-workflow",
      start() {
        return [setAndReadStep({ branch: "a" }), setAndReadStep({ branch: "b" })];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "branch-local-state-global-state",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const aggregateBranches = (result.output.branches ?? {}) as Record<
      string,
      {
        readonly output?: {
          readonly branch?: string;
          readonly branchValue?: string;
          readonly sharedBranches?: readonly string[];
        };
      }
    >;
    const outputs = Object.values(aggregateBranches).map((branch) => branch.output);
    expect(outputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ branch: "a", branchValue: "a" }),
        expect.objectContaining({ branch: "b", branchValue: "b" }),
      ]),
    );
    expect(new Set(outputs.flatMap((output) => output?.sharedBranches ?? []))).toEqual(
      new Set(["a", "b"]),
    );
  });

  it("proves the main parallel track path end-to-end with artifacts and sequential compatibility", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-tracer-bullet-"));
    type ClaimState = {
      readonly remaining: readonly string[];
      readonly claimed: readonly string[];
    };

    const childStep = step({ id: "tracer-child-step" }).do(
      async (input: { readonly seed: number }) => {
        await globalState.update<readonly string[]>("timeline", (current) => [
          ...(current ?? []),
          `child:${input.seed}`,
        ]);
        return done({ seed: input.seed + 1 });
      },
    );
    const ChildWorkflow = defineWorkflow<{ readonly seed: number }, { readonly seed: number }>({
      id: "tracer-child-workflow",
      inputShape: { seed: "number" },
      outputShape: { seed: "number" },
      start(input) {
        return childStep(input);
      },
    });

    const finalizeStep = step({ id: "tracer-finalize-step" }).do(
      (input: { readonly branch: string; readonly claim: string }) =>
        done({ branch: input.branch, claim: input.claim, finalized: true }),
    );
    const claimStep = step({ id: "tracer-claim-step" }).do(
      async (input: { readonly branch: string; readonly seed: number }) => {
        const claims = await globalState.update<ClaimState>("claims", (current) => {
          const stateValue = current ?? { remaining: ["one", "two"], claimed: [] };
          const [claim, ...remaining] = stateValue.remaining;
          expect(claim).toBeDefined();
          return {
            remaining,
            claimed: [...stateValue.claimed, `${input.branch}:${expectDefinedValue(claim)}`],
          };
        });
        const claim = claims.claimed.at(-1)?.split(":").at(1);
        return done({ branch: input.branch, seed: input.seed, claim });
      },
    );
    const WorkerWorkflow = defineWorkflow<
      { readonly branch: string; readonly seed: number },
      { readonly branch: string; readonly seed: number; readonly claim: string }
    >({
      id: "tracer-worker-workflow",
      inputShape: { branch: "string", seed: "number" },
      outputShape: { branch: "string", seed: "number", claim: "string" },
      start(input) {
        return claimStep(input);
      },
    });

    const rootStep = step({ id: "tracer-root-step" }).do((input: { readonly seed: number }) =>
      ChildWorkflow(input).post((output) => {
        return [
          WorkerWorkflow({ branch: "a", seed: output.seed }, { branchId: "requested-a" }),
          WorkerWorkflow({ branch: "b", seed: output.seed }, { branchId: "requested-b" }).post(
            (workerOutput) => finalizeStep(workerOutput),
          ),
        ];
      }),
    );
    const workflow: Workflow<{ readonly seed: number }, PlainObject> = {
      id: "parallel-tracer-bullet-workflow",
      inputShape: { seed: "number" },
      start(input) {
        return rootStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { seed: 1 },
      runName: "parallel-tracer-bullet",
      cwd,
      scheduler: { workers: 2 },
    });

    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.status).toBe("success");
    expect(result.output).toMatchObject({ status: "completed", branches: expect.any(Object) });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({
            branch: "a",
            claim: expect.stringMatching(/^(one|two)$/),
          }),
        }),
        expect.objectContaining({
          status: "done",
          output: { branch: "b", claim: expect.stringMatching(/^(one|two)$/), finalized: true },
        }),
      ]),
    );

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      runId: result.runId,
      status: "completed",
      splitOccurred: true,
      rootBranchId: "root",
      branches: ["root", expect.any(String), expect.any(String)],
    });
    const branchIds = track.branches as readonly string[];
    const branches = await Promise.all(
      branchIds.map((branchId) => readDerivedBranch(result.runDir, branchId)),
    );
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          branchId: "root",
          status: "split",
          latestStepId: "tracer-child-step",
        }),
        expect.objectContaining({ requestedBranchId: "requested-a", status: "done" }),
        expect.objectContaining({ requestedBranchId: "requested-b", status: "done" }),
      ]),
    );

    const startedByBranch = new Map<string, string[]>();
    for (const event of result.events) {
      if (event.type !== "step.started") {
        continue;
      }
      const branchId = String(event.payload.branchId);
      startedByBranch.set(branchId, [...(startedByBranch.get(branchId) ?? []), event.stepId ?? ""]);
    }
    expect(startedByBranch.get("root")).toEqual(["tracer-root-step", "tracer-child-step"]);
    expect([...startedByBranch.values()]).toContainEqual(["tracer-claim-step"]);
    expect([...startedByBranch.values()]).toContainEqual([
      "tracer-claim-step",
      "tracer-finalize-step",
    ]);
    const persistedTrail = await readJsonLines(join(result.runDir, "events.jsonl"));
    expect(persistedTrail.map((event) => event.id)).toEqual(result.events.map((event) => event.id));
    const persistedGlobalState = (await readJsonObject(
      join(result.runDir, "global-state.json"),
    )) as {
      readonly timeline?: readonly string[];
      readonly claims?: ClaimState;
    };
    expect(persistedGlobalState.timeline).toEqual(["child:1"]);
    expect(persistedGlobalState.claims?.remaining).toEqual([]);
    const persistedClaims = persistedGlobalState.claims?.claimed ?? [];
    expect(new Set(persistedClaims.map((claim) => claim.split(":")[0]))).toEqual(
      new Set(["a", "b"]),
    );
    expect(new Set(persistedClaims.map((claim) => claim.split(":")[1]))).toEqual(
      new Set(["one", "two"]),
    );

    const sequentialFirst = step({ id: "tracer-sequential-first" }).do(
      (input: { readonly value: number }) => done({ value: input.value + 1 }),
    );
    const sequentialWorkflow: Workflow<{ readonly value: number }, { readonly value: number }> = {
      id: "tracer-sequential-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return sequentialFirst(input);
      },
    };
    const sequential = await runWorkflow({
      workflow: sequentialWorkflow,
      input: { value: 41 },
      runName: "parallel-tracer-sequential-regression",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(sequential.status).toBe("success");
    if (sequential.status !== "success") {
      throw new Error(sequential.failure.message);
    }
    expect(sequential.output).toEqual({ value: 42 });
    await expect(readDerivedTrack(sequential.runDir)).resolves.toMatchObject({
      splitOccurred: false,
      branches: ["root"],
    });

    const absoluteDoneStep = step({ id: "tracer-absolute-done" }).do(() =>
      absoluteDone({ terminal: "winner" }),
    );
    const absoluteFailStep = step({ id: "tracer-absolute-fail" }).do(() =>
      absoluteFail({ code: "tracer_absolute_failed", message: "absolute loser" }),
    );
    const queuedStep = step({ id: "tracer-absolute-queued" }).do(() =>
      done({ terminal: "queued" }),
    );
    const absoluteDoneWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "tracer-absolute-done-workflow",
      start() {
        return [absoluteDoneStep(), queuedStep()];
      },
    };
    const absoluteFailWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "tracer-absolute-fail-workflow",
      start() {
        return [absoluteFailStep(), queuedStep()];
      },
    };
    const absoluteDoneResult = await runWorkflow({
      workflow: absoluteDoneWorkflow,
      input: {},
      runName: "parallel-tracer-absolute-done",
      cwd,
      scheduler: { workers: 1 },
    });
    const absoluteFailResult = await runWorkflow({
      workflow: absoluteFailWorkflow,
      input: {},
      runName: "parallel-tracer-absolute-fail",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(absoluteDoneResult.status).toBe("success");
    expect(absoluteFailResult.status).toBe("failure");
    await expect(readDerivedTrack(absoluteDoneResult.runDir)).resolves.toMatchObject({
      terminalKind: "absoluteDone",
      terminalOutput: { terminal: "winner" },
    });
    await expect(readDerivedTrack(absoluteFailResult.runDir)).resolves.toMatchObject({
      terminalKind: "absoluteFail",
      failure: { code: "tracer_absolute_failed", message: "absolute loser" },
    });

    const summaries = await Core.listRunSummaries({ cwd });
    const doneSummary = summaries.find((summary) => summary.runId === absoluteDoneResult.runId);
    const failSummary = summaries.find((summary) => summary.runId === absoluteFailResult.runId);
    expect(doneSummary?.track).toMatchObject({
      terminalKind: "absoluteDone",
      terminalOutput: { terminal: "winner" },
    });
    expect(failSummary?.track).toMatchObject({
      terminalKind: "absoluteFail",
      failure: { code: "tracer_absolute_failed", message: "absolute loser" },
    });
  });

  it("executes a root continuation array as branch candidates with aggregate output, unique artifacts, persisted state, and branch event metadata", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-"));

    const stepA = step({ id: "same-id" }).do(() => done({ value: "a" }));
    const stepB = step({ id: "same-id" }).do(() => done({ value: "b" }));

    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-root-array-workflow",
      start() {
        return [stepA(), stepB()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-root-array",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    const aggregateBranches = (result.output.branches ?? {}) as Record<
      string,
      { readonly status?: unknown; readonly output?: unknown }
    >;
    expect(Object.values(aggregateBranches)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "done", output: { value: "a" } }),
        expect.objectContaining({ status: "done", output: { value: "b" } }),
      ]),
    );

    const stepDirs = await readdir(join(result.runDir, "steps"));
    expect(stepDirs).toEqual(expect.arrayContaining(["0001-same-id", "0002-same-id"]));

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({
      runId: result.runId,
      status: "completed",
      failurePolicy: expect.any(String),
      rootBranchId: expect.any(String),
      splitOccurred: true,
    });
    expect(track.branches).toEqual(expect.arrayContaining(Object.keys(aggregateBranches)));

    const branchIds = track.branches as readonly string[];
    expect(branchIds).toHaveLength(2);
    for (const branchId of branchIds) {
      const branch = await readDerivedBranch(result.runDir, branchId);
      expect(branch).toMatchObject({
        branchId,
        parentBranchId: track.rootBranchId,
        status: "done",
        workflowId: workflow.id,
        output: expect.any(Object),
        latestStepIndex: expect.any(Number),
      });
      expect(branch.createdAt).toEqual(expect.any(String));
      expect(branch.updatedAt).toEqual(expect.any(String));
    }

    const branchStepEvents = result.events.filter(
      (event): event is Event =>
        (event.type === "step.started" || event.type === "step.completed") &&
        event.stepId === "same-id",
    );
    expect(branchStepEvents).toHaveLength(4);
    for (const event of branchStepEvents) {
      expect(event.payload).toMatchObject({
        trackId: result.runId,
        branchId: expect.any(String),
        stepIndex: expect.any(Number),
        stepArtifactId: expect.stringMatching(/^000[12]-same-id$/),
        stepArtifactPath: expect.stringMatching(/^steps\/000[12]-same-id$/),
      });
    }
  });

  it("preserves parallel concurrency across wait-answered continue", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-concurrency-continue-"));
    let active = 0;
    let maxActive = 0;

    const branchSteps = (["a", "b"] as const).map((branch) =>
      step({ id: `wait-concurrency-${branch}` })
        .wait({
          id: "go",
          kind: "input",
          message: `Proceed branch ${branch}?`,
          output: { ok: "boolean" },
        })
        .do(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await delay(50);
          active -= 1;
          return done({ branch });
        }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-wait-concurrency-continue-workflow",
      start() {
        return parallel(
          branchSteps.map((branchStep) => branchStep({})),
          { concurrency: 1 },
        );
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait-concurrency-continue",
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
      expect(answerFile).toBeDefined();
      if (answerFile === undefined) {
        throw new Error("expected a wait answer file");
      }
      await writeFile(join(waiting.runDir, answerFile), JSON.stringify({ ok: true }), "utf8");
    }

    const continued = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 2 },
    });

    expect(continued.status).toBe("success");
    if (continued.status !== "success") {
      throw new Error(continued.failure.message);
    }
    expect(maxActive).toBe(1);
    const continuedState = await readDerivedRunState(continued.runDir);
    expect(continuedState.branches.filter((branch) => branch.status === "done")).toHaveLength(2);
  });

  it("preserves parallel concurrency across failed-only track retry", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-wait-concurrency-retry-"));
    let retrying = false;
    let active = 0;
    let maxActive = 0;

    const branchSteps = (["a", "b"] as const).map((branch) =>
      step({ id: `track-concurrency-${branch}` }).do(async () => {
        if (!retrying) {
          return fail({
            code: "first_attempt_failed",
            message: `branch ${branch} failed before the track retry`,
          });
        }
        active += 1;
        maxActive = Math.max(maxActive, active);
        await delay(50);
        active -= 1;
        return done({ branch });
      }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-wait-concurrency-retry-workflow",
      start() {
        return parallel(
          branchSteps.map((branchStep) => branchStep({})),
          { concurrency: 1, failurePolicy: "all-settled" },
        );
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-wait-concurrency-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    const failedState = await readDerivedRunState(failed.runDir);
    expect(failedState.branches.filter((branch) => branch.status === "failed")).toHaveLength(2);

    retrying = true;
    const retried = await runWorkflow({
      workflow,
      retry: {
        runDir: failed.runDir,
        kind: "manual",
        track: { mode: "failed-only" },
      },
      cwd,
      scheduler: { workers: 2 },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(maxActive).toBe(1);
    const retriedState = await readDerivedRunState(retried.runDir);
    expect(retriedState.branches.filter((branch) => branch.status === "done")).toHaveLength(2);
  });

  it("automatic transient retry succeeds inside a scheduler-split branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-branch-step-retry-"));
    let calls = 0;

    const flakyStep = step({
      id: "branch-transient-retry",
      retry: { maxAttempts: 3, retryOn: "always" },
    }).do(() => {
      calls += 1;
      if (calls < 3) {
        throw new TrailStepFailureError({
          code: "agent_provider_unavailable",
          message: "provider unavailable",
        });
      }
      return done({ branch: "flaky" });
    });
    const siblingStep = step({ id: "branch-transient-sibling" }).do(() =>
      done({ branch: "sibling" }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-branch-step-retry-workflow",
      start() {
        return parallel(
          [
            flakyStep({}, { branchId: "flaky-branch" }),
            siblingStep({}, { branchId: "sibling-branch" }),
          ],
          { failurePolicy: "all-settled" },
        );
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-branch-step-retry",
      cwd,
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(calls).toBe(3);
    const attemptFailures = result.events.filter((event) => event.type === "step.attemptFailed");
    expect(attemptFailures).toHaveLength(2);
    expect(attemptFailures.map((event) => event.payload.attempt)).toEqual([1, 2]);
    for (const attemptFailure of attemptFailures) {
      expect(attemptFailure.payload).toMatchObject({
        branchId: "flaky-branch",
        maxAttempts: 3,
        failure: { code: "agent_provider_unavailable" },
      });
    }
    expect(
      result.events.filter(
        (event) => event.type === "step.failed" && event.stepId === "branch-transient-retry",
      ),
    ).toHaveLength(0);

    const derived = await readDerivedRunState(result.runDir);
    expect(derived.attempts.find((attempt) => attempt.branchId === "flaky-branch")).toMatchObject({
      stepId: "branch-transient-retry",
      occurrence: 1,
      failures: 2,
      closed: true,
    });
    const flakyBranch = await readDerivedBranch(result.runDir, "flaky-branch");
    expect(flakyBranch).toMatchObject({ status: "done", output: { branch: "flaky" } });
  });

  it("retry-plan resolves a nested do-parallel branch node from history", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-parallel-dynamic-retry-"));
    let childACalls = 0;
    let childAShouldFail = true;

    const childAStep = step({ id: "dynamic-child-a" }).do(() => {
      childACalls += 1;
      return childAShouldFail
        ? fail({ code: "dynamic_child_a_failed", message: "dynamic child A failed" })
        : done({ branch: "a" });
    });
    const childBStep = step({ id: "dynamic-child-b" }).do(() => done({ branch: "b" }));
    const starterStep = step({ id: "dynamic-starter" }).do(() =>
      parallel(
        [childAStep({}, { branchId: "dynamic-a" }), childBStep({}, { branchId: "dynamic-b" })],
        { failurePolicy: "all-settled" },
      ),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parallel-dynamic-retry-workflow",
      start() {
        return starterStep({});
      },
    };

    const first = await runWorkflow({
      workflow,
      input: {},
      runName: "parallel-dynamic-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    const firstState = await readDerivedRunState(first.runDir);
    expect(firstState.branches.find((branch) => branch.branchId === "dynamic-a")).toMatchObject({
      status: "failed",
    });
    expect(firstState.branches.find((branch) => branch.branchId === "dynamic-b")).toMatchObject({
      status: "done",
    });

    childAShouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: {
        runDir: first.runDir,
        kind: "manual",
        track: { mode: "failed-only" },
      },
      cwd,
      scheduler: { workers: 2 },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(childACalls).toBe(2);
    const retriedState = await readDerivedRunState(retried.runDir);
    expect(retriedState.branches.find((branch) => branch.branchId === "dynamic-a")).toMatchObject({
      status: "done",
      output: { branch: "a" },
    });
    expect(retriedState.branches.find((branch) => branch.branchId === "dynamic-b")).toMatchObject({
      status: "done",
      output: { branch: "b" },
    });
  });

  it("carries runtime options through scheduler branch agent dispatch", async () => {
    const projectCwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-carrier-project-"));
    const executionCwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-carrier-exec-"));
    await writeFile(
      join(projectCwd, "prompt.md"),
      "Carrier prompt resolved from project cwd.",
      "utf8",
    );
    let calls = 0;
    let firstPrompt = "";
    const requests: WorkingAgentProcessRequest[] = [];

    const reviewerStep = step({ id: "carrier-reviewer-step" })
      .prompt(promptTemplate("prompt.md"), {
        output: { answer: "string" },
        agent: "reviewer",
      })
      .do((output) => done(output));
    const siblingStep = step({ id: "carrier-sibling-step" }).do(() => done({ ok: true }));
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "runtime-carrier-scheduler-workflow",
      agents: { reviewer: { size: "medium" } },
      retry: { maxAttempts: 3, retryOn: "always" },
      start() {
        return parallel(
          [
            reviewerStep({}, { branchId: "carrier-reviewer" }),
            siblingStep({}, { branchId: "carrier-sibling" }),
          ],
          { failurePolicy: "all-settled" },
        );
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "runtime-carrier-scheduler",
      projectCwd,
      cwd: executionCwd,
      env: { CARRIER_ENV: "through-dispatch" },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          worker: { binary: "worker-agent", env: { WORKER_TOKEN: "provider" } },
        },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        calls += 1;
        requests.push(request);
        if (calls === 1) {
          firstPrompt = await readFile(request.promptFile, "utf8");
        }
        if (calls < 3) {
          return { exitCode: 7 };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: `attempt-${calls}` }), "utf8");
        return { exitCode: 0 };
      },
      scheduler: { workers: 2 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(calls).toBe(3);
    expect(firstPrompt).toContain("Carrier prompt resolved from project cwd.");
    expect(requests).toHaveLength(3);
    expect(requests.every((request) => request.cwd === executionCwd)).toBe(true);
    expect(requests[0]?.env).toMatchObject({
      CARRIER_ENV: "through-dispatch",
      WORKER_TOKEN: "provider",
    });
    expect(result.runDir.startsWith(projectCwd)).toBe(true);

    const attemptFailures = result.events.filter((event) => event.type === "step.attemptFailed");
    expect(attemptFailures).toHaveLength(2);
    for (const attemptFailure of attemptFailures) {
      expect(attemptFailure.payload).toMatchObject({
        branchId: "carrier-reviewer",
        maxAttempts: 3,
        failure: { code: "agent_target_exhausted" },
      });
    }
    const reviewerBranch = await readDerivedBranch(result.runDir, "carrier-reviewer");
    expect(reviewerBranch).toMatchObject({
      status: "done",
      output: { answer: "attempt-3" },
    });
  });
});
