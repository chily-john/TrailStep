import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  done,
  fail,
  notify,
  type StepFactory,
  step,
  workflow as workflowInput,
} from "../../../api/authoring.js";
import type { Event } from "../../../contracts/events/events.types.js";
import type { Workflow } from "../../authoring/workflow/workflow.js";
import { readRunEvents } from "../../run-store/artifacts/artifacts.js";
import { findPendingWaitsById, listPendingWaits } from "../../run-store/events/wait-events.js";
import { runWorkflow } from "./run-workflow.js";

async function reportCreatedWorktree(path: string): Promise<void> {
  await notify.progress("Created worktree", { path });
}

function isBranchStateEvent(event: Event): boolean {
  return event.type === "branch.created" || event.type === "branch.statusChanged";
}

function withoutBranchStateEvents(events: readonly Event[]): readonly Event[] {
  return events.filter((event) => !isBranchStateEvent(event));
}

describe("runWorkflow runtime front-door", () => {
  it("lets steps read immutable workflow input through the ambient workflow API", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-workflow-input-"));
    type Input = { task: string; nested: { count: number } };
    const typedWorkflow = workflowInput.withInput<Input>();
    const workflow: Workflow<Input, { task: string; count: number }> = {
      id: "ambient-workflow-input",
      input: {
        validate: (value): value is Input => typeof value === "object" && value !== null,
        diagnostics: () => [],
        assert: (value) => value as Input,
        jsonSchema: { type: "object" },
      },
      outputShape: { task: "string", count: "number" },
      start(input) {
        return step({ id: "read-input" }).do(async () => {
          const fullInput = await workflowInput.input<Input>();
          const directTask = await workflowInput.inputValue<Input, "task">("task");
          const task = await typedWorkflow.inputValue("task");
          try {
            (fullInput as { nested: { count: number } }).nested.count = 99;
          } catch {
            // Frozen input throws in strict ESM; either way, source input must remain unchanged.
          }
          const reread = await typedWorkflow.input();
          return done({ task: `${directTask}:${task}`, count: reread.nested.count });
        })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "Investigate", nested: { count: 1 } },
      runName: "ambient-workflow-input-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ task: "Investigate:Investigate", count: 1 });
  });

  it("stages the creation workflow.started event and ends terminal without a track", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-initial-track-"));
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "initial-track-transition",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "increment" }).do((current: { value: number }) =>
          done({ value: current.value + 1 }),
        )(input);
      },
    };

    let eventsAtStarted: readonly Event[] | undefined;
    let eventsAtFirstStep: readonly Event[] | undefined;
    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "initial-track-transition-run",
      cwd,
      eventSink: async (event) => {
        const runDir = join(cwd, ".trailstep", "runs", event.runId);
        if (event.type === "workflow.started") {
          eventsAtStarted = await readRunEvents(runDir);
        }
        if (event.type === "step.started" && eventsAtFirstStep === undefined) {
          eventsAtFirstStep = await readRunEvents(runDir);
        }
      },
    });

    expect(eventsAtStarted?.map((event) => event.type)).toEqual(["workflow.started"]);
    expect(eventsAtStarted?.[0]).toMatchObject({
      runId: "initial-track-transition-run",
      workflowId: workflow.id,
      payload: { input: { value: 1 } },
    });
    expect(eventsAtFirstStep?.[0]?.type).toBe("workflow.started");
    expect(eventsAtFirstStep?.map((event) => event.type)).toContain("step.started");
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const persisted = await readRunEvents(result.runDir);
    expect(persisted.map((event) => event.type)).toContain("workflow.completed");
    await expect(stat(join(result.runDir, "track.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("accepts an already-flattened non-empty TrailStepConfig without reparsing it as raw entries", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-flattened-config-"));
    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "flattened-config-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "small" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            agent: "reviewer",
            output: { answer: "string" },
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "flattened config" },
      runName: "flattened-config-run",
      cwd,
      trailstepConfig: {
        version: 1,
        customProviders: { local: { binary: "local-agent" } },
        agents: { small: [{ provider: "local", model: "fast" }] },
      },
      workingAgentProcessRunner: async (request) => {
        await writeFile(request.outputFile, JSON.stringify({ answer: request.model }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ answer: "fast" });
  });

  it("removes the fresh run directory when pre-lock setup rejects invalid config", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-invalid-config-"));
    const workflow: Workflow<{ value: number }, { ok: boolean }> = {
      id: "invalid-config-pre-lock",
      inputShape: { value: "number" },
      outputShape: { ok: "boolean" },
      start() {
        return done({ ok: true });
      },
    };

    await expect(
      runWorkflow({
        workflow,
        input: { value: 1 },
        runName: "invalid-config-run",
        cwd,
        trailstepConfig: { version: 1, agents: { broken: "not-an-array" } } as never,
      }),
    ).rejects.toMatchObject({
      failure: { code: "validation_failed", message: "Invalid .trailstep/config.json." },
    });

    await expect(stat(join(cwd, ".trailstep", "runs", "invalid-config-run"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    await expect(readdir(join(cwd, ".trailstep", "runs"))).resolves.toEqual([]);
  });

  it("persists durable step.display events", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-display-"));
    const workflow: Workflow<{ task: string }, { ok: boolean }> = {
      id: "display-events",
      inputShape: { task: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return step({ id: "prepare" })
          .display(({ input }) => ({
            message: `Preparing ${input.task}`,
            data: { task: input.task },
          }))
          .do(() => done({ ok: true }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "worktree" },
      runName: "display-events-run",
      cwd,
    });

    expect(result.status).toBe("success");
    const contents = await readFile(join(result.runDir, "events.jsonl"), "utf8");
    const persistedEvents = contents
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Event);

    const lifecycleEvents = withoutBranchStateEvents(persistedEvents);
    expect(lifecycleEvents.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.display",
      "step.completed",
      "workflow.completed",
    ]);
    expect(lifecycleEvents[2]).toMatchObject({
      stepId: "prepare",
      payload: {
        message: "Preparing worktree",
        level: "info",
        data: { task: "worktree" },
        phaseIndex: 0,
      },
    });
  });

  it("persists terminal messages on workflow completed and failed events", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-terminal-message-"));
    const completeWorkflow: Workflow<{ task: string }, { ok: boolean }> = {
      id: "complete-message-events",
      inputShape: { task: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return done({ ok: true }, { message: `Completed ${input.task}` });
      },
    };
    const failWorkflow: Workflow<{ task: string }, { ok: boolean }> = {
      id: "fail-message-events",
      inputShape: { task: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return fail(
          { code: "task_failed", message: `Failed ${input.task}` },
          { message: `Cannot complete ${input.task}` },
        );
      },
    };

    const completed = await runWorkflow({
      workflow: completeWorkflow,
      input: { task: "handoff" },
      runName: "complete-message-run",
      cwd,
    });
    const failed = await runWorkflow({
      workflow: failWorkflow,
      input: { task: "handoff" },
      runName: "fail-message-run",
      cwd,
    });

    expect(completed.events.at(-1)).toMatchObject({
      type: "workflow.completed",
      payload: { output: { ok: true }, message: "Completed handoff" },
    });
    expect(failed.events.at(-1)).toMatchObject({
      type: "workflow.failed",
      payload: {
        failure: { code: "task_failed", message: "Failed handoff" },
        message: "Cannot complete handoff",
      },
    });
  });

  it("persists durable notify events emitted by code steps and helpers", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-notify-"));
    const workflow: Workflow<{ path: string }, { ok: boolean }> = {
      id: "notify-events",
      inputShape: { path: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return step({ id: "prepare" }).do(
          async (stepInput: { readonly path: string } & Record<string, unknown>) => {
            const { path } = stepInput;
            await notify.progress("Preparing worktree", { path });
            await reportCreatedWorktree(path);
            await notify.warning("Validation failed, retrying");
            await notify.artifact("Research notes", {
              path: "notes.md",
              mediaType: "text/markdown",
              data: { source: "research" },
            });
            return done({ ok: true });
          },
        )(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { path: "feature-worktree" },
      runName: "notify-events-run",
      cwd,
    });

    expect(result.status).toBe("success");
    const contents = await readFile(join(result.runDir, "events.jsonl"), "utf8");
    const persistedEvents = contents
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Event);

    const lifecycleEvents = withoutBranchStateEvents(persistedEvents);
    expect(lifecycleEvents.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.progress",
      "step.progress",
      "step.warning",
      "step.artifact",
      "step.completed",
      "workflow.completed",
    ]);
    expect(lifecycleEvents[2]).toMatchObject({
      stepId: "prepare",
      payload: { message: "Preparing worktree", data: { path: "feature-worktree" } },
    });
    expect(lifecycleEvents[3]).toMatchObject({
      stepId: "prepare",
      payload: { message: "Created worktree", data: { path: "feature-worktree" } },
    });
    expect(lifecycleEvents[4]).toMatchObject({
      stepId: "prepare",
      payload: { message: "Validation failed, retrying" },
    });
    expect(lifecycleEvents[5]).toMatchObject({
      stepId: "prepare",
      payload: {
        name: "Research notes",
        path: "notes.md",
        mediaType: "text/markdown",
        data: { source: "research" },
      },
    });
  });

  it("throws clearly when notify is called outside a TrailStep run", async () => {
    await expect(notify.progress("No active run")).rejects.toThrow(
      "notify.* called outside an active TrailStep run.",
    );
  });

  it("pauses at a wait before a prompt without dispatching the prompt", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-wait-before-prompt-"));
    const workflow: Workflow<{ task: string }, { ok: boolean }> = {
      id: "wait-before-prompt",
      inputShape: { task: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return step({ id: "publish" })
          .wait({
            id: "approval",
            kind: "input",
            message: "Approve this change?",
            output: { approved: "boolean" },
          })
          .prompt("This should not run.", {
            output: { ok: "boolean" },
            adapter: async () => {
              throw new Error("prompt should not run before wait is answered");
            },
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "release" },
      runName: "wait-before-prompt-run",
      cwd,
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected workflow to wait.");
    }
    expect(result.wait).toEqual({
      stepId: "publish",
      waitId: "approval",
      kind: "input",
      message: "Approve this change?",
      artifactPaths: {
        requestFile: "steps/0001-publish/waits/approval/request.json",
        answerFile: "steps/0001-publish/waits/approval/answer.json",
      },
    });
    await expect(
      readFile(join(result.runDir, result.wait.artifactPaths.requestFile), "utf8"),
    ).resolves.toContain("Approve this change?");
    expect(result.events.map((event) => event.type)).toEqual([
      "workflow.started",
      "branch.created",
      "branch.statusChanged",
      "step.started",
      "wait.started",
      "branch.statusChanged",
    ]);
  });

  it("pauses at a wait after a prompt and lets the wait callback read prompt output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-wait-after-prompt-"));
    const workflow: Workflow<{ task: string }, { final: string }> = {
      id: "wait-after-prompt",
      inputShape: { task: "string" },
      outputShape: { final: "string" },
      start(input) {
        return step({ id: "draft" })
          .prompt<{ task: string }, { draft: string }>(({ input }) => `Draft ${input.task}.`, {
            output: { draft: "string" },
            adapter: async ({ messages, tools }) => {
              // Round 1: work prompt
              // Round 2: output prompt
              if (messages.length === 1) {
                return;
              }
              await tools[0]?.call({ draft: "v1" });
            },
          })
          .wait(({ output }) => ({
            id: "approval",
            kind: "input",
            message: `Approve ${output.draft}?`,
            output: { approved: "boolean" },
          }))
          .do((context) => {
            const waitContext = context as unknown as {
              readonly output: { readonly draft: string };
              readonly waits: { readonly approval?: { readonly approved?: boolean } };
            };
            return done({
              final: `${waitContext.output.draft}:${String(waitContext.waits.approval?.approved)}`,
            });
          })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "copy" },
      runName: "wait-after-prompt-run",
      cwd,
    });

    expect(result.status).toBe("waiting");
    if (result.status !== "waiting") {
      throw new Error("Expected workflow to wait.");
    }
    expect(result.wait.message).toBe("Approve v1?");
    expect(result.events.map((event) => event.type)).toEqual([
      "workflow.started",
      "branch.created",
      "branch.statusChanged",
      "step.started",
      "agent.toolCall",
      "step.completed",
      "wait.started",
      "branch.statusChanged",
    ]);
  });

  it("completes a check wait immediately", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-done-"));
    let checkCalls = 0;
    const workflow: Workflow<{ sha: string }, { status: string; url: string }> = {
      id: "check-wait-done",
      inputShape: { sha: "string" },
      outputShape: { status: "string", url: "string" },
      start(input) {
        return step({ id: "ci" })
          .wait(
            async ({ input, wait }) => {
              checkCalls += 1;
              return wait.done({ status: "passed", url: `https://ci.example/${input.sha}` });
            },
            { output: { status: "string", url: "string" } },
          )
          .do(({ waits }) => {
            const result = waits["check-0"] as { status: string; url: string } | undefined;
            return done({ status: result?.status ?? "missing", url: result?.url ?? "missing" });
          })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { sha: "abc123" },
      runName: "check-wait-done-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(checkCalls).toBe(1);
    expect(result.output).toEqual({ status: "passed", url: "https://ci.example/abc123" });
    expect(result.events.map((event) => event.type)).toEqual([
      "workflow.started",
      "branch.created",
      "branch.statusChanged",
      "step.started",
      "wait.satisfied",
      "step.completed",
      "branch.statusChanged",
      "workflow.completed",
    ]);
    expect(result.events.find((event) => event.type === "wait.satisfied")).toMatchObject({
      payload: { waitId: "check-0", kind: "check", output: result.output },
    });
  });

  it("reruns a pending check wait on continue and completes later", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-pending-"));
    let checkCalls = 0;
    const workflow: Workflow<{ sha: string }, { status: string }> = {
      id: "check-wait-pending",
      inputShape: { sha: "string" },
      outputShape: { status: "string" },
      start(input) {
        return step({ id: "ci" })
          .wait(
            async ({ wait }) => {
              checkCalls += 1;
              if (checkCalls === 1) {
                return wait.pending({
                  id: "ci",
                  message: "Waiting for CI to pass",
                  retryAfterSeconds: 30,
                });
              }

              return wait.done({ status: "passed" });
            },
            { output: { status: "string" } },
          )
          .do(({ waits }) => done({ status: String(waits.ci?.status) }))(input);
      },
    };

    const first = await runWorkflow({
      workflow,
      input: { sha: "abc123" },
      runName: "check-wait-pending-run",
      cwd,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected first run to wait.");
    }
    expect(checkCalls).toBe(1);
    expect(first.wait).toMatchObject({
      stepId: "ci",
      waitId: "ci",
      message: "Waiting for CI to pass",
    });
    expect(first.events.filter((event) => event.type === "wait.started").at(-1)).toMatchObject({
      type: "wait.started",
      payload: { kind: "check", retryAfterSeconds: 30 },
    });
    await expect(
      readFile(join(first.runDir, first.wait.artifactPaths.requestFile), "utf8"),
    ).resolves.toContain('"retryAfterSeconds": 30');

    const second = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(second.failure.message);
    }
    expect(checkCalls).toBe(2);
    expect(second.output).toEqual({ status: "passed" });
    expect(withoutBranchStateEvents(second.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "wait.started",
      "workflow.resumed",
      "wait.satisfied",
      "step.completed",
      "workflow.completed",
    ]);
  });

  it("keeps exactly one live pending wait when a check wait stays pending on continue", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-repark-"));
    let checkCalls = 0;
    const workflow: Workflow<{ sha: string }, { status: string }> = {
      id: "check-wait-repark",
      inputShape: { sha: "string" },
      outputShape: { status: "string" },
      start(input) {
        return step({ id: "ci" })
          .wait(
            async ({ wait }) => {
              checkCalls += 1;
              if (checkCalls === 1) {
                return wait.pending({
                  id: "ci",
                  message: "Waiting for CI",
                  retryAfterSeconds: 30,
                });
              }
              if (checkCalls === 2) {
                return wait.pending({
                  id: "ci-next",
                  message: "Still waiting for CI",
                  retryAfterSeconds: 45,
                });
              }
              return wait.done({ status: "passed" });
            },
            { output: { status: "string" } },
          )
          .do(({ waits }) => done({ status: String(waits["ci-next"]?.status) }))(input);
      },
    };

    const first = await runWorkflow({
      workflow,
      input: { sha: "abc123" },
      runName: "check-wait-repark-run",
      cwd,
    });
    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected first run to wait.");
    }
    expect(listPendingWaits(first.events).map((event) => event.payload.waitId)).toEqual(["ci"]);

    const second = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });
    expect(second.status).toBe("waiting");
    if (second.status !== "waiting") {
      throw new Error("Expected continued check wait to park again.");
    }
    expect(second.wait).toMatchObject({
      stepId: "ci",
      waitId: "ci-next",
      kind: "check",
      message: "Still waiting for CI",
      retryAfterSeconds: 45,
    });
    expect(listPendingWaits(second.events).map((event) => event.payload.waitId)).toEqual([
      "ci-next",
    ]);
    expect(findPendingWaitsById(second.events, "ci")).toEqual([]);
    expect(findPendingWaitsById(second.events, "ci-next")).toHaveLength(1);
    await expect(
      readFile(join(second.runDir, second.wait.artifactPaths.requestFile), "utf8"),
    ).resolves.toContain('"retryAfterSeconds": 45');

    const third = await runWorkflow({
      workflow,
      continue: { runDir: second.runDir },
      cwd,
    });
    expect(third.status).toBe("success");
    if (third.status !== "success") {
      throw new Error(third.failure.message);
    }
    expect(checkCalls).toBe(3);
    expect(listPendingWaits(third.events)).toEqual([]);
    expect(third.events.filter((event) => event.type === "wait.satisfied").at(-1)).toMatchObject({
      stepId: "ci",
      payload: {
        waitId: "ci-next",
        kind: "check",
        message: "Still waiting for CI",
        phaseIndex: 0,
        output: { status: "passed" },
      },
    });
  });

  it("turns thrown check wait errors into clear failures", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-error-"));
    const workflow: Workflow<{ sha: string }, { ok: boolean }> = {
      id: "check-wait-error",
      inputShape: { sha: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return step({ id: "ci" })
          .wait(
            async () => {
              throw new Error("CI API unavailable");
            },
            { output: { ok: "boolean" } },
          )
          .do(() => done({ ok: true }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { sha: "abc123" },
      runName: "check-wait-error-run",
      cwd,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected check wait to fail.");
    }
    expect(result.failure.message).toContain("CI API unavailable");
    expect(result.events.map((event) => event.type)).toEqual([
      "workflow.started",
      "branch.created",
      "branch.statusChanged",
      "step.started",
      "wait.failed",
      "step.failed",
      "branch.statusChanged",
      "workflow.failed",
    ]);
  });

  it("resolves the parked check wait when its retry fails", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-failed-"));
    let checkCalls = 0;
    const workflow: Workflow<{ sha: string }, { ok: boolean }> = {
      id: "check-wait-failed-resolution",
      inputShape: { sha: "string" },
      outputShape: { ok: "boolean" },
      start(input) {
        return step({ id: "ci" })
          .wait(
            async ({ wait }) => {
              checkCalls += 1;
              if (checkCalls === 1) {
                return wait.pending({ id: "ci", message: "Waiting for CI" });
              }
              throw new Error("CI API unavailable");
            },
            { output: { ok: "boolean" } },
          )
          .do(() => done({ ok: true }))(input);
      },
    };

    const first = await runWorkflow({
      workflow,
      input: { sha: "abc123" },
      runName: "check-wait-failed-resolution-run",
      cwd,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected the first run to wait.");
    }
    expect(first.wait.waitId).toBe("ci");

    const second = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });

    expect(second.status).toBe("failure");
    if (second.status !== "failure") {
      throw new Error("Expected the continued run to fail.");
    }
    const started = second.events.find((event) => event.type === "wait.started");
    const failed = second.events.find((event) => event.type === "wait.failed");
    // The failure resolves the same wait the start parked: same waitId and
    // the same artifact identity, which is what waitEventKey matches on.
    expect(failed?.payload.waitId).toBe(started?.payload.waitId);
    expect(failed?.payload.artifactPaths).toEqual(started?.payload.artifactPaths);
    expect(listPendingWaits(second.events)).toEqual([]);
  });

  it("schema-validates check wait output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-schema-"));
    const workflow: Workflow<{ sha: string }, { status: string }> = {
      id: "check-wait-schema",
      inputShape: { sha: "string" },
      outputShape: { status: "string" },
      start(input) {
        return step({ id: "ci" })
          .wait(async ({ wait }) => wait.done({ status: 200 } as never), {
            output: { status: "string" },
          })
          .do(() => done({ status: "unreachable" }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { sha: "abc123" },
      runName: "check-wait-schema-run",
      cwd,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected check wait to fail validation.");
    }
    expect(result.failure.message).toContain(
      "step ci check wait check-0 output failed schema validation",
    );
    expect(result.events.map((event) => event.type)).toEqual([
      "workflow.started",
      "branch.created",
      "branch.statusChanged",
      "step.started",
      "wait.failed",
      "step.failed",
      "branch.statusChanged",
      "workflow.failed",
    ]);
  });

  it("treats a wait id colliding with Object.prototype keys as pending until answered (AS2-1)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-wait-prototype-id-"));
    const workflow: Workflow<Record<string, never>, { value: string; unknownFound: boolean }> = {
      id: "wait-prototype-id",
      inputShape: {},
      outputShape: { value: "string", unknownFound: "boolean" },
      start() {
        return step({ id: "approve" })
          .wait({
            id: "toString",
            kind: "input",
            message: "Approve prototype wait?",
            output: { value: "string" },
          })
          .do(({ waits }) =>
            done({
              // biome-ignore lint/complexity/useLiteralKeys: literal prototype-colliding wait id
              value: String(waits["toString"]?.value),
              unknownFound: "constructor" in waits,
            }),
          )({});
      },
    };

    const first = await runWorkflow({
      workflow,
      input: {},
      runName: "wait-prototype-id-run",
      cwd,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected prototype-key wait id to park.");
    }
    expect(first.wait.waitId).toBe("toString");
    expect(first.events.some((event) => event.type === "wait.started")).toBe(true);

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      JSON.stringify({ value: "answered" }),
      "utf8",
    );
    const second = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(second.failure.message);
    }
    expect(second.output).toEqual({ value: "answered", unknownFound: false });
  });

  it("treats a check wait id colliding with Object.prototype keys as pending until answered (AS2-1)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-check-wait-prototype-id-"));
    let checkCalls = 0;
    const workflow: Workflow<Record<string, never>, { value: string }> = {
      id: "check-wait-prototype-id",
      inputShape: {},
      outputShape: { value: "string" },
      start() {
        return step({ id: "ci" })
          .wait(
            async ({ wait }) => {
              checkCalls += 1;
              if (checkCalls === 1) {
                return wait.pending({ id: "constructor", message: "Waiting for check" });
              }
              return wait.done({ value: "check-answered" });
            },
            { output: { value: "string" } },
          )
          .do(({ waits }) =>
            // biome-ignore lint/complexity/useLiteralKeys: literal prototype-colliding wait id
            done({ value: String(waits["constructor"]?.value) }),
          )({});
      },
    };

    const first = await runWorkflow({
      workflow,
      input: {},
      runName: "check-wait-prototype-id-run",
      cwd,
    });

    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("Expected prototype-key check wait id to park.");
    }
    expect(first.wait.waitId).toBe("constructor");
    expect(first.events.some((event) => event.type === "wait.started")).toBe(true);

    const second = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });

    expect(second.status).toBe("success");
    if (second.status !== "success") {
      throw new Error(second.failure.message);
    }
    expect(second.output).toEqual({ value: "check-answered" });
  });

  it("rejects wait() after do() at authoring time (AS2-2)", () => {
    const factory = step({ id: "bad-order" }).do(() => done({ ok: true }));
    let error: unknown;
    try {
      // @ts-expect-error wait() after do() is rejected at compile time; the runtime guard remains as defence.
      factory.wait({ id: "after-do", kind: "input", message: "Wait?", output: { ok: "boolean" } });
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({ name: "WaitAfterDoError" });
    expect((error as Error).message).toMatch(/wait\(\) after do\(\)/);
  });

  it("rejects a wait phase after a do phase before emitting wait.started (AS2-2)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-wait-after-do-"));
    const handBuiltNode = {
      kind: "step",
      config: { id: "hand-built-wait-after-do", input: {} },
      phases: [
        { kind: "do", onOutput: () => done({ ok: true }) },
        {
          kind: "wait",
          wait: { id: "w", kind: "input", message: "Wait?", output: { ok: "boolean" } },
        },
      ],
      onOutput: () => done({ ok: true }),
    };
    const workflow: Workflow<Record<string, never>, { ok: boolean }> = {
      id: "wait-after-do-runtime",
      inputShape: {},
      outputShape: { ok: "boolean" },
      start() {
        return handBuiltNode as never;
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "wait-after-do-runtime-run",
      cwd,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected a wait phase after do to fail.");
    }
    expect(result.failure.message).toMatch(/wait phase after its do phase/);
    expect(result.events.some((event) => event.type === "wait.started")).toBe(false);
    expect(listPendingWaits(result.events)).toEqual([]);
  });

  it("gives a looped step id a fresh retry budget per occurrence (AS10-2)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-loop-retry-budget-"));
    let calls = 0;
    let loop: StepFactory<{ n: number }, { n: number }>;
    loop = step({ id: "loop", retry: { maxAttempts: 2, retryOn: "always" } }).do(
      (input: { n: number }) => {
        calls += 1;
        if (calls === 1 || calls === 3) {
          throw new Error(`transient failure at call ${calls}`);
        }
        if (input.n >= 2) {
          return done({ ok: true });
        }
        return loop({ n: input.n + 1 });
      },
    );
    const workflow: Workflow<Record<string, never>, { ok: boolean }> = {
      id: "loop-retry-budget-workflow",
      outputShape: { ok: "boolean" },
      start() {
        return loop({ n: 1 });
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "loop-retry-budget",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(calls).toBe(4);
    expect(result.events.filter((event) => event.type === "step.attemptFailed")).toHaveLength(2);
  });

  it("persists step events before the event sink observes a later event", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));
    let eventsAtFirstStepCompletion: readonly Event[] = [];

    const firstStep = step({ id: "first" }).do((input: { value: number }) =>
      secondStep({ value: input.value + 1 }),
    );

    const secondStep = step({ id: "second" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );

    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "incremental-events",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "incremental-events-run",
      cwd,
      eventSink: async (event) => {
        if (event.type !== "step.completed" || event.stepId !== "first") {
          return;
        }

        try {
          const contents = await readFile(
            join(cwd, ".trailstep", "runs", event.runId, "events.jsonl"),
            "utf8",
          );
          eventsAtFirstStepCompletion = contents
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Event);
        } catch {
          eventsAtFirstStepCompletion = [];
        }
      },
    });

    expect(result.status).toBe("success");
    expect(
      withoutBranchStateEvents(eventsAtFirstStepCompletion).map((event) => event.type),
    ).toEqual(["workflow.started", "step.started", "step.completed"]);
    expect(withoutBranchStateEvents(eventsAtFirstStepCompletion)[2]?.stepId).toBe("first");
  });
});
