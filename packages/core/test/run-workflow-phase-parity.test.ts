import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { done, step, type Workflow } from "../src/api/authoring.js";
import type { Event } from "../src/contracts/events/events.types.js";
import { parseTrailStepConfig, runWorkflow } from "../src/index.js";
import {
  reattachInProgressStep,
  replayCompletedSteps,
  replayToWaitingStep,
} from "../src/internal/execution/resume/resume.js";
import {
  appendEvent,
  createRunDirectory,
  resolveStepArtifactPaths,
} from "../src/internal/run-store/artifacts/artifacts.js";
import type { PlainObject } from "../src/json/json.js";

function event(overrides: Partial<Event> & Pick<Event, "id" | "type">): Event {
  return {
    runId: "parity-run",
    workflowId: "parity-workflow",
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: {},
    ...overrides,
  };
}

describe("step-phase cross-mode parity", () => {
  it("live, wait-prefix replay, and completed replay walk the same display/wait/do shape equivalently", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-phase-parity-waits-"));
    const observed: PlainObject[] = [];
    const nextStep = step({ id: "parity-waits-next" }).do((input: PlainObject) => done(input));
    const waitingStep = step({ id: "parity-waits" })
      .display("parity display phase")
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve parity step?",
        output: { approved: "boolean" },
      })
      .wait({
        id: "ticket",
        kind: "input",
        message: "Ticket for parity step?",
        output: { ticket: "string" },
      })
      .do((input: PlainObject) => {
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits ?? {};
        observed.push({ ...waits });
        return nextStep({ approved: waits.approval, ticket: waits.ticket });
      });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parity-waits-workflow",
      start(input) {
        return waitingStep(input);
      },
    };

    const first = await runWorkflow({
      workflow,
      input: {},
      runName: "parity-waits",
      cwd,
    });
    expect(first.status).toBe("waiting");
    if (first.status !== "waiting") {
      throw new Error("expected the first parity wait to park");
    }
    expect(first.events.filter((entry) => entry.type === "step.display")).toHaveLength(1);
    const firstWaitStarted = first.events.filter((entry) => entry.type === "wait.started").at(-1);
    expect(firstWaitStarted?.payload).toMatchObject({ waitId: "approval", phaseIndex: 1 });

    await writeFile(
      join(first.runDir, first.wait.artifactPaths.answerFile),
      `${JSON.stringify({ approved: true })}\n`,
      "utf8",
    );
    const second = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });
    expect(second.status).toBe("waiting");
    if (second.status !== "waiting") {
      throw new Error("expected the second parity wait to park");
    }
    expect(second.wait.waitId).toBe("ticket");
    const secondWaitStarted = second.events.filter((entry) => entry.type === "wait.started").at(-1);
    expect(secondWaitStarted?.payload).toMatchObject({ waitId: "ticket", phaseIndex: 2 });

    const prefix = await replayToWaitingStep({
      workflow,
      events: second.events,
      runDir: first.runDir,
    });
    expect(prefix.status).toBe("success");
    if (prefix.status !== "success") {
      throw new Error(`${prefix.failure.code}: ${prefix.failure.message}`);
    }
    expect(prefix.resumedStepId).toBe("parity-waits");
    expect(prefix.phaseIndex).toBe(secondWaitStarted?.payload.phaseIndex);
    expect(prefix.wait.waitId).toBe(second.wait.waitId);
    expect(prefix.phaseValue).toEqual({});
    expect(prefix.waitOutputs).toEqual({ approval: { approved: true } });
    expect(prefix.seenWaitIds).toEqual(["approval"]);

    await writeFile(
      join(first.runDir, second.wait.artifactPaths.answerFile),
      `${JSON.stringify({ ticket: "T-1" })}\n`,
      "utf8",
    );
    const completed = await runWorkflow({
      workflow,
      continue: { runDir: first.runDir },
      cwd,
    });
    expect(completed.status).toBe("success");
    if (completed.status !== "success") {
      throw new Error(`${completed.failure.code}: ${completed.failure.message}`);
    }
    expect(completed.output).toEqual({
      approved: { approved: true },
      ticket: { ticket: "T-1" },
    });
    expect(
      completed.events.filter((entry) => entry.type === "wait.satisfied").at(-1),
    ).toMatchObject({
      stepId: "parity-waits",
      payload: {
        waitId: "ticket",
        kind: "input",
        message: "Ticket for parity step?",
        phaseIndex: 2,
        output: { ticket: "T-1" },
      },
    });
    expect(observed).toHaveLength(1);
    const liveWaits = observed[0];

    const targetStartIndex = completed.events.findIndex(
      (entry) => entry.type === "step.started" && entry.stepId === "parity-waits-next",
    );
    expect(targetStartIndex).toBeGreaterThanOrEqual(0);
    const replayed = await replayCompletedSteps({
      workflow,
      events: completed.events.slice(0, targetStartIndex),
      input: {},
      targetStepId: "parity-waits-next",
      runDir: first.runDir,
    });
    expect(replayed.status).toBe("success");
    if (replayed.status !== "success") {
      throw new Error(`${replayed.failure.code}: ${replayed.failure.message}`);
    }
    expect(replayed.node.config.id).toBe("parity-waits-next");
    expect(replayed.node.config.input).toEqual({
      approved: { approved: true },
      ticket: { ticket: "T-1" },
    });
    expect(observed).toHaveLength(2);
    expect(observed[1]).toEqual(liveWaits);
  });

  it("live, completed replay, and reattach walk the same display/prompt/do shape equivalently", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-phase-parity-prompt-"));
    const observed: string[] = [];
    const nextStep = step({ id: "parity-prompt-next" }).do((input: PlainObject) =>
      done({ note: input.note }),
    );
    const promptStep = step({ id: "parity-prompt" })
      .display("parity prompt display")
      .prompt(() => "Produce the parity note.", {
        output: { note: "string" },
        agent: "writer",
      })
      .do((input: PlainObject) => {
        const note = String(input.note);
        observed.push(note);
        return nextStep({ note });
      });
    const workflow: Workflow<Record<string, never>, { note: string }> = {
      id: "parity-prompt-workflow",
      outputShape: { note: "string" },
      agents: { writer: { size: "medium" } },
      start(input) {
        return promptStep(input);
      },
    };

    const live = await runWorkflow({
      workflow,
      input: {},
      runName: "parity-prompt-live",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        await writeFile(request.outputFile, JSON.stringify({ note: "n" }), "utf8");
        return { exitCode: 0 };
      },
    });
    expect(live.status).toBe("success");
    if (live.status !== "success") {
      throw new Error(`${live.failure.code}: ${live.failure.message}`);
    }
    expect(live.output).toEqual({ note: "n" });
    expect(observed).toEqual(["n"]);

    const targetStartIndex = live.events.findIndex(
      (entry) => entry.type === "step.started" && entry.stepId === "parity-prompt-next",
    );
    expect(targetStartIndex).toBeGreaterThanOrEqual(0);
    const replay = await replayCompletedSteps({
      workflow,
      events: live.events.slice(0, targetStartIndex),
      input: {},
      targetStepId: "parity-prompt-next",
      runDir: live.runDir,
    });
    expect(replay.status).toBe("success");
    if (replay.status !== "success") {
      throw new Error(`${replay.failure.code}: ${replay.failure.message}`);
    }
    expect(replay.node.config.id).toBe("parity-prompt-next");
    expect(replay.node.config.input).toEqual({ note: "n" });
    expect(observed).toEqual(["n", "n"]);

    const reattachCwd = await mkdtemp(join(tmpdir(), "trailstep-core-phase-parity-reattach-"));
    const { runDir } = await createRunDirectory({
      cwd: reattachCwd,
      runName: "parity-prompt-reattach",
    });
    const events: readonly Event[] = [
      event({
        id: "parity-started",
        workflowId: workflow.id,
        type: "workflow.started",
        payload: { input: {} },
      }),
      event({
        id: "parity-prompt-started",
        workflowId: workflow.id,
        type: "step.started",
        stepId: "parity-prompt",
      }),
      event({
        id: "parity-prompt-session-started",
        workflowId: workflow.id,
        type: "interactive.sessionStarted",
        stepId: "parity-prompt",
        payload: { roleName: "writer", stepIndex: 1 },
      }),
    ];
    for (const nextEvent of events) {
      await appendEvent(runDir, nextEvent);
    }
    const artifactPaths = resolveStepArtifactPaths({
      runDir,
      stepId: "parity-prompt",
      stepIndex: 1,
    });
    await mkdir(artifactPaths.stepDir, { recursive: true });
    await writeFile(
      artifactPaths.interactiveFile,
      `${JSON.stringify(
        {
          status: "completed",
          stepId: "parity-prompt",
          artifactStepId: artifactPaths.artifactStepId,
          outputMode: "json",
          runDir,
          stepDir: artifactPaths.stepDir,
          promptFile: artifactPaths.promptFile,
          outputFile: artifactPaths.outputFile,
          interactiveFile: artifactPaths.interactiveFile,
          runRelativeStepDir: artifactPaths.runRelativeStepDir,
          outputSchema: {
            type: "object",
            properties: { note: { type: "string" } },
            required: ["note"],
            additionalProperties: false,
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(artifactPaths.outputFile, `${JSON.stringify({ note: "n" })}\n`, "utf8");

    const reattached = await reattachInProgressStep({ workflow, events, runDir });
    expect(reattached.status).toBe("success");
    if (reattached.status !== "success") {
      throw new Error(`${reattached.failure.code}: ${reattached.failure.message}`);
    }
    expect(reattached.node).toMatchObject({
      kind: "step",
      config: { id: "parity-prompt-next", input: { note: "n" } },
    });
    expect(observed).toEqual(["n", "n", "n"]);
  });

  it("rejects duplicate wait ids through the shared rule with each mode's pinned failure", async () => {
    const liveCwd = await mkdtemp(join(tmpdir(), "trailstep-core-phase-duplicate-live-"));
    const liveWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parity-duplicate-live-workflow",
      start() {
        return step({ id: "parity-duplicate-live" })
          .wait({
            id: "approval",
            kind: "input",
            message: "First approval?",
            output: { approved: "boolean" },
          })
          .wait({
            id: "approval",
            kind: "input",
            message: "Second approval?",
            output: { approved: "boolean" },
          })
          .do(() => done({ ok: true }))({});
      },
    };
    const live = await runWorkflow({
      workflow: liveWorkflow,
      input: {},
      runName: "parity-duplicate-live",
      cwd: liveCwd,
    });
    expect(live.status).toBe("failure");
    if (live.status !== "failure") {
      throw new Error("expected live duplicate wait ids to fail");
    }
    expect(live.failure.message).toContain("duplicate wait id 'approval'");

    const replayCwd = await mkdtemp(join(tmpdir(), "trailstep-core-phase-duplicate-replay-"));
    const nextStep = step({ id: "parity-duplicate-next" }).do(() => done({ ok: true }));
    const replayWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parity-duplicate-replay-workflow",
      start(input) {
        return step({ id: "parity-duplicate-replay" })
          .wait({
            id: "approval",
            kind: "input",
            message: "First approval?",
            output: { approved: "boolean" },
          })
          .wait({
            id: "approval",
            kind: "input",
            message: "Second approval?",
            output: { approved: "boolean" },
          })
          .do(() => nextStep({}))(input);
      },
    };
    const replayEvents: readonly Event[] = [
      event({
        id: "workflow-started",
        runId: "parity-duplicate-replay-run",
        workflowId: replayWorkflow.id,
        type: "workflow.started",
        payload: { input: {} },
      }),
      event({
        id: "duplicate-started",
        runId: "parity-duplicate-replay-run",
        workflowId: replayWorkflow.id,
        stepId: "parity-duplicate-replay",
        type: "step.started",
      }),
      event({
        id: "wait-satisfied-1",
        runId: "parity-duplicate-replay-run",
        workflowId: replayWorkflow.id,
        stepId: "parity-duplicate-replay",
        type: "wait.satisfied",
        payload: { waitId: "approval", output: { approved: true } },
      }),
      event({
        id: "wait-satisfied-2",
        runId: "parity-duplicate-replay-run",
        workflowId: replayWorkflow.id,
        stepId: "parity-duplicate-replay",
        type: "wait.satisfied",
        payload: { waitId: "approval", output: { approved: true } },
      }),
      event({
        id: "duplicate-completed",
        runId: "parity-duplicate-replay-run",
        workflowId: replayWorkflow.id,
        stepId: "parity-duplicate-replay",
        type: "step.completed",
      }),
    ];
    const replayed = await replayCompletedSteps({
      workflow: replayWorkflow,
      events: replayEvents,
      input: {},
      targetStepId: "parity-duplicate-next",
      runDir: replayCwd,
    });
    expect(replayed.status).toBe("failure");
    if (replayed.status !== "failure") {
      throw new Error("expected completed replay duplicate wait ids to fail");
    }
    expect(replayed.failure.code).toBe("resume_duplicate_wait_id");
    expect(replayed.failure.message).toContain("duplicate wait id 'approval'");

    const prefixCwd = await mkdtemp(join(tmpdir(), "trailstep-core-phase-duplicate-prefix-"));
    const prefixWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "parity-duplicate-prefix-workflow",
      start(input) {
        return step({ id: "parity-duplicate-prefix" })
          .wait({
            id: "approval",
            kind: "input",
            message: "First approval?",
            output: { approved: "boolean" },
          })
          .wait({
            id: "approval",
            kind: "input",
            message: "Second approval?",
            output: { approved: "boolean" },
          })
          .wait({
            id: "ticket",
            kind: "input",
            message: "Ticket?",
            output: { ticket: "string" },
          })
          .do(() => done({ ok: true }))(input);
      },
    };
    const prefixEvents: readonly Event[] = [
      event({
        id: "prefix-workflow-started",
        runId: "parity-duplicate-prefix-run",
        workflowId: prefixWorkflow.id,
        type: "workflow.started",
        payload: { input: {} },
      }),
      event({
        id: "prefix-step-started",
        runId: "parity-duplicate-prefix-run",
        workflowId: prefixWorkflow.id,
        stepId: "parity-duplicate-prefix",
        type: "step.started",
      }),
      event({
        id: "prefix-wait-1",
        runId: "parity-duplicate-prefix-run",
        workflowId: prefixWorkflow.id,
        stepId: "parity-duplicate-prefix",
        type: "wait.satisfied",
        payload: { waitId: "approval", output: { approved: true } },
      }),
      event({
        id: "prefix-wait-2",
        runId: "parity-duplicate-prefix-run",
        workflowId: prefixWorkflow.id,
        stepId: "parity-duplicate-prefix",
        type: "wait.satisfied",
        payload: { waitId: "approval", output: { approved: true } },
      }),
      event({
        id: "prefix-pending-wait",
        runId: "parity-duplicate-prefix-run",
        workflowId: prefixWorkflow.id,
        stepId: "parity-duplicate-prefix",
        type: "wait.started",
        payload: {
          waitId: "ticket",
          kind: "input",
          message: "Ticket?",
          phaseIndex: 2,
          artifactPaths: {
            requestFile: "steps/0001-parity-duplicate-prefix/waits/ticket/request.json",
            answerFile: "steps/0001-parity-duplicate-prefix/waits/ticket/answer.json",
          },
        },
      }),
    ];
    const prefix = await replayToWaitingStep({
      workflow: prefixWorkflow,
      events: prefixEvents,
      runDir: prefixCwd,
    });
    expect(prefix.status).toBe("failure");
    if (prefix.status !== "failure") {
      throw new Error("expected wait-prefix duplicate wait ids to fail");
    }
    expect(prefix.failure.code).toBe("continue_duplicate_wait_id");
    expect(prefix.failure.message).toContain("duplicate wait id 'approval'");
  });
});
