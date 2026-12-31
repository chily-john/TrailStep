import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { listRunSummaries, type WorkingAgentProcessRunner } from "@trailstep/core";
import { describe, expect, it } from "vitest";
import { main } from "../../../../index.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import { type TrailStepCliPrompts, usageText } from "../../../command-contract/command-contract.js";
import { continueCommand } from "./continue-command.js";
import { parseContinueInvocation } from "./parse-continue-invocation.js";

const TEST_ROOT = tmpProject("trailstep-continue-tests-");

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function readRunBranches(cwd: string, runId: string) {
  const summary = (await listRunSummaries({ cwd })).find((entry) => entry.runId === runId);
  return summary?.track?.branches ?? [];
}

function nodeTmpContinueTestsDir(name: string): string {
  return join(TEST_ROOT, name);
}

async function writeWaitingWorkflowFile(
  cwd: string,
  options: { dynamicWait?: boolean; promptBeforeWait?: boolean } = {},
): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "waiting.mjs"),
    `import { readFile, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    async function incrementCount(cwd, file) {
      const path = join(cwd, file);
      let count = 0;
      try { count = Number(await readFile(path, 'utf8')); } catch {}
      await writeFile(path, String(count + 1), 'utf8');
    }
    async function incrementPromptCount(cwd) {
      await incrementCount(cwd, 'prompt-count.txt');
    }
    async function incrementWaitCount(cwd) {
      await incrementCount(cwd, 'wait-count.txt');
    }
    export default {
      id: 'waiting',
      input: schema,
      output: schema,
      start: (input) => ${
        options.promptBeforeWait
          ? `step({ id: 'publish' })
        .prompt(() => 'Draft release notes.', {
          output: { draft: 'string' },
          adapter: async ({ input, tools }) => {
            await incrementPromptCount(input.cwd);
            await tools[0]?.call({ draft: 'v1' });
          },
        })
        .wait({ id: 'approval', kind: 'input', message: 'Approve this change?', output: { approved: 'boolean' } })
        .do(({ output, waits }) => done({ ok: waits.approval.approved, draft: output.draft }))(input)`
          : `step({ id: 'publish' })
        .wait(${
          options.dynamicWait
            ? `async () => {
          await incrementWaitCount(input.cwd);
          return { id: 'approval', kind: 'input', message: 'Approve this change?', output: { approved: 'boolean' } };
        }`
            : `{ id: 'approval', kind: 'input', message: 'Approve this change?', output: { approved: 'boolean' } }`
        })
        .do(({ waits }) => done({ ok: waits.approval.approved }))(input)`
      },
    };`,
    "utf8",
  );
}

async function writeBlockedWaitingWorkflowFile(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "blocked-waiting.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'blocked-waiting',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'publish' })
        .wait({ id: 'approval', kind: 'input', message: 'Approve this change?', output: { approved: 'boolean' } })
        .do(() => done({ status: 'blocked', summary: 'Blocked after answer' }))(input),
    };`,
    "utf8",
  );
}

async function writeMismatchedContinueRun(cwd: string): Promise<void> {
  await writeWaitingWorkflowFile(cwd);
  await main({
    argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
    cwd,
    env: {},
    io: { writeLine: () => undefined, writeError: () => undefined },
  });
  await writeJson(
    join(
      cwd,
      ".trailstep",
      "runs",
      "wait-run",
      "steps",
      "0001-publish",
      "waits",
      "approval",
      "answer.json",
    ),
    { approved: true },
  );
  await writeFile(
    join(cwd, "workflows", "other.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'other',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'work' }).do(() => done({ ok: true }))(input),
    };`,
    "utf8",
  );
  await writeJson(join(cwd, ".trailstep", "runs", "wait-run", "workflow-ref.json"), {
    workflowRef: "./workflows/other.mjs",
  });
}

async function writeCheckWaitingWorkflowFile(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "check-waiting.mjs"),
    `import { readFile, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    async function incrementCount(cwd) {
      const path = join(cwd, 'check-count.txt');
      let count = 0;
      try { count = Number(await readFile(path, 'utf8')); } catch {}
      await writeFile(path, String(count + 1), 'utf8');
      return count + 1;
    }
    export default {
      id: 'check-waiting',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'ci' })
        .wait(async ({ wait }) => {
          const count = await incrementCount(input.cwd);
          if (count === 1) {
            return wait.pending({ id: 'ci', message: 'Waiting for CI', retryAfterSeconds: 30 });
          }
          return wait.done({ ok: true });
        }, { output: { ok: 'boolean' } })
        .do(({ waits }) => done({ ok: waits.ci.ok }))(input),
    };`,
    "utf8",
  );
}

