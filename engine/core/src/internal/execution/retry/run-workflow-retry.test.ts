import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  type ContinuationResult,
  defineWorkflow,
  document,
  done,
  type Event,
  fail,
  globalState,
  jsonSchema,
  state,
  step,
  type Workflow,
} from "../../../api/authoring.js";
import { type PlainObject, parseTrailStepConfig, runWorkflow } from "../../../index.js";

function isBranchStateEvent(event: Event): boolean {
  return event.type === "branch.created" || event.type === "branch.statusChanged";
}

function withoutBranchStateEvents(events: readonly Event[]): readonly Event[] {
  return events.filter((event) => !isBranchStateEvent(event));
}

function eventOfType(events: readonly Event[], type: Event["type"]): Event | undefined {
  return events.find((event) => event.type === type);
}

function eventTypes(events: readonly Event[]): readonly string[] {
  return withoutBranchStateEvents(events).map((event) => event.type);
}

function event(input: {
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly stepId?: string;
  readonly type: Event["type"];
  readonly payload?: Event["payload"];
}): Event {
  return {
    id: input.id,
    runId: input.runId,
    workflowId: input.workflowId,
    ...(input.stepId === undefined ? {} : { stepId: input.stepId }),
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    type: input.type,
    payload: input.payload ?? {},
  };
}

