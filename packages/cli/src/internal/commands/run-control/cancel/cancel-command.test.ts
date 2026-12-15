import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import { cancelCommand } from "./cancel-command.js";

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeEvents(
  runDir: string,
  events: readonly Record<string, unknown>[],
): Promise<void> {
  await writeFile(
    join(runDir, "events.jsonl"),
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
}

function event(
  type: string,
  options: {
    readonly runId: string;
    readonly workflowId: string;
    readonly stepId?: string;
    readonly payload?: Record<string, unknown>;
  },
): Record<string, unknown> {
  return {
    id: `${type}-${Math.random().toString(36).slice(2)}`,
    runId: options.runId,
    workflowId: options.workflowId,
    ...(options.stepId === undefined ? {} : { stepId: options.stepId }),
    type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: options.payload ?? {},
  };
}

function interactiveProtocol(options: { runDir: string; stepDir: string }) {
  return {
    status: "active",
    stepId: "discuss-feature",
    artifactStepId: "0001-discuss-feature",
    outputMode: "json",
    stepDir: options.stepDir,
    promptFile: join(options.stepDir, "prompt.txt"),
    outputFile: join(options.stepDir, "output.json"),
    interactiveFile: join(options.stepDir, "interactive.json"),
    runRelativeStepDir: "steps/0001-discuss-feature",
    outputSchema: {
      type: "object",
      properties: { approved: { type: "boolean" }, notes: { type: "string" } },
      required: ["approved", "notes"],
      additionalProperties: false,
    },
    runDir: options.runDir,
  };
}

describe("cancel command", () => {
  it("cancels an active interactive session", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-active`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir }));
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["cancel"],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "cancelled"');
    expect(lines.join("\n")).toMatch(/interactive session cancelled/i);
    expect(errors).toEqual([]);
  });

  it("records an optional cancellation reason", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-reason`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir }));
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "--reason", "Requirements changed."],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "cancelled"');
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain("Requirements changed.");
    expect(errors).toEqual([]);
  });

  it("requests cancellation for a waiting workflow run and records durable events", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-waiting-run`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("step.started", { runId: "delegate-run", workflowId: "delegate", stepId: "ask" }),
      event("wait.started", {
        runId: "delegate-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          message: "Approve?",
          artifactPaths: { answerFile: "steps/0001-ask/waits/approval/answer.json" },
        },
      }),
    ]);
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run", "--reason", "Parent stopped."],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).resolves.toContain(
      "Parent stopped.",
    );
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText).toContain("workflow.cancelRequested");
    expect(eventText).toContain("step.cancelled");
    expect(eventText).toContain("workflow.cancelled");
    expect(lines.join("\n")).toContain("Cancellation requested: delegate-run");
    expect(errors).toEqual([]);
  });

  it("cancels every pending parallel branch wait with its own branch identity", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-parallel-waits`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("wait.started", {
        runId: "delegate-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          branchId: "branch-a",
          artifactPaths: { answerFile: "steps/0001-ask/waits/approval/answer.json" },
        },
      }),
      event("wait.started", {
        runId: "delegate-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          branchId: "branch-b",
          artifactPaths: { answerFile: "steps/0002-ask/waits/approval/answer.json" },
        },
      }),
    ]);

    await expect(
      main({
        argv: ["cancel", "delegate-run"],
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const appended = (await readFile(join(runDir, "events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; payload: Record<string, unknown> })
      .filter((parsed) => parsed.type === "step.cancelled");
    expect(appended.map((parsed) => parsed.payload.branchId)).toEqual(["branch-a", "branch-b"]);

    // The branch-attributed cancellations make both waits unanswerable; neither
    // the old "latest one wins" behavior nor a guessed branch is acceptable.
    const errors: string[] = [];
    await expect(
      main({
        argv: ["answer", "delegate-run", "approval", "--json", '{"approved":true}'],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);
    expect(errors.join("\n")).toContain("Pending wait not found");
  });

  it("writes conforming evt_ ids for cancellation events", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-evt-ids`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("step.started", { runId: "delegate-run", workflowId: "delegate", stepId: "ask" }),
      event("wait.started", {
        runId: "delegate-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          message: "Approve?",
          artifactPaths: { answerFile: "steps/0001-ask/waits/approval/answer.json" },
        },
      }),
    ]);

    await expect(
      main({
        argv: ["cancel", "delegate-run"],
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    const appended = eventText
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: string; type: string })
      .filter((parsed) =>
        ["workflow.cancelRequested", "step.cancelled", "workflow.cancelled"].includes(parsed.type),
      );
    expect(appended).toHaveLength(3);
    for (const parsed of appended) {
      expect(parsed.id).toMatch(/^evt_/);
    }
  });

  it("emits the terminal workflow.cancelled event even without a pending wait", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-no-wait`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("step.started", { runId: "delegate-run", workflowId: "delegate", stepId: "ask" }),
    ]);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText).toContain("workflow.cancelRequested");
    expect(eventText).toContain("workflow.cancelled");
    expect(eventText).not.toContain("step.cancelled");
    expect(lines.join("\n")).toContain("Cancellation requested: delegate-run");
  });

  it("cancelling twice is safe and records a single cancellation cycle", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-twice`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("step.started", { runId: "delegate-run", workflowId: "delegate", stepId: "ask" }),
      event("wait.started", {
        runId: "delegate-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          message: "Approve?",
          artifactPaths: { answerFile: "steps/0001-ask/waits/approval/answer.json" },
        },
      }),
    ]);
    const lines: string[] = [];
    const io = { writeLine: (line: string) => lines.push(line), writeError: () => undefined };

    await expect(main({ argv: ["cancel", "delegate-run"], cwd, io })).resolves.toBe(0);
    await expect(main({ argv: ["cancel", "delegate-run"], cwd, io })).resolves.toBe(0);

    expect(lines.join("\n")).toContain("Cancellation requested: delegate-run");
    expect(lines.join("\n")).toContain("Run already cancelled: delegate-run");
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText.match(/"type":"workflow.cancelRequested"/g)).toHaveLength(1);
    expect(eventText.match(/"type":"workflow.cancelled"/g)).toHaveLength(1);
    expect(eventText.match(/"type":"step.cancelled"/g)).toHaveLength(1);
  });

  it("cancels a resumed run again instead of reusing the superseded cycle's cancellation", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-resumed-cycle`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelRequested", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelled", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.resumed", { runId: "delegate-run", workflowId: "delegate" }),
      event("step.started", { runId: "delegate-run", workflowId: "delegate", stepId: "ask" }),
    ]);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    // The earlier cycle's workflow.cancelled is history, not the current state.
    expect(lines.join("\n")).toContain("Cancellation requested: delegate-run");
    expect(lines.join("\n")).not.toContain("Run already cancelled");
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText.match(/"type":"workflow.cancelRequested"/g)).toHaveLength(2);
    expect(eventText.match(/"type":"workflow.cancelled"/g)).toHaveLength(2);
  });

  it("ignores a cancelled event from a cycle superseded by a retry", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-retried-cycle`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelRequested", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelled", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.retryStarted", { runId: "delegate-run", workflowId: "delegate" }),
    ]);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Cancellation requested: delegate-run");
    expect(lines.join("\n")).not.toContain("Run already cancelled");
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText.match(/"type":"workflow.cancelRequested"/g)).toHaveLength(2);
    expect(eventText.match(/"type":"workflow.cancelled"/g)).toHaveLength(2);
  });

  it("clears a pending cancellation marker without starting a run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-clear`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("step.started", { runId: "delegate-run", workflowId: "delegate", stepId: "ask" }),
      event("wait.started", {
        runId: "delegate-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          message: "Approve?",
          artifactPaths: { answerFile: "steps/0001-ask/waits/approval/answer.json" },
        },
      }),
    ]);
    await writeJson(join(runDir, "cancel.json"), {
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "Pending.",
      source: "cli",
    });
    const eventsBefore = await readFile(join(runDir, "events.jsonl"), "utf8");
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run", "--clear"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).rejects.toThrow();
    expect(lines.join("\n")).toContain("Cleared pending cancellation: delegate-run");
    // Clearing must not start, resume, or otherwise mutate the run.
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toBe(eventsBefore);

    lines.length = 0;
    await expect(
      main({
        argv: ["cancel", "delegate-run", "--clear"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    expect(lines.join("\n")).toContain("No pending cancellation to clear: delegate-run");
  });

  it("requires a run target for --clear and rejects --clear with --reason", () => {
    expect(() => cancelCommand.parseArgs(["cancel", "--clear"])).toThrow(/requires a run/i);
    expect(() =>
      cancelCommand.parseArgs(["cancel", "delegate-run", "--clear", "--reason", "x"]),
    ).toThrow(/--reason/i);
    expect(cancelCommand.parseArgs(["cancel", "delegate-run", "--clear"])).toEqual({
      runNameOrRunDir: "delegate-run",
      clear: true,
    });
  });

  it("reports an already completed workflow run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-completed-run`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.completed", { runId: "delegate-run", workflowId: "delegate" }),
    ]);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Run already completed: delegate-run");
  });

  it("is idempotent for an already cancelled workflow run and repairs its terminal event", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-cancelled-run`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelRequested", { runId: "delegate-run", workflowId: "delegate" }),
    ]);
    await writeJson(join(runDir, "cancel.json"), { requestedAt: "2026-01-01T00:00:00.000Z" });
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Run already cancelled: delegate-run");
    // A run that was stuck in cancelRequested reaches workflow.cancelled so it
    // is never left permanently half-cancelled.
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText).toContain("workflow.cancelled");
    expect(eventText.match(/"type":"workflow.cancelRequested"/g)).toHaveLength(1);
  });

  it("reports an already failed workflow run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-failed-run`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.failed", { runId: "delegate-run", workflowId: "delegate" }),
    ]);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Run already failed: delegate-run");
  });

  it("reports the true terminal state of an already cancelled run with a stale marker", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-stale-marker`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = join(cwd, ".trailstep", "runs", "delegate-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelRequested", { runId: "delegate-run", workflowId: "delegate" }),
      event("workflow.cancelled", { runId: "delegate-run", workflowId: "delegate" }),
    ]);
    // A marker left behind by an already honoured cancellation is a stale
    // pending request: it must not turn the run back into a "cancellation
    // requested" report.
    await writeJson(join(runDir, "cancel.json"), { requestedAt: "2026-01-01T00:00:00.000Z" });
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "delegate-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Run already cancelled: delegate-run");
    expect(lines.join("\n")).not.toContain("Cancellation requested");
    // The already cancelled run is not cancelled a second time.
    const eventText = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(eventText.match(/"type":"workflow.cancelRequested"/g)).toHaveLength(1);
    expect(eventText.match(/"type":"workflow.cancelled"/g)).toHaveLength(1);
  });

  it("rejects a session file outside the run directory through the shared reader", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-outside-run`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const outsideStepDir = join(cwd, "outside-step");
    const interactiveFile = join(outsideStepDir, "interactive.json");
    await mkdir(outsideStepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir: outsideStepDir }));
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["cancel"],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/unsafe stepDir/i);
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
  });

  it("rejects an already completed session", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-completed`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, {
      ...interactiveProtocol({ runDir, stepDir }),
      status: "completed",
    });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["cancel"],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "completed"');
    expect(errors.join("\n")).toMatch(/not active/i);
  });

  it("rejects an already cancelled session", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-cancelled`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, {
      ...interactiveProtocol({ runDir, stepDir }),
      status: "cancelled",
    });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["cancel"],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "cancelled"');
    expect(errors.join("\n")).toMatch(/not active/i);
  });

  it("requires TRAILSTEP_INTERACTIVE_FILE", async () => {
    const errors: string[] = [];

    await expect(
      cancelCommand.run(
        {},
        {
          cwd: ".",
          env: {},
          io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
        },
      ),
    ).rejects.toThrow(/TRAILSTEP_INTERACTIVE_FILE/i);

    expect(errors).toEqual([]);
  });
});

describe("cancel command project scope", () => {
  it("cancels a run at the project root from a nested directory (AS5-1)", async ({ task }) => {
    const root = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-project-scope`);
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const runDir = join(root, ".trailstep", "runs", "nested-run");
    await mkdir(runDir, { recursive: true });
    await writeEvents(runDir, [
      event("workflow.started", { runId: "nested-run", workflowId: "delegate" }),
      event("step.started", { runId: "nested-run", workflowId: "delegate", stepId: "ask" }),
      event("wait.started", {
        runId: "nested-run",
        workflowId: "delegate",
        stepId: "ask",
        payload: {
          waitId: "approval",
          message: "Approve?",
          artifactPaths: { answerFile: "steps/0001-ask/waits/approval/answer.json" },
        },
      }),
    ]);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["cancel", "nested-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Cancellation requested: nested-run");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).resolves.toContain(
      '"source": "cli"',
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.cancelRequested",
    );
  });

  it("errors for --clear on a missing run (AS5-5)", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-cancel-tests", `${task.id}-missing-clear`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["cancel", "does-not-exist", "--clear"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toContain("Run not found or unreadable: does-not-exist");
  });
});