async function writeParallelWaitingWorkflowFile(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "parallel-waiting.mjs"),
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done, parallel, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    const branchA = step({ id: 'parallel-branch-a' })
      .wait({ id: 'approval', kind: 'input', message: 'Approve branch A?', output: { approved: 'boolean' } })
      .do(() => done({ value: 'branch-a-approved' }));
    const branchB = step({ id: 'parallel-branch-b' })
      .wait({ id: 'approval', kind: 'input', message: 'Approve branch B?', output: { approved: 'boolean' } })
      .do(() => done({ value: 'branch-b-approved' }));
    export default defineWorkflow({
      id: 'parallel-waiting-workflow',
      input: schema,
      output: schema,
      start: () => parallel([branchA({}), branchB({})]),
    });`,
    "utf8",
  );
}

function interactiveProtocol(options: {
  runDir: string;
  stepDir: string;
  outputMode?: "session-file" | "json";
  requiresHumanTurn?: boolean;
  attached?: boolean;
  humanTurns?: number;
}) {
  const outputMode = options.outputMode ?? "session-file";
  const outputSchema =
    outputMode === "json"
      ? {
          type: "object",
          properties: { approved: { type: "boolean" }, notes: { type: "string" } },
          required: ["approved", "notes"],
          additionalProperties: false,
        }
      : {
          type: "object",
          properties: { sessionFile: { type: "string" } },
          required: ["sessionFile"],
          additionalProperties: false,
        };

  return {
    status: "active",
    stepId: "discuss-feature",
    artifactStepId: "0001-discuss-feature",
    outputMode,
    stepDir: options.stepDir,
    promptFile: join(options.stepDir, "prompt.txt"),
    outputFile: join(options.stepDir, "output.json"),
    interactiveFile: join(options.stepDir, "interactive.json"),
    sessionDescriptionFile: join(options.stepDir, "session-description.md"),
    runRelativeStepDir: "steps/0001-discuss-feature",
    runRelativeSessionDescriptionFile: "steps/0001-discuss-feature/session-description.md",
    outputSchema,
    runDir: options.runDir,
    ...(options.requiresHumanTurn === undefined
      ? {}
      : { requiresHumanTurn: options.requiresHumanTurn }),
    ...(options.attached === undefined ? {} : { attached: options.attached }),
    ...(options.humanTurns === undefined ? {} : { humanTurns: options.humanTurns }),
  };
}

describe("continue command", () => {
  it("answers and continues a waiting workflow run", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-success");
    await writeWaitingWorkflowFile(cwd);
    await expect(
      main({
        argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}', "--continue"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const events = await readFile(
      join(cwd, ".trailstep", "runs", "wait-run", "events.jsonl"),
      "utf8",
    );
    await expect(
      readFile(
        join(
          cwd,
          ".trailstep",
          "runs",
          "wait-run",
          "steps",
          "0001-publish",
          "waits",
          "approval",
          "answer.json",
        ),
        "utf8",
      ),
    ).resolves.toContain('"approved": true');
    expect(events).toContain("wait.satisfied");
    expect(events).toContain("workflow.completed");
    expect(events).toContain('"ok":true');
  });

  it("reports a blocked workflow outcome without claiming completion", async ({ task }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-blocked`);
    await writeBlockedWaitingWorkflowFile(cwd);
    await expect(
      main({
        argv: ["./workflows/blocked-waiting.mjs", "wait-run", "--input", "{}"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}'],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    expect(errors).toEqual([]);
    expect(output).toContain("! Workflow blocked: Blocked after answer");
    expect(output).toContain(
      `Workflow blocked: ${resolve(cwd, "workflows", "blocked-waiting.mjs")} at ${resolve(cwd, ".trailstep", "runs", "wait-run")}`,
    );
    expect(output).not.toContain("Workflow completed");
  });

  it("rejects invalid answer JSON before writing an answer", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-invalid-json");
    await writeWaitingWorkflowFile(cwd);
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    const errors: string[] = [];

    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", "{"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/invalid/i);
  });

  it("fails clearly when a wait answer does not match the wait schema", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-schema-invalid");
    await writeWaitingWorkflowFile(cwd);
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    // The `answer` command now rejects schema-invalid answers before writing;
    // seed the invalid artifact directly to keep proving continue refuses a
    // schema-invalid answer already on disk.
    await writeJson(
      join(
        cwd,
        ".trailstep",
        "runs",
        "wait-run",
        "steps",
        "0001-publish",
        "waits",
        "approval",
        "answer.json",
      ),
      { approved: "yes" },
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(1);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^Continue failed: /);
    expect(errors.join("\n")).toMatch(/schema validation|must be boolean/i);
    expect(lines.join("\n")).toContain("✗ Workflow failed:");
  });

  it("reports a continue workflow mismatch refusal as Continue failed", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-workflow-mismatch");
    await writeMismatchedContinueRun(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^Continue failed: /);
    expect(errors[0]).toContain("does not match other");
    expect(errors[0]).not.toMatch(/^Workflow failed:/);
  });

  it("leaves a waiting workflow waiting when no answer exists", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-no-answer");
    await writeWaitingWorkflowFile(cwd);
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    const lines: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines.join("\n")).toMatch(/still waiting|missing answer/i);
  });

  it("reports a malformed workflow-ref.json as a clean CLI error instead of a fatal stack (AS5-3)", async ({
    task,
  }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-malformed-workflow-ref");
    await writeWaitingWorkflowFile(cwd);
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await writeJson(
      join(
        cwd,
        ".trailstep",
        "runs",
        "wait-run",
        "steps",
        "0001-publish",
        "waits",
        "approval",
        "answer.json",
      ),
      { approved: true },
    );
    await writeFile(
      join(cwd, ".trailstep", "runs", "wait-run", "workflow-ref.json"),
      "{ not json",
      "utf8",
    );
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    const output = errors.join("\n");
    expect(output).toContain("Invalid JSON in run workflow reference");
    expect(output).not.toContain("fatal error");
  });

  it("clears the pending cancellation but refuses to answer or continue the cancelled wait", async ({
    task,
  }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-cancelled");
    await writeWaitingWorkflowFile(cwd, { dynamicWait: true });
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await expect(readFile(join(cwd, "wait-count.txt"), "utf8")).resolves.toBe("1");
    await main({
      argv: ["cancel", "wait-run"],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    const runDir = join(cwd, ".trailstep", "runs", "wait-run");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).resolves.toContain("requestedAt");

    // A step.cancelled terminates its wait: the answer API must not resurrect it.
    const answerErrors: string[] = [];
    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}'],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: (line) => answerErrors.push(line) },
      }),
    ).resolves.toBe(1);
    expect(answerErrors.join("\n")).toContain("Pending wait not found");

    // Continue consumes the pending cancellation marker but still refuses to
    // resume the terminated wait; retry is the supported recovery path.
    const lines: string[] = [];
    const errors: string[] = [];
    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(lines.join("\n")).toContain("Cleared pending cancellation: wait-run");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Run is not waiting");
    expect(errors[0]).toContain("trailstep retry <workflow-ref> <runName>");
    expect(errors[0]).not.toContain("\n");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(cwd, "wait-count.txt"), "utf8")).resolves.toBe("1");
    const events = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(events).toContain("workflow.cancelRequested");
    expect(events).toContain("workflow.cancelled");
    expect(events).not.toContain("workflow.resumed");
    expect(events).not.toContain("workflow.completed");
  });

  it("includes the retry hint on one line when an interrupted run is not waiting", async ({
    task,
  }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-interrupted");
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    const runName = "interrupted-run";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const events = [
      {
        id: "workflow-started",
        runId: runName,
        workflowId: "waiting",
        timestamp: "2026-01-01T00:00:00.000Z",
        schemaVersion: "v0",
        type: "workflow.started",
        payload: { workflowRef: "./workflows/waiting.mjs" },
      },
      {
        id: "publish-started",
        runId: runName,
        workflowId: "waiting",
        stepId: "publish",
        timestamp: "2026-01-01T00:00:01.000Z",
        schemaVersion: "v0",
        type: "step.started",
        payload: {},
      },
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue", runName],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      `Run is not waiting: ${resolve(cwd, ".trailstep", "runs", runName)}`,
    );
    expect(errors[0]).toContain("If this run failed, was cancelled, or was interrupted mid-step");
    expect(errors[0]).toContain("trailstep retry <workflow-ref> <runName>");
    expect(errors[0]).not.toContain("\n");
  });

  it("recovers a cancelled waiting workflow through retry and a fresh wait", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-cancelled-retry");
    await writeWaitingWorkflowFile(cwd, { dynamicWait: true });
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await main({
      argv: ["cancel", "wait-run"],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    const runDir = join(cwd, ".trailstep", "runs", "wait-run");
    const retryLines: string[] = [];

    await expect(
      main({
        argv: ["retry", "./workflows/waiting.mjs", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: (line) => retryLines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(retryLines.join("\n")).toContain("Cleared pending cancellation: wait-run");
    expect(retryLines.join("\n")).toContain("Workflow waiting:");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).rejects.toThrow();

    // Retry re-enters the interrupted step and parks on a genuinely new wait;
    // answering and continuing that fresh wait is the supported recovery.
    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}'],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines.join("\n")).toContain("Workflow completed:");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).rejects.toThrow();
    const events = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(events).toContain("workflow.retryStarted");
    expect(events).toContain("workflow.resumed");
    expect(events).toContain("workflow.completed");
  });

  it("reruns a check wait without requiring an answer file", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "check-wait");
    await writeCheckWaitingWorkflowFile(cwd);
    await main({
      argv: ["./workflows/check-waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await expect(readFile(join(cwd, "check-count.txt"), "utf8")).resolves.toBe("1");
    const lines: string[] = [];

    await expect(
      main({
        argv: ["continue", "wait-run"],
        cwd,
        env: {},
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    await expect(readFile(join(cwd, "check-count.txt"), "utf8")).resolves.toBe("2");
    expect(lines.join("\n")).toContain("Workflow completed:");
    expect(lines.join("\n")).toContain("check-waiting.mjs");
    const events = await readFile(
      join(cwd, ".trailstep", "runs", "wait-run", "events.jsonl"),
      "utf8",
    );
    expect(events).toContain('"retryAfterSeconds":30');
    expect(events).toContain("wait.satisfied");
    expect(events).toContain("workflow.completed");
  });

  it("does not rerun a wait callback while continuing", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-callback");
    await writeWaitingWorkflowFile(cwd, { dynamicWait: true });
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await expect(readFile(join(cwd, "wait-count.txt"), "utf8")).resolves.toBe("1");

    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}', "--continue"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    await expect(readFile(join(cwd, "wait-count.txt"), "utf8")).resolves.toBe("1");
  });

  it("does not rerun a prompt before a wait while continuing", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-after-prompt");
    await writeWaitingWorkflowFile(cwd, { promptBeforeWait: true });
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await expect(readFile(join(cwd, "prompt-count.txt"), "utf8")).resolves.toBe("2");

    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}', "--continue"],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    await expect(readFile(join(cwd, "prompt-count.txt"), "utf8")).resolves.toBe("2");
    const events = await readFile(
      join(cwd, ".trailstep", "runs", "wait-run", "events.jsonl"),
      "utf8",
    );
    expect(events).toContain('"draft":"v1"');
  });

  it("fails clearly when answering a nonexistent wait", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "wait-missing");
    await writeWaitingWorkflowFile(cwd);
    await main({
      argv: ["./workflows/waiting.mjs", "wait-run", "--input", JSON.stringify({ cwd })],
      cwd,
      env: {},
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    const errors: string[] = [];

    await expect(
      main({
        argv: ["answer", "wait-run", "missing", "--json", '{"approved":true}'],
        cwd,
        env: {},
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/pending wait not found/i);
  });

  it("parses --human-turns as a non-negative integer on interactive modes", () => {
    expect(parseContinueInvocation(["continue", "--json", "{}", "--human-turns", "2"])).toEqual({
      mode: "json",
      json: "{}",
      humanTurns: 2,
    });
    expect(parseContinueInvocation(["continue", "--human-turns", "1"])).toEqual({
      mode: "select",
      humanTurns: 1,
    });
    expect(() =>
      parseContinueInvocation(["continue", "--json", "{}", "--human-turns", "-1"]),
    ).toThrow(/non-negative integer/i);
    expect(() =>
      parseContinueInvocation(["continue", "--json", "{}", "--human-turns", "one"]),
    ).toThrow(/non-negative integer/i);
    expect(() => parseContinueInvocation(["continue", "--json", "{}", "--human-turns"])).toThrow(
      /non-negative integer/i,
    );
    expect(() => parseContinueInvocation(["continue", "wait-run", "--human-turns", "1"])).toThrow(
      /interactive session/i,
    );
    expect(usageText).toContain("--human-turns <n>");
  });

  it("rejects zero human turns on a required interactive step without writing output", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-zero-turns`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(
      interactiveFile,
      interactiveProtocol({
        runDir,
        stepDir,
        outputMode: "json",
        requiresHumanTurn: true,
        attached: true,
      }),
    );
    const errors: string[] = [];

    const exitCode = await main({
      argv: [
        "continue",
        "--json",
        '{"approved":true,"notes":"Self-answered."}',
        "--human-turns",
        "0",
      ],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/interactive_human_turn_required/);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).rejects.toThrow();
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
  });

  it("treats an absent --human-turns as zero on a required interactive step", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-absent-turns`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(
      interactiveFile,
      interactiveProtocol({
        runDir,
        stepDir,
        outputMode: "json",
        requiresHumanTurn: true,
        attached: true,
      }),
    );
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json", '{"approved":true,"notes":"Self-answered."}'],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/interactive_human_turn_required/);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).rejects.toThrow();
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
  });

  it("completes a required interactive step with one human turn and persists the count", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-one-turn`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(
      interactiveFile,
      interactiveProtocol({
        runDir,
        stepDir,
        outputMode: "json",
        requiresHumanTurn: true,
        attached: true,
      }),
    );
    const errors: string[] = [];

    const exitCode = await main({
      argv: [
        "continue",
        "--json",
        '{"approved":true,"notes":"Approved by the user."}',
        "--human-turns",
        "1",
      ],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toContain(
      "Approved by the user.",
    );
    const protocol = JSON.parse(await readFile(interactiveFile, "utf8"));
    expect(protocol).toMatchObject({ status: "completed", humanTurns: 1 });
    expect(errors).toEqual([]);
  });

  it("rejects a required interactive step whose session has no attached TTY", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-unattached`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(
      interactiveFile,
      interactiveProtocol({
        runDir,
        stepDir,
        outputMode: "json",
        requiresHumanTurn: true,
        attached: false,
      }),
    );
    const errors: string[] = [];

    const exitCode = await main({
      argv: [
        "continue",
        "--json",
        '{"approved":true,"notes":"Approved without a human."}',
        "--human-turns",
        "1",
      ],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/interactive_human_turn_unavailable/);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).rejects.toThrow();
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
  });

  it("continues from inline JSON when it matches the stored schema", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-json`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir, outputMode: "json" }));
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json", '{"approved":true,"notes":"Approved."}'],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ approved: true, notes: "Approved." }, null, 2)}\n`,
    );
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "completed"');
    const protocol = JSON.parse(await readFile(interactiveFile, "utf8"));
    expect(protocol).toMatchObject({ humanTurns: 0 });
    expect(errors).toEqual([]);
  });

  it("continues from a JSON file when it matches the stored schema", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-json-file`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir, outputMode: "json" }));
    await writeJson(join(stepDir, "answer.json"), { approved: true, notes: "Approved from file." });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json-file", "answer.json"],
      cwd: join(cwd, "not-the-step-dir"),
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ approved: true, notes: "Approved from file." }, null, 2)}\n`,
    );
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "completed"');
    expect(errors).toEqual([]);
  });

  it("rejects an already completed session", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-completed`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, {
      ...interactiveProtocol({ runDir, stepDir, outputMode: "json" }),
      status: "completed",
    });
    await writeJson(join(stepDir, "output.json"), { approved: true, notes: "Original." });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json", '{"approved":true,"notes":"Replacement."}'],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toContain("Original.");
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "completed"');
    expect(errors.join("\n")).toMatch(/not active|already completed/i);
  });

  it("leaves the session active when submitted JSON fails schema validation", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-invalid-json`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir, outputMode: "json" }));
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json", '{"approved":true,"notes":"Approved.","extra":true}'],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).rejects.toThrow();
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
    expect(errors.join("\n")).toMatch(/schema validation/i);
  });

  it("rejects an interactive protocol that would write output outside the step directory", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-unsafe-path`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    const outsideOutput = join(cwd, "outside-output.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, {
      ...interactiveProtocol({ runDir, stepDir, outputMode: "json" }),
      outputFile: outsideOutput,
    });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json", '{"approved":true,"notes":"Approved."}'],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    await expect(readFile(outsideOutput, "utf8")).rejects.toThrow();
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
    expect(errors.join("\n")).toMatch(/unsafe outputFile/i);
  });

  it("does not replace output.json when validation fails", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-no-replace`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir, outputMode: "json" }));
    await writeJson(join(stepDir, "output.json"), { approved: true, notes: "Still valid." });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "--json", '{"approved":true,"notes":"Replacement.","extra":true}'],
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toContain("Still valid.");
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
    expect(errors.join("\n")).toMatch(/schema validation/i);
  });

  it("continues an active interactive session from a non-empty session file", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-discuss-feature");
    const interactiveFile = join(stepDir, "interactive.json");
    const lines: string[] = [];
    const errors: string[] = [];
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir }));
    await writeFile(join(stepDir, "session-description.md"), "Session notes\n", "utf8");

    const exitCode = await main({
      argv: ["continue", "--session-file", "session-description.md"],
      cwd: join(cwd, "not-the-step-dir"),
      env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ sessionFile: "steps/0001-discuss-feature/session-description.md" }, null, 2)}\n`,
    );
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "completed"');
    expect(lines.join("\n")).toMatch(/interactive session completed/i);
    expect(errors).toEqual([]);
  });

  it("requires TRAILSTEP_INTERACTIVE_FILE for explicit output modes", async () => {
    const errors: string[] = [];

    await expect(
      continueCommand.run(
        { mode: "session-file", path: "session-description.md" },
        {
          cwd: ".",
          env: {},
          io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
        },
      ),
    ).rejects.toThrow(/TRAILSTEP_INTERACTIVE_FILE/i);

    expect(errors).toEqual([]);
  });

  it("prompts to select an active session when continue has no arguments", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "select-active");
    const runDirA = join(cwd, ".trailstep", "runs", "alpha-run");
    const stepDirA = join(runDirA, "steps", "0001-discuss-feature");
    const runDirB = join(cwd, ".trailstep", "runs", "beta-run");
    const stepDirB = join(runDirB, "steps", "0002-approve-plan");
    await mkdir(stepDirA, { recursive: true });
    await mkdir(stepDirB, { recursive: true });
    await writeJson(
      join(stepDirA, "interactive.json"),
      interactiveProtocol({ runDir: runDirA, stepDir: stepDirA }),
    );
    await writeJson(join(stepDirB, "interactive.json"), {
      ...interactiveProtocol({ runDir: runDirB, stepDir: stepDirB }),
      stepId: "approve-plan",
      artifactStepId: "0002-approve-plan",
      runRelativeStepDir: "steps/0002-approve-plan",
      runRelativeSessionDescriptionFile: "steps/0002-approve-plan/session-description.md",
    });
    await writeFile(join(stepDirA, "session-description.md"), "Alpha notes\n", "utf8");
    await writeFile(join(stepDirB, "session-description.md"), "Beta notes\n", "utf8");
    const selectCalls: Array<{ prompt: string; choices: readonly string[] }> = [];
    const prompts: TrailStepCliPrompts = {
      text: async () => "",
      select: async (prompt, choices) => {
        selectCalls.push({ prompt, choices });
        return choices.find((choice) => choice.includes("alpha-run")) ?? choices[0] ?? "";
      },
      confirm: async () => true,
    };

    const exitCode = await main({
      argv: ["continue"],
      cwd,
      env: {},
      prompts,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(selectCalls).toHaveLength(1);
    expect(selectCalls[0]?.choices).toEqual(
      expect.arrayContaining([
        expect.stringContaining("run alpha-run"),
        expect.stringContaining("step discuss-feature"),
        expect.stringContaining("artifact 0001-discuss-feature"),
        expect.stringContaining("mode session-file"),
      ]),
    );
    await expect(readFile(join(stepDirA, "interactive.json"), "utf8")).resolves.toContain(
      '"status": "completed"',
    );
    await expect(readFile(join(stepDirB, "interactive.json"), "utf8")).resolves.toContain(
      '"status": "active"',
    );
  });

  it("fails safely with no target in non-interactive no-arg usage", async ({ task }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-noninteractive`);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue"],
        cwd,
        env: {},
        prompts: undefined,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/requires prompts|non-interactive/i);
  });

  it("prompts for JSON text when the selected no-argument session uses JSON output", async ({
    task,
  }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-json-select`);
    const runDir = join(cwd, ".trailstep", "runs", "json-run");
    const stepDir = join(runDir, "steps", "0001-approve-plan");
    await mkdir(stepDir, { recursive: true });
    await writeJson(
      join(stepDir, "interactive.json"),
      interactiveProtocol({ runDir, stepDir, outputMode: "json" }),
    );
    const prompts: TrailStepCliPrompts = {
      text: async () => '{"approved":true,"notes":"Approved interactively."}',
      select: async (_prompt, choices) => choices[0] ?? "",
      confirm: async () => true,
    };

    await expect(
      main({
        argv: ["continue"],
        cwd,
        env: {},
        prompts,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    await expect(readFile(join(stepDir, "output.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ approved: true, notes: "Approved interactively." }, null, 2)}\n`,
    );
  });

  it("ignores completed and cancelled interactive sessions during selection", async ({ task }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-filter`);
    const activeRunDir = join(cwd, ".trailstep", "runs", "active-run");
    const activeStepDir = join(activeRunDir, "steps", "0001-discuss-feature");
    const completedRunDir = join(cwd, ".trailstep", "runs", "completed-run");
    const completedStepDir = join(completedRunDir, "steps", "0001-discuss-feature");
    const cancelledRunDir = join(cwd, ".trailstep", "runs", "cancelled-run");
    const cancelledStepDir = join(cancelledRunDir, "steps", "0001-discuss-feature");
    await mkdir(activeStepDir, { recursive: true });
    await mkdir(completedStepDir, { recursive: true });
    await mkdir(cancelledStepDir, { recursive: true });
    await writeJson(
      join(activeStepDir, "interactive.json"),
      interactiveProtocol({ runDir: activeRunDir, stepDir: activeStepDir }),
    );
    await writeJson(join(completedStepDir, "interactive.json"), {
      ...interactiveProtocol({ runDir: completedRunDir, stepDir: completedStepDir }),
      status: "completed",
    });
    await writeJson(join(cancelledStepDir, "interactive.json"), {
      ...interactiveProtocol({ runDir: cancelledRunDir, stepDir: cancelledStepDir }),
      status: "cancelled",
    });
    await writeFile(join(activeStepDir, "session-description.md"), "Active notes\n", "utf8");
    const selectedChoices: string[] = [];
    const prompts: TrailStepCliPrompts = {
      text: async () => "",
      select: async (_prompt, choices) => {
        selectedChoices.push(...choices);
        return choices[0] ?? "";
      },
      confirm: async () => true,
    };

    await expect(
      main({
        argv: ["continue"],
        cwd,
        env: {},
        prompts,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(selectedChoices).toHaveLength(1);
    expect(selectedChoices.join("\n")).toContain("active-run");
    expect(selectedChoices.join("\n")).not.toContain("completed-run");
    expect(selectedChoices.join("\n")).not.toContain("cancelled-run");
  });

  it("leaves the session active when the session file is empty", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-empty`);
    const runDir = join(cwd, ".trailstep", "runs", "interactive-run");
    const stepDir = join(runDir, "steps", "0001-discuss-feature");
    const interactiveFile = join(stepDir, "interactive.json");
    await mkdir(stepDir, { recursive: true });
    await writeJson(interactiveFile, interactiveProtocol({ runDir, stepDir }));
    await writeFile(join(stepDir, "session-description.md"), "   \n", "utf8");
    const errors: string[] = [];

    await expect(
      main({
        argv: ["continue", "--session-file", "session-description.md"],
        env: { TRAILSTEP_INTERACTIVE_FILE: interactiveFile },
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    await expect(readFile(join(stepDir, "output.json"), "utf8")).rejects.toThrow();
    await expect(readFile(interactiveFile, "utf8")).resolves.toContain('"status": "active"');
    expect(errors.join("\n")).toMatch(/session file.*empty/i);
  });

  it("resumes an answered parallel track branch through continue", async ({ task }) => {
    const cwd = join(nodeTmpContinueTestsDir(task.id), "parallel-wait");
    await writeParallelWaitingWorkflowFile(cwd);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflows/parallel-waiting.mjs", "parallel-wait", "--input", "{}"],
        cwd,
        env: {},
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const runDir = join(cwd, ".trailstep", "runs", "parallel-wait");
    const waitingBranch = (await readRunBranches(cwd, "parallel-wait")).find(
      (branch) => branch.status === "waiting",
    )?.branchId;
    expect(waitingBranch).toBeDefined();

    lines.length = 0;
    const answerExitCode = await main({
      argv: [
        "answer",
        "parallel-wait",
        "approval",
        "--branch",
        waitingBranch as string,
        "--json",
        '{"approved":true}',
        "--continue",
      ],
      cwd,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(answerExitCode).toBe(0);
    // The continue behind `answer --continue` must resume the answered parallel
    // branch instead of gating on the latest pending wait's missing answer.
    expect(lines.join("\n")).not.toMatch(/still waiting|missing answer/i);
    expect(errors).toEqual([]);

    const eventsText = await readFile(join(runDir, "events.jsonl"), "utf8");
    const resumedEvents = eventsText
      .split("\n")
      .filter((line) => line.includes('"workflow.resumed"'))
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly type: string;
            readonly payload: { readonly resumedStepId?: string };
          },
      );
    expect(resumedEvents).toHaveLength(1);
    const resumedEvent = resumedEvents[0];
    expect(resumedEvent).toBeDefined();
    expect(resumedEvent?.type).toBe("workflow.resumed");
    expect(resumedEvent?.payload.resumedStepId).toBeDefined();
    const answeredStepStarted = resumedEvent?.payload.resumedStepId;
    const stepStartedEvents = eventsText
      .split("\n")
      .filter((line) => line.includes('"step.started"'))
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly type: string;
            readonly stepId?: string;
            readonly payload: { readonly branchId?: string };
          },
      );
    const branchStepStarted = stepStartedEvents.find(
      (event) => event.payload.branchId === waitingBranch,
    );
    expect(branchStepStarted).toBeDefined();
    expect(answeredStepStarted).toBe(branchStepStarted?.stepId);

    const answeredBranchState = (await readRunBranches(cwd, "parallel-wait")).find(
      (branch) => branch.branchId === waitingBranch,
    );
    expect(answeredBranchState?.status).toBe("done");
  });
});