describe("runWorkflow retry", () => {
  it("manual retry lets replayed completed code steps inspect persisted run state", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-persisted-state-"));
    const runName = "retry-persisted-state";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "state.json"),
      `${JSON.stringify({ token: "persisted-token" }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        event({
          id: "workflow-started",
          runId: runName,
          workflowId: "retry-persisted-state-workflow",
          type: "workflow.started",
          payload: { input: {} },
        }),
        event({
          id: "prepare-started",
          runId: runName,
          workflowId: "retry-persisted-state-workflow",
          stepId: "prepare",
          type: "step.started",
        }),
        event({
          id: "prepare-completed",
          runId: runName,
          workflowId: "retry-persisted-state-workflow",
          stepId: "prepare",
          type: "step.completed",
        }),
        event({
          id: "work-started",
          runId: runName,
          workflowId: "retry-persisted-state-workflow",
          stepId: "work",
          type: "step.started",
        }),
      ]
        .map((persistedEvent) => JSON.stringify(persistedEvent))
        .join("\n")}\n`,
      "utf8",
    );

    const workflow: Workflow<Record<string, never>, { token: string }> = {
      id: "retry-persisted-state-workflow",
      inputShape: {},
      outputShape: { token: "string" },
      start(input) {
        return step({ id: "prepare" }).do(async () => {
          const token = await state.getPersisted<string>("token");
          return token
            ? step({ id: "work" }).do(() => done({ token }))({})
            : done({ token: "missing" });
        })(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" }, cwd });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(retried.output).toEqual({ token: "persisted-token" });
  });

  it("manual retry restores persisted state when replay validation fails", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-restore-state-"));
    const runName = "retry-restore-state";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "state.json"),
      `${JSON.stringify({ token: "original" }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        event({
          id: "workflow-started",
          runId: runName,
          workflowId: "retry-restore-state-workflow",
          type: "workflow.started",
          payload: { input: {} },
        }),
        event({
          id: "prepare-started",
          runId: runName,
          workflowId: "retry-restore-state-workflow",
          stepId: "prepare",
          type: "step.started",
        }),
        event({
          id: "prepare-completed",
          runId: runName,
          workflowId: "retry-restore-state-workflow",
          stepId: "prepare",
          type: "step.completed",
        }),
        event({
          id: "work-started",
          runId: runName,
          workflowId: "retry-restore-state-workflow",
          stepId: "work",
          type: "step.started",
        }),
      ]
        .map((persistedEvent) => JSON.stringify(persistedEvent))
        .join("\n")}\n`,
      "utf8",
    );

    const workflow: Workflow<Record<string, never>, { token: string }> = {
      id: "retry-restore-state-workflow",
      inputShape: {},
      outputShape: { token: "string" },
      start(input) {
        return step({ id: "prepare" }).do(async () => {
          await state.set("token", "mutated-during-replay");
          return done({ token: "ended-before-target" });
        })(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" }, cwd });

    expect(retried.status).toBe("failure");
    const persistedState = JSON.parse(await readFile(join(runDir, "state.json"), "utf8")) as {
      readonly token?: string;
    };
    expect(persistedState.token).toBe("original");
  });

  it("manual retry persists a replayed completed step's globalState and state mutations once", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-global-state-once-"));
    let shouldFail = true;
    const laterStep = step({ id: "later" }).do(async () => {
      if (shouldFail) {
        throw new Error("later step failed");
      }
      return done({
        g: await globalState.get<number>("g"),
        h: await globalState.get<number>("h"),
        s: await state.get<number>("s"),
      });
    });
    const firstStep = step({ id: "first" }).do(async () => {
      await globalState.set("g", ((await globalState.get<number>("g")) ?? 0) + 1);
      await globalState.update<number>("h", (current) => (current ?? 0) + 1);
      await state.set("s", ((await state.get<number>("s")) ?? 0) + 1);
      return laterStep({});
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "retry-global-state-once-workflow",
      start(input) {
        return firstStep(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: {},
      runName: "retry-global-state-once",
      cwd,
    });
    expect(failed.status).toBe("failure");
    await expect(readFile(join(failed.runDir, "global-state.json"), "utf8")).resolves.toContain(
      '"g": 1',
    );

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(retried.output).toEqual({ g: 1, h: 1, s: 1 });
    expect(JSON.parse(await readFile(join(failed.runDir, "global-state.json"), "utf8"))).toEqual({
      g: 1,
      h: 1,
    });
    expect(JSON.parse(await readFile(join(failed.runDir, "state.json"), "utf8"))).toEqual({
      s: 1,
    });
  });

  it("manual retry restores persisted globalState when replay validation fails", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-restore-global-state-"));
    const runName = "retry-restore-global-state";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "global-state.json"),
      `${JSON.stringify({ g: 11, h: 22 }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "state.json"),
      `${JSON.stringify({ token: "original" }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        event({
          id: "workflow-started",
          runId: runName,
          workflowId: "retry-restore-global-state-workflow",
          type: "workflow.started",
          payload: { input: {} },
        }),
        event({
          id: "prepare-started",
          runId: runName,
          workflowId: "retry-restore-global-state-workflow",
          stepId: "prepare",
          type: "step.started",
        }),
        event({
          id: "prepare-completed",
          runId: runName,
          workflowId: "retry-restore-global-state-workflow",
          stepId: "prepare",
          type: "step.completed",
        }),
        event({
          id: "work-started",
          runId: runName,
          workflowId: "retry-restore-global-state-workflow",
          stepId: "work",
          type: "step.started",
        }),
      ]
        .map((persistedEvent) => JSON.stringify(persistedEvent))
        .join("\n")}\n`,
      "utf8",
    );

    const workflow: Workflow<Record<string, never>, { g: number }> = {
      id: "retry-restore-global-state-workflow",
      inputShape: {},
      outputShape: { g: "number" },
      start(input) {
        return step({ id: "prepare" }).do(async () => {
          await globalState.set("g", 12);
          await globalState.update<number>("h", (current) => (current ?? 0) + 1);
          await state.set("token", "mutated-during-replay");
          return done({ g: 12 });
        })(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" }, cwd });

    expect(retried.status).toBe("failure");
    expect(JSON.parse(await readFile(join(runDir, "global-state.json"), "utf8"))).toEqual({
      g: 11,
      h: 22,
    });
    await expect(readFile(join(runDir, "state.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ token: "original" }, null, 2)}\n`,
    );
  });

  it("manual retry targets a step that returned fail", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-fail-node-"));
    let shouldFail = true;

    const workflow: Workflow<Record<string, never>, { reviewed: boolean }> = {
      id: "retry-fail-node-workflow",
      inputShape: {},
      outputShape: { reviewed: "boolean" },
      start(input) {
        return step({ id: "review" }).do(async () => {
          if (shouldFail) {
            return fail({ code: "review_rejected", message: "review rejected" });
          }

          return done({ reviewed: true });
        })(input);
      },
    };

    const failed = await runWorkflow({ workflow, input: {}, runName: "retry-fail-node", cwd });

    expect(failed.status).toBe("failure");
    expect(eventTypes(failed.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(failed.events)[2]).toMatchObject({
      type: "step.failed",
      stepId: "review",
      payload: { failure: { code: "review_rejected", message: "review rejected" } },
    });
    expect(withoutBranchStateEvents(failed.events)[3]).toMatchObject({ type: "workflow.failed" });

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }

    expect(retried.output).toEqual({ reviewed: true });
    expect(eventOfType(retried.events, "workflow.retryStarted")).toMatchObject({
      type: "workflow.retryStarted",
      payload: {
        retryKind: "manual",
        retriedStepId: "review",
        sourceFailureEventId: withoutBranchStateEvents(failed.events)[2]?.id,
        sourceFailureReplayPosition: 4,
      },
    });
  });

  it("manual retry targets a prompt step whose continuation returned fail", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-prompt-fail-node-"));
    let shouldFail = true;
    let agentAttempts = 0;

    const workflow: Workflow<{ task: string }, { reviewed: boolean }> = {
      id: "retry-prompt-fail-node-workflow",
      inputShape: { task: "string" },
      outputShape: { reviewed: "boolean" },
      agents: { reviewer: { size: "small" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { approved: "boolean" },
            agent: "reviewer",
          })
          .do((output: { approved: boolean }) => {
            if (shouldFail) {
              return fail({ code: "review_rejected", message: "review rejected" });
            }

            return done({ reviewed: output.approved });
          })(input);
      },
    };

    const trailstepConfig = parseTrailStepConfig({
      version: 1,
      customProviders: { worker: { binary: "worker-agent" } },
      agents: { small: [{ provider: "worker" }] },
    });

    const failed = await runWorkflow({
      workflow,
      input: { task: "prompt retry" },
      runName: "retry-prompt-fail-node",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        agentAttempts += 1;
        await writeFile(request.outputFile, JSON.stringify({ approved: true }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(failed.status).toBe("failure");
    expect(eventTypes(failed.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "step.failed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(failed.events)[8]).toMatchObject({
      type: "step.failed",
      stepId: "review",
      payload: { failure: { code: "review_rejected", message: "review rejected" } },
    });
    expect(withoutBranchStateEvents(failed.events)[9]).toMatchObject({ type: "workflow.failed" });

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        agentAttempts += 1;
        await writeFile(request.outputFile, JSON.stringify({ approved: true }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }

    expect(retried.output).toEqual({ reviewed: true });
    expect(agentAttempts).toBe(2);
    expect(eventTypes(retried.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "step.failed",
      "workflow.failed",
      "workflow.retryStarted",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "workflow.completed",
    ]);
    expect(eventOfType(retried.events, "workflow.retryStarted")).toMatchObject({
      type: "workflow.retryStarted",
      payload: {
        retryKind: "manual",
        retriedStepId: "review",
        sourceFailureEventId: withoutBranchStateEvents(failed.events)[8]?.id,
        sourceFailureReplayPosition: 10,
      },
    });
  });

  it("manual retry ignores completed events from earlier resolved failed attempts", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-resolved-completions-"));
    let shouldFailReview = true;
    let shouldFailPublish = true;
    let agentAttempts = 0;
    const reviewDocumentPaths: string[] = [];

    const workflow: Workflow<{ task: string }, { result: string }> = {
      id: "retry-resolved-completions-workflow",
      inputShape: { task: "string" },
      outputShape: { result: "string" },
      agents: { reviewer: { size: "small" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { action: "string" },
            agent: "reviewer",
          })
          .do(async (output: { action: string }) => {
            if (shouldFailReview) {
              return fail({ code: "review_rejected", message: "review rejected" });
            }

            const reviewDocument = await document(`review action ${output.action}`);
            reviewDocumentPaths.push(reviewDocument.path);

            if (output.action === "stop") {
              return done({ result: "stopped" });
            }

            return step({ id: "publish" }).do(() => {
              if (shouldFailPublish) {
                throw new Error("publish unavailable");
              }

              return done({ result: "published" });
            })({});
          })(input);
      },
    };

    const trailstepConfig = parseTrailStepConfig({
      version: 1,
      customProviders: { worker: { binary: "worker-agent" } },
      agents: { small: [{ provider: "worker" }] },
    });
    const runAgent = async (request: { readonly outputFile: string }) => {
      agentAttempts += 1;
      await writeFile(
        request.outputFile,
        JSON.stringify({ action: agentAttempts === 1 ? "stop" : "continue" }),
        "utf8",
      );
      return { exitCode: 0 };
    };

    const failedReview = await runWorkflow({
      workflow,
      input: { task: "resolved completion retry" },
      runName: "retry-resolved-completions",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: runAgent,
    });

    expect(failedReview.status).toBe("failure");
    expect(eventTypes(failedReview.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "step.failed",
      "workflow.failed",
    ]);

    shouldFailReview = false;
    const failedPublish = await runWorkflow({
      workflow,
      retry: { runDir: failedReview.runDir, kind: "manual" },
      trailstepConfig,
      workingAgentProcessRunner: runAgent,
    });

    expect(failedPublish.status).toBe("failure");
    expect(eventTypes(failedPublish.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "step.failed",
      "workflow.failed",
      "workflow.retryStarted",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);

    shouldFailPublish = false;
    const retriedPublish = await runWorkflow({
      workflow,
      retry: { runDir: failedReview.runDir, kind: "manual" },
      trailstepConfig,
      workingAgentProcessRunner: runAgent,
    });

    expect(retriedPublish.status).toBe("success");
    if (retriedPublish.status !== "success") {
      throw new Error(retriedPublish.failure.message);
    }
    expect(retriedPublish.output).toEqual({ result: "published" });
    expect(agentAttempts).toBe(2);
    expect(reviewDocumentPaths).toEqual([
      join(failedReview.runDir, "steps", "0002-review", "document-1.md"),
      join(failedReview.runDir, "steps", "0002-review", "document-1.md"),
    ]);
  });

  it("manual retry appends events with ids unique from existing events", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-event-ids-"));
    const runName = "retry-event-ids";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const persistedEvents: readonly Event[] = [
      {
        id: "evt_1",
        runId: runName,
        workflowId: "retry-event-ids-workflow",
        timestamp: "2026-01-01T00:00:00.000Z",
        schemaVersion: "v0",
        type: "workflow.started",
        payload: { input: {} },
      },
      {
        id: "evt_2",
        runId: runName,
        workflowId: "retry-event-ids-workflow",
        stepId: "review",
        timestamp: "2026-01-01T00:00:01.000Z",
        schemaVersion: "v0",
        type: "step.started",
        payload: {},
      },
      {
        id: "evt_3",
        runId: runName,
        workflowId: "retry-event-ids-workflow",
        stepId: "review",
        timestamp: "2026-01-01T00:00:02.000Z",
        schemaVersion: "v0",
        type: "step.failed",
        payload: { failure: { code: "review_rejected", message: "review rejected" } },
      },
      {
        id: "evt_4",
        runId: runName,
        workflowId: "retry-event-ids-workflow",
        timestamp: "2026-01-01T00:00:03.000Z",
        schemaVersion: "v0",
        type: "workflow.failed",
        payload: { failure: { code: "review_rejected", message: "review rejected" } },
      },
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${persistedEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );

    const workflow: Workflow<Record<string, never>, { reviewed: boolean }> = {
      id: "retry-event-ids-workflow",
      inputShape: {},
      outputShape: { reviewed: "boolean" },
      start(input) {
        return step({ id: "review" }).do(async () => done({ reviewed: true }))(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" } });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(eventTypes(retried.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
      "workflow.retryStarted",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
    expect(new Set(retried.events.map((event) => event.id)).size).toBe(retried.events.length);
  });

  it("manual retry reports historical workflow failures without step metadata clearly", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-historical-workflow-failure-"));
    const runName = "retry-historical-workflow-failure";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const persistedEvents: readonly Event[] = [
      {
        id: "workflow-started",
        runId: runName,
        workflowId: "retry-historical-workflow-failure",
        timestamp: "2026-01-01T00:00:00.000Z",
        schemaVersion: "v0",
        type: "workflow.started",
        payload: { input: {} },
      },
      {
        id: "workflow-failed",
        runId: runName,
        workflowId: "retry-historical-workflow-failure",
        timestamp: "2026-01-01T00:00:01.000Z",
        schemaVersion: "v0",
        type: "workflow.failed",
        payload: { failure: { code: "review_rejected", message: "review rejected" } },
      },
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${persistedEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );

    const workflow: Workflow<Record<string, never>, { reviewed: boolean }> = {
      id: "retry-historical-workflow-failure",
      inputShape: {},
      outputShape: { reviewed: "boolean" },
      start(input) {
        return step({ id: "review" }).do(async () => done({ reviewed: true }))(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" } });

    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("Expected retry to fail.");
    }
    expect(retried.failure).toEqual({
      code: "retry_target_not_failed",
      message:
        "Workflow failure has no associated step ID. This run may use unsupported historical retry metadata.",
    });
  });

  it("manual retry resumes a run whose latest persisted event is a dangling step.started", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-dangling-"));
    const runName = "retry-dangling";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const persistedEvents: readonly Event[] = [
      {
        id: "workflow-started",
        runId: runName,
        workflowId: "retry-dangling-workflow",
        timestamp: "2026-01-01T00:00:00.000Z",
        schemaVersion: "v0",
        type: "workflow.started",
        payload: { input: {} },
      },
      {
        id: "review-started",
        runId: runName,
        workflowId: "retry-dangling-workflow",
        stepId: "review",
        timestamp: "2026-01-01T00:00:01.000Z",
        schemaVersion: "v0",
        type: "step.started",
        payload: {},
      },
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${persistedEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );

    const documentPaths: string[] = [];
    const workflow: Workflow<Record<string, never>, { reviewed: boolean }> = {
      id: "retry-dangling-workflow",
      inputShape: {},
      outputShape: { reviewed: "boolean" },
      start(input) {
        return step({ id: "review" }).do(async () => {
          const attemptDoc = await document("retried dangling attempt");
          documentPaths.push(attemptDoc.path);
          return done({ reviewed: true });
        })(input);
      },
    };

    const retried = await runWorkflow({
      workflow,
      retry: { runDir, kind: "manual" },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }

    expect(retried.runDir).toBe(runDir);
    expect(retried.output).toEqual({ reviewed: true });
    expect(documentPaths[0]).toBe(join(runDir, "steps", "0002-review", "document-1.md"));
    await expect(readFile(documentPaths[0] ?? "", "utf8")).resolves.toBe(
      "retried dangling attempt",
    );
    expect(eventTypes(retried.events)).toEqual([
      "workflow.started",
      "step.started",
      "workflow.retryStarted",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
    expect(eventOfType(retried.events, "workflow.retryStarted")).toMatchObject({
      type: "workflow.retryStarted",
      payload: {
        retryKind: "manual",
        retriedStepId: "review",
        sourceFailureEventId: "review-started",
        sourceFailureReplayPosition: 1,
      },
    });
    expect(withoutBranchStateEvents(retried.events)[3]).toMatchObject({
      type: "step.started",
      stepId: "review",
    });
  });

  it("manual retry targets dangling second implement-story with paired repeated-id replay", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-repeated-story-dangling-"));
    const runName = "retry-repeated-story-dangling";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const workflowId = "retry-repeated-story-dangling-workflow";
    const persistedEvents: readonly Event[] = [
      event({
        id: "workflow-started",
        runId: runName,
        workflowId,
        type: "workflow.started",
        payload: { input: {} },
      }),
      event({
        id: "router-1-started",
        runId: runName,
        workflowId,
        stepId: "story-router",
        type: "step.started",
      }),
      event({
        id: "router-1-completed",
        runId: runName,
        workflowId,
        stepId: "story-router",
        type: "step.completed",
      }),
      event({
        id: "implement-1-started",
        runId: runName,
        workflowId,
        stepId: "implement-story",
        type: "step.started",
      }),
      event({
        id: "implement-1-wait",
        runId: runName,
        workflowId,
        stepId: "implement-story",
        type: "wait.satisfied",
        payload: { waitId: "check-0", output: { story: 1 } },
      }),
      event({
        id: "implement-1-completed",
        runId: runName,
        workflowId,
        stepId: "implement-story",
        type: "step.completed",
      }),
      event({
        id: "review-1-started",
        runId: runName,
        workflowId,
        stepId: "review-story-implementation",
        type: "step.started",
      }),
      event({
        id: "review-1-completed",
        runId: runName,
        workflowId,
        stepId: "review-story-implementation",
        type: "step.completed",
      }),
      event({
        id: "commit-1-started",
        runId: runName,
        workflowId,
        stepId: "commit-story",
        type: "step.started",
      }),
      event({
        id: "commit-1-completed",
        runId: runName,
        workflowId,
        stepId: "commit-story",
        type: "step.completed",
      }),
      event({
        id: "router-2-started",
        runId: runName,
        workflowId,
        stepId: "story-router",
        type: "step.started",
      }),
      event({
        id: "router-2-completed",
        runId: runName,
        workflowId,
        stepId: "story-router",
        type: "step.completed",
      }),
      event({
        id: "implement-2-started",
        runId: runName,
        workflowId,
        stepId: "implement-story",
        type: "step.started",
      }),
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${persistedEvents.map((persistedEvent) => JSON.stringify(persistedEvent)).join("\n")}\n`,
      "utf8",
    );

    let implementCalls = 0;
    const seenWaitStories: number[] = [];
    const workflow: Workflow<Record<string, never>, { story: number }> = {
      id: workflowId,
      inputShape: {},
      outputShape: { story: "number" },
      start(input) {
        let route: (routeInput: Record<string, never>) => ContinuationResult<{ story: number }>;
        const commit = step({ id: "commit-story" }).do(() => route({}));
        const review = step({ id: "review-story-implementation" }).do(() => commit({}));
        const implement = step({ id: "implement-story" })
          .wait(async ({ wait }) => wait.done({ story: implementCalls + 1 }), {
            output: { story: "number" },
          })
          .do(({ waits }) => {
            const story = waits["check-0"]?.story;
            if (typeof story !== "number") {
              throw new Error("missing implement wait story");
            }
            seenWaitStories.push(story);
            implementCalls += 1;
            return story < 2 ? review({}) : done({ story });
          });
        route = step({ id: "story-router" }).do(() => implement({}));
        return route(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" } });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(retried.output).toEqual({ story: 2 });
    expect(seenWaitStories).toEqual([1, 2]);
    expect(eventOfType(retried.events, "workflow.retryStarted")).toMatchObject({
      type: "workflow.retryStarted",
      payload: {
        retriedStepId: "implement-story",
        sourceFailureEventId: "implement-2-started",
        sourceFailureReplayPosition: 12,
      },
    });
  });

  it("manual retry reconstructs runtime state at a repeated-step retry boundary", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-state-boundary-"));
    let shouldFailSecondStory = true;
    const seenStoryIndexes: number[] = [];

    const workflow: Workflow<{ stories: string[] }, { story: string }> = {
      id: "retry-state-boundary-workflow",
      inputShape: jsonSchema<{ stories: string[] }>({
        type: "object",
        properties: { stories: { type: "array", items: { type: "string" } } },
        required: ["stories"],
        additionalProperties: false,
      }),
      outputShape: { story: "string" },
      start(input) {
        const implementStory = (): ContinuationResult<{ story: string }> =>
          step({ id: "implement-story" }).do(async () => {
            const active = await state.get<{ index: number }>("activeStory");
            const index = active?.index ?? 0;
            seenStoryIndexes.push(index);

            if (index === 1 && shouldFailSecondStory) {
              throw new Error("second story unavailable");
            }

            const story = input.stories[index];
            if (story === undefined) {
              throw new Error(`missing story ${index}`);
            }

            if (index + 1 >= input.stories.length) {
              return done({ story });
            }

            await state.set("activeStory", { index: index + 1 });
            return implementStory();
          })({});

        return implementStory();
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: { stories: ["Story 001", "Story 002"] },
      runName: "retry-state-boundary",
      cwd,
    });

    expect(failed.status).toBe("failure");
    await expect(readFile(join(failed.runDir, "state.json"), "utf8")).resolves.toContain(
      '"index": 1',
    );

    shouldFailSecondStory = false;
    seenStoryIndexes.length = 0;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(retried.output).toEqual({ story: "Story 002" });
    expect(seenStoryIndexes).toEqual([0, 1]);
    expect(eventTypes(retried.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
      "step.started",
      "step.failed",
      "workflow.failed",
      "workflow.retryStarted",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
  });

  it("manual retry targets a dangling repeated implement-green without dropping prior completed attempts", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-repeated-dangling-"));
    const runName = "retry-repeated-dangling";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const persistedEvents: readonly Event[] = [
      event({
        id: "workflow-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        type: "workflow.started",
        payload: { input: {} },
      }),
      event({
        id: "router-1-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "story-router",
        type: "step.started",
      }),
      event({
        id: "router-1-completed",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "story-router",
        type: "step.completed",
      }),
      event({
        id: "implement-1-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "implement-green",
        type: "step.started",
      }),
      event({
        id: "implement-1-completed",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "implement-green",
        type: "step.completed",
      }),
      event({
        id: "router-2-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "story-router",
        type: "step.started",
      }),
      event({
        id: "router-2-completed",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "story-router",
        type: "step.completed",
      }),
      event({
        id: "implement-2-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "implement-green",
        type: "step.started",
      }),
      event({
        id: "implement-2-completed",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "implement-green",
        type: "step.completed",
      }),
      event({
        id: "router-3-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "story-router",
        type: "step.started",
      }),
      event({
        id: "router-3-completed",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "story-router",
        type: "step.completed",
      }),
      event({
        id: "implement-3-started",
        runId: runName,
        workflowId: "retry-repeated-dangling-workflow",
        stepId: "implement-green",
        type: "step.started",
      }),
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${persistedEvents.map((persistedEvent) => JSON.stringify(persistedEvent)).join("\n")}\n`,
      "utf8",
    );

    let implementCalls = 0;
    const workflow: Workflow<Record<string, never>, { attempt: number }> = {
      id: "retry-repeated-dangling-workflow",
      inputShape: {},
      outputShape: { attempt: "number" },
      start(input) {
        let route: (routeInput: Record<string, never>) => ContinuationResult<{ attempt: number }>;
        const implement = step({ id: "implement-green" }).do(() => {
          implementCalls += 1;
          return implementCalls < 3 ? route({}) : done({ attempt: implementCalls });
        });
        route = step({ id: "story-router" }).do(() => implement({}));
        return route(input);
      },
    };

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" } });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(retried.output).toEqual({ attempt: 3 });
    expect(eventOfType(retried.events, "workflow.retryStarted")).toMatchObject({
      type: "workflow.retryStarted",
      payload: {
        retriedStepId: "implement-green",
        sourceFailureEventId: "implement-3-started",
        sourceFailureReplayPosition: 11,
      },
    });
    expect(withoutBranchStateEvents(retried.events).at(-3)).toMatchObject({
      type: "step.started",
      stepId: "implement-green",
    });
  });

  it("manual retry resumes the latest unresolved failure and continues artifact ordinals", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-"));
    let shouldFail = true;
    const documentPaths: string[] = [];

    const workflow: Workflow<Record<string, never>, { reviewed: boolean }> = {
      id: "retry-workflow",
      inputShape: {},
      outputShape: { reviewed: "boolean" },
      start(input) {
        return step({ id: "review" }).do(async () => {
          const attemptDoc = await document(shouldFail ? "failed attempt" : "retried attempt");
          documentPaths.push(attemptDoc.path);
          if (shouldFail) {
            throw new Error("review unavailable");
          }
          return done({ reviewed: true });
        })(input);
      },
    };

    const failed = await runWorkflow({ workflow, input: {}, runName: "retry-me", cwd });

    expect(failed.status).toBe("failure");
    expect(documentPaths[0]).toBe(join(failed.runDir, "steps", "0001-review", "document-1.md"));
    await expect(readFile(documentPaths[0] ?? "", "utf8")).resolves.toBe("failed attempt");

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }

    expect(retried.runId).toBe(failed.runId);
    expect(retried.runDir).toBe(failed.runDir);
    expect(retried.output).toEqual({ reviewed: true });
    expect(documentPaths[1]).toBe(join(failed.runDir, "steps", "0002-review", "document-1.md"));
    await expect(readFile(documentPaths[0] ?? "", "utf8")).resolves.toBe("failed attempt");
    await expect(readFile(documentPaths[1] ?? "", "utf8")).resolves.toBe("retried attempt");
    expect(eventTypes(retried.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
      "workflow.retryStarted",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
    expect(eventOfType(retried.events, "workflow.retryStarted")).toMatchObject({
      type: "workflow.retryStarted",
      payload: {
        retryKind: "manual",
        retriedStepId: "review",
        sourceFailureEventId: withoutBranchStateEvents(failed.events)[2]?.id,
        sourceFailureReplayPosition: 4,
      },
    });
  });

  it("manual retry replays completed wait steps with their satisfied wait outputs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-wait-replay-"));
    const runName = "retry-wait-replay";
    let shouldFail = true;

    const workflow: Workflow<Record<string, never>, { approved: boolean }> = {
      id: "retry-wait-replay-workflow",
      inputShape: {},
      outputShape: { approved: "boolean" },
      start(input) {
        return step({ id: "review" })
          .wait(async ({ wait }) => wait.done({ approved: true }), {
            output: { approved: "boolean" },
          })
          .do(({ waits }) =>
            step({ id: "publish" }).do(() => {
              if (shouldFail) {
                throw new Error("publish unavailable");
              }

              return done({ approved: waits["check-0"]?.approved === true });
            })({}),
          )(input);
      },
    };

    const failed = await runWorkflow({ workflow, input: {}, runName, cwd });

    expect(failed.status).toBe("failure");
    expect(eventTypes(failed.events)).toEqual([
      "workflow.started",
      "step.started",
      "wait.satisfied",
      "step.completed",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }
    expect(retried.output).toEqual({ approved: true });
  });

  it("manual retry writes a failed prompt agent attempt and retried attempt to separate step artifact directories", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-agent-"));
    let agentAttempts = 0;

    const workflow: Workflow<{ task: string }, { notes: string }> = {
      id: "retry-agent-workflow",
      inputShape: { task: "string" },
      outputShape: { notes: "string" },
      agents: { reviewer: { size: "small" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { notes: "string" },
            agent: "reviewer",
          })
          .do((output: { notes: string }) => done(output))(input);
      },
    };

    const trailstepConfig = parseTrailStepConfig({
      version: 1,
      customProviders: { worker: { binary: "worker-agent" } },
      agents: { small: [{ provider: "worker" }] },
    });

    const failed = await runWorkflow({
      workflow,
      input: { task: "artifact retry" },
      runName: "retry-agent",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        agentAttempts += 1;
        await writeFile(
          request.outputFile,
          agentAttempts === 1
            ? JSON.stringify({ notes: "failed agent attempt" })
            : JSON.stringify({ notes: "retried agent attempt" }),
          "utf8",
        );
        return { exitCode: agentAttempts === 1 ? 1 : 0 };
      },
    });

    expect(failed.status).toBe("failure");
    const failedStepDir = join(failed.runDir, "steps", "0001-review");
    await expect(readFile(join(failedStepDir, "prompt.md"), "utf8")).resolves.toContain(
      "Review artifact retry.",
    );
    await expect(readFile(join(failedStepDir, "output.json"), "utf8")).resolves.toBe(
      JSON.stringify({ notes: "failed agent attempt" }),
    );

    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        agentAttempts += 1;
        await writeFile(
          request.outputFile,
          JSON.stringify({ notes: "retried agent attempt" }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(retried.failure.message);
    }

    const retriedStepDir = join(failed.runDir, "steps", "0002-review");
    expect(retried.output).toEqual({ notes: "retried agent attempt" });
    await expect(readFile(join(failedStepDir, "output.json"), "utf8")).resolves.toBe(
      JSON.stringify({ notes: "failed agent attempt" }),
    );
    await expect(readFile(join(retriedStepDir, "prompt.md"), "utf8")).resolves.toContain(
      "Review artifact retry.",
    );
    await expect(readFile(join(retriedStepDir, "output.json"), "utf8")).resolves.toBe(
      JSON.stringify({ notes: "retried agent attempt" }),
    );
    expect(eventTypes(retried.events)).toEqual([
      "workflow.started",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.attemptFailed",
      "step.failed",
      "workflow.failed",
      "workflow.retryStarted",
      "step.started",
      "step.progress",
      "agent.targetSelected",
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
      "step.completed",
      "workflow.completed",
    ]);
  });
  it("retries a failed invoked stage without re-dispatching the completed earlier stage", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-invoked-stage-"));
    let promptDispatches = 0;
    let shouldFail = true;
    const firstStageStep = step({ id: "retry-invoked-first" })
      .prompt<{ value: number }, { value: number }>("First invoked stage.", {
        output: { value: "number" },
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          promptDispatches += 1;
          await tools[0]?.call({ value: 40 });
        },
      })
      .do((output: { value: number }) => done({ value: output.value + 1 }));
    const FirstStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "retry-invoked-stage-first-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStageStep(input);
      },
    });
    const failingStep = step({ id: "retry-invoked-second" }).do((input: { value: number }) => {
      if (shouldFail) {
        return fail({ code: "invoked_stage_failed", message: "invoked stage failed" });
      }
      return done({ value: input.value + 1 });
    });
    const SecondStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "retry-invoked-stage-second-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return failingStep(input);
      },
    });
    const boundary = step({ id: "retry-invoked-boundary" }).do((input: { value: number }) =>
      FirstStage(input).post((output) =>
        step({ id: "retry-invoked-boundary-second" }).do((next: { value: number }) =>
          SecondStage(next),
        )(output),
      ),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "retry-invoked-stage-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "retry-invoked-stage",
      cwd,
    });
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      throw new Error("expected invoked stage failure");
    }
    expect(failed.failure.code).toBe("invoked_stage_failed");
    expect(promptDispatches).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(retried.output).toEqual({ value: 42 });
    expect(promptDispatches).toBe(1);
    expect(
      retried.events.filter(
        (event) => event.type === "step.started" && event.stepId === "retry-invoked-first",
      ),
    ).toHaveLength(1);
  });

  it("rejects a foreign workflow failure identity with retry_workflow_mismatch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-retry-foreign-workflow-"));
    const runName = "retry-foreign-workflow";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const workflowId = "retry-foreign-workflow-composition";
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: workflowId,
      inputShape: {},
      start(input) {
        return step({ id: "foreign-target" }).do(() => done({ ok: true }))(input);
      },
    };
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        event({
          id: "foreign-started",
          runId: runName,
          workflowId,
          type: "workflow.started",
          payload: { input: {} },
        }),
        event({
          id: "foreign-step-started",
          runId: runName,
          workflowId,
          stepId: "foreign-target",
          type: "step.started",
        }),
        event({
          id: "foreign-step-failed",
          runId: runName,
          workflowId: "foreign-workflow",
          stepId: "foreign-target",
          type: "step.failed",
          payload: { failure: { code: "foreign_failed", message: "foreign failure" } },
        }),
        event({
          id: "foreign-workflow-failed",
          runId: runName,
          workflowId,
          type: "workflow.failed",
          payload: { failure: { code: "foreign_failed", message: "foreign failure" } },
        }),
      ]
        .map((persistedEvent) => JSON.stringify(persistedEvent))
        .join("\n")}\n`,
      "utf8",
    );

    const retried = await runWorkflow({ workflow, retry: { runDir, kind: "manual" }, cwd });
    expect(retried.status).toBe("failure");
    if (retried.status !== "failure") {
      throw new Error("expected foreign workflow retry mismatch");
    }
    expect(retried.failure.code).toBe("retry_workflow_mismatch");
  });
});