describe("continue no-arg session discovery project scope", () => {
  it("discovers active interactive sessions under TRAILSTEP_RUNS_ROOT from a nested directory (AS5-9)", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, `${task.id}-project-scope`);
    const cwd = join(root, "packages", "sub");
    const runsRoot = join(root, "custom-runs");
    const runDir = join(runsRoot, "alpha-run");
    const stepDir = join(runDir, "steps", "0001-discuss-feature");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(stepDir, { recursive: true });
    await markProjectRoot(root);
    await writeJson(join(stepDir, "interactive.json"), interactiveProtocol({ runDir, stepDir }));
    await writeFile(join(stepDir, "session-description.md"), "Alpha notes\n", "utf8");
    const selectedChoices: string[] = [];
    const prompts: TrailStepCliPrompts = {
      text: async () => "",
      select: async (_prompt, choices) => {
        selectedChoices.push(...choices);
        return choices[0] ?? "";
      },
      confirm: async () => true,
    };

    const exitCode = await main({
      argv: ["continue"],
      cwd,
      env: { TRAILSTEP_RUNS_ROOT: "custom-runs" },
      prompts,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(selectedChoices.join("\n")).toContain("run alpha-run");
    await expect(readFile(join(stepDir, "interactive.json"), "utf8")).resolves.toContain(
      '"status": "completed"',
    );
  });
});

describe("continue --background/--machine-json contract", () => {
  it("parses the run-mode machine and background flags", () => {
    expect(
      parseContinueInvocation(["continue", "run-1", "--background", "--machine-json"]),
    ).toEqual({
      mode: "run",
      runNameOrRunDir: "run-1",
      background: true,
      machineJson: true,
    });
    expect(() =>
      parseContinueInvocation(["continue", "--json", '{"a":1}', "--machine-json"]),
    ).toThrow(/--background and --machine-json apply only/u);
  });

  it("emits a bare background continue payload derived from the run trail", async ({ task }) => {
    const root = join(TEST_ROOT, `${task.id}-machine-bg`);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(join(root, ".trailstep", "runs", "run-1"), { recursive: true });
    await markProjectRoot(root);
    await writeFile(
      join(root, ".trailstep", "runs", "run-1", "events.jsonl"),
      `${JSON.stringify({
        id: "evt-start",
        runId: "run-1",
        workflowId: "wf",
        type: "workflow.started",
        timestamp: new Date(0).toISOString(),
        schemaVersion: "v0",
        payload: {},
      })}\n`,
      "utf8",
    );
    const fakeCli = join(root, "stub-continue-cli.mjs");
    await writeFile(fakeCli, "process.exit(0);\n", "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "run-1", "--background", "--machine-json"],
      cwd: root,
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toEqual({
      resumed: true,
      runDir: expect.stringContaining("run-1"),
      status: "running",
      background: true,
    });
  });

  it("keeps the continue_failed machine code for a continue workflow mismatch refusal", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, `${task.id}-machine-mismatch`);
    await writeMismatchedContinueRun(root);
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "wait-run", "--machine-json"],
      cwd: root,
      env: {},
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      error: { code: string; message: string };
    };
    expect(payload.error.code).toBe("continue_failed");
    expect(payload.error.message).toMatch(/^Continue failed: /);
  });

  it("reports blocked status in continue --machine-json", async ({ task }) => {
    const root = nodeTmpContinueTestsDir(`${task.id}-machine-blocked`);
    await writeBlockedWaitingWorkflowFile(root);
    await expect(
      main({
        argv: ["./workflows/blocked-waiting.mjs", "wait-run", "--input", "{}"],
        cwd: root,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    await expect(
      main({
        argv: ["answer", "wait-run", "approval", "--json", '{"approved":true}'],
        cwd: root,
        env: {},
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "wait-run", "--machine-json"],
      cwd: root,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(JSON.parse(lines[0] as string)).toEqual({
      resumed: true,
      runDir: expect.stringContaining("wait-run"),
      status: "blocked",
    });
  });

  it("emits one JSON error envelope on stderr for an unresolved run", async ({ task }) => {
    const root = join(TEST_ROOT, `${task.id}-machine-miss`);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(root, { recursive: true });
    await markProjectRoot(root);
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "no-such-run", "--background", "--machine-json"],
      cwd: root,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      error: { code: string; message: string; details: Record<string, unknown> };
    };
    expect(payload.error.code).toBe("run_not_found");
    expect(payload.error.message).toContain("no-such-run");
    expect(payload.error.details).toEqual({ resumed: false });
  });
});

async function writeWaitThenAgentWorkflowFile(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    version: 1,
    customProviders: {
      local: { binary: "local-agent", args: ["{{promptFile}}", "{{outputFile}}"] },
    },
    agents: { small: [{ provider: "local" }] },
  });
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "wait-then-agent.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'wait-then-agent',
      input: schema,
      output: schema,
      agents: { builder: { size: 'small' } },
      start: (input) => step({ id: 'publish' })
        .wait({ id: 'approval', kind: 'input', message: 'Approve this change?', output: { approved: 'boolean' } })
        .do(({ waits }) => step({ id: 'delegate' })
          .prompt('answer from configured agent', { output: { answer: 'string' }, agent: 'builder' })
          .do(({ output }) => done({
            approved: waits?.approval?.approved === true,
            answer: output.answer,
          }))({}))(input),
    };`,
    "utf8",
  );
}

async function startWaitThenAgentRun(cwd: string, runName: string): Promise<void> {
  const startErrors: string[] = [];
  const startCode = await main({
    argv: ["./workflows/wait-then-agent.mjs", runName, "--input", "{}"],
    cwd,
    env: {},
    io: { writeLine: () => undefined, writeError: (line) => startErrors.push(line) },
  });
  expect(startCode, startErrors.join("\n")).toBe(0);
  const answerErrors: string[] = [];
  const answerCode = await main({
    argv: ["answer", runName, "approval", "--json", '{"approved":true}'],
    cwd,
    env: {},
    io: { writeLine: () => undefined, writeError: (line) => answerErrors.push(line) },
  });
  expect(answerCode, answerErrors.join("\n")).toBe(0);
}

function providerModeRunner(modes: (string | undefined)[]): WorkingAgentProcessRunner {
  return async (request) => {
    modes.push(request.stderrMode);
    await writeFile(request.outputFile, JSON.stringify({ answer: "from-runner" }), "utf8");
    return { exitCode: 0 };
  };
}

async function spawnBackgroundContinueAndReadArgv(
  root: string,
  runName: string,
  machine: boolean,
): Promise<string[]> {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(root);
  const runDir = join(root, ".trailstep", "runs", runName);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({
      id: "evt-start",
      runId: runName,
      workflowId: "wf",
      type: "workflow.started",
      timestamp: new Date(0).toISOString(),
      schemaVersion: "v0",
      payload: {},
    })}\n`,
    "utf8",
  );
  const dumpPath = join(root, "spawned-argv.json");
  const fakeCli = join(root, "record-argv-cli.mjs");
  await writeFile(
    fakeCli,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(dumpPath)}, JSON.stringify(process.argv));\nprocess.exit(0);\n`,
    "utf8",
  );
  const code = await main({
    argv: ["continue", runName, "--background", ...(machine ? ["--machine-json"] : [])],
    cwd: root,
    env: { TRAILSTEP_CLI_ENTRY: fakeCli },
    io: { writeLine: () => undefined, writeError: () => undefined },
  });
  expect(code).toBe(0);
  return JSON.parse(await readFile(dumpPath, "utf8")) as string[];
}

describe("continue provider stderr mode", () => {
  it("passes providerStderrMode capture for continue --machine-json", async ({ task }) => {
    const root = nodeTmpContinueTestsDir(`${task.id}-provider-stderr-machine`);
    await writeWaitThenAgentWorkflowFile(root);
    await startWaitThenAgentRun(root, "wait-run");
    const modes: (string | undefined)[] = [];
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["continue", "wait-run", "--machine-json"],
      cwd: root,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      workingAgentProcessRunner: providerModeRunner(modes),
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(modes).toEqual(["capture"]);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      resumed: true,
      status: "completed",
    });
  });

  it("passes providerStderrMode mirror for human continue", async ({ task }) => {
    const root = nodeTmpContinueTestsDir(`${task.id}-provider-stderr-human`);
    await writeWaitThenAgentWorkflowFile(root);
    await startWaitThenAgentRun(root, "wait-run");
    const modes: (string | undefined)[] = [];
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["continue", "wait-run"],
      cwd: root,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      workingAgentProcessRunner: providerModeRunner(modes),
    });

    expect(exitCode).toBe(0);
    expect(modes).toEqual(["mirror"]);
    expect(lines.join("\n")).toContain("Workflow completed");
  });

  it("spawns background continue with --machine-json only in machine mode", async ({ task }) => {
    const machineRoot = resolve(nodeTmpContinueTestsDir(`${task.id}-background-machine-flag`));
    const humanRoot = resolve(nodeTmpContinueTestsDir(`${task.id}-background-human-flag`));
    const machineArgv = await spawnBackgroundContinueAndReadArgv(machineRoot, "run-1", true);
    expect(machineArgv).toHaveLength(5);
    expect(machineArgv[2]).toBe("continue");
    expect(machineArgv[3]).toContain(join(".trailstep", "runs", "run-1"));
    expect(machineArgv[4]).toBe("--machine-json");

    const humanArgv = await spawnBackgroundContinueAndReadArgv(humanRoot, "run-1", false);
    expect(humanArgv).toHaveLength(4);
    expect(humanArgv[2]).toBe("continue");
    expect(humanArgv[3]).toContain(join(".trailstep", "runs", "run-1"));
    expect(humanArgv).not.toContain("--machine-json");
  });
});

async function writeContinueCompositionProject(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  await mkdir(join(cwd, "workflows"), { recursive: true });
  await writeFile(
    join(cwd, "workflows", "waiting.mjs"),
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, done, step } = authoring;
export default defineWorkflow({
  id: 'continue-waiting-stage',
  start: (input) =>
    step({ id: 'gate' })
      .wait({ id: 'approval', kind: 'input', message: 'Approve?', output: { approved: 'boolean' } })
      .do(({ waits }) => done({ approved: waits.approval.approved }))(input),
});`,
    "utf8",
  );
  await writeFile(
    join(cwd, "workflows", "fail.mjs"),
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, step } = authoring;
export default defineWorkflow({
  id: 'continue-failing-stage',
  start: () => step({ id: 'fail-work' }).do(() => {
    throw new Error('continue stage boom');
  })(),
});`,
    "utf8",
  );
  await mkdir(join(cwd, ".mountain", "flows"), { recursive: true });
  await writeFile(
    join(cwd, ".mountain", "flows", "composed.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        description: "Continue composition",
        steps: [
          { id: "step1", use: "./workflows/waiting.mjs" },
          { id: "step2", use: "./workflows/fail.mjs" },
        ],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

describe("continue composition failure envelopes", () => {
  it("emits one composition_stage_failed envelope when continue hits a failing stage", async ({
    task,
  }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-composition-continue`);
    await writeContinueCompositionProject(cwd);
    const silent = { writeLine: () => undefined, writeError: () => undefined };
    await expect(
      main({
        argv: ["flow://composed", "continue-comp-run", "--input", "{}"],
        cwd,
        env: {},
        io: silent,
      }),
    ).resolves.toBe(0);
    await expect(
      main({
        argv: ["answer", "continue-comp-run", "approval", "--json", '{"approved":true}'],
        cwd,
        env: {},
        io: silent,
      }),
    ).resolves.toBe(0);

    const lines: string[] = [];
    const errors: string[] = [];
    const exitCode = await main({
      argv: ["continue", "continue-comp-run", "--machine-json"],
      cwd,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly details: Record<string, unknown>;
      };
    };
    expect(payload.error.code).toBe("composition_stage_failed");
    expect(payload.error.message).toContain("flow://composed");
    expect(payload.error.message).toContain("step2");
    expect(payload.error.message).toContain("./workflows/fail.mjs");
    expect(payload.error.details).toMatchObject({
      composition: "flow://composed",
      stepId: "step2",
      ref: "./workflows/fail.mjs",
      failure: {
        code: expect.any(String),
        message: expect.stringContaining("continue stage boom"),
      },
    });
  });

  it("keeps typed continue failure codes without prose classification", async ({ task }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-continue-not-waiting`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    const runDir = join(cwd, ".trailstep", "runs", "not-waiting-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({
        id: "evt-start",
        runId: "not-waiting-run",
        workflowId: "wf",
        type: "workflow.started",
        timestamp: new Date(0).toISOString(),
        schemaVersion: "v0",
        payload: {},
      })}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];
    const exitCode = await main({
      argv: ["continue", "not-waiting-run", "--machine-json"],
      cwd,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      readonly error: { readonly code: string };
    };
    expect(payload.error.code).toBe("run_not_waiting");
  });

  it("emits continue_failed when the run's recorded direct workflow file is missing", async ({
    task,
  }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-continue-missing-workflow`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    const runDir = join(cwd, ".trailstep", "runs", "missing-workflow-run");
    await mkdir(join(runDir, "waits"), { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        JSON.stringify({
          id: "evt-start",
          runId: "missing-workflow-run",
          workflowId: "wf",
          type: "workflow.started",
          timestamp: new Date(0).toISOString(),
          schemaVersion: "v0",
          payload: { workflowRef: "./missing-workflow.mjs" },
        }),
        JSON.stringify({
          id: "evt-wait",
          runId: "missing-workflow-run",
          workflowId: "wf",
          type: "wait.started",
          timestamp: new Date(0).toISOString(),
          schemaVersion: "v0",
          payload: {
            waitId: "wait-1",
            kind: "input",
            message: "Need a value",
            artifactPaths: {
              requestFile: "waits/wait-1.request.json",
              answerFile: "waits/wait-1.answer.json",
            },
          },
        }),
      ].join("\n")}\n`,
      "utf8",
    );
    await writeJson(join(runDir, "waits", "wait-1.request.json"), {
      outputSchema: { type: "object" },
    });
    await writeJson(join(runDir, "waits", "wait-1.answer.json"), { decision: "yes" });
    const lines: string[] = [];
    const errors: string[] = [];
    const exitCode = await main({
      argv: ["continue", "missing-workflow-run", "--machine-json"],
      cwd,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    expect(payload.error.code).toBe("continue_failed");
    expect(payload.error.message).toContain("Direct workflow file not found");
  });

  it("propagates a typed composition envelope from a background machine child", async ({
    task,
  }) => {
    const cwd = nodeTmpContinueTestsDir(`${task.id}-background-composition-error`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    const runDir = join(cwd, ".trailstep", "runs", "bg-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({
        id: "evt-start",
        runId: "bg-run",
        workflowId: "flow://composed",
        type: "workflow.started",
        timestamp: new Date(0).toISOString(),
        schemaVersion: "v0",
        payload: {},
      })}\n`,
      "utf8",
    );
    const fakeCli = join(cwd, "failing-machine-cli.mjs");
    await writeFile(
      fakeCli,
      `process.stderr.write(JSON.stringify({ error: { code: "composition_stage_failed", message: "Composition flow://composed stage step2 failed", details: { composition: "flow://composed", stepId: "step2", ref: "./workflows/fail.mjs", failure: { code: "step_failed", message: "boom" } } } }) + "\\n");\nprocess.exit(1);\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];
    const exitCode = await main({
      argv: ["continue", "bg-run", "--background", "--machine-json"],
      cwd,
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });
    expect(exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload = JSON.parse(errors[0] as string) as {
      readonly error: { readonly code: string; readonly details: Record<string, unknown> };
    };
    expect(payload.error.code).toBe("composition_stage_failed");
    expect(payload.error.details).toMatchObject({
      composition: "flow://composed",
      stepId: "step2",
      ref: "./workflows/fail.mjs",
      failure: { code: "step_failed", message: "boom" },
    });
  });
});
