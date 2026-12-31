import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import { CliCommandError } from "../../../command-contract/command-contract.js";
import { retryCommand } from "./retry-command.js";

const TEST_ROOT = tmpProject("trailstep-retry-command-tests-");

async function writeRetryWorkflow(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  await writeFile(
    join(cwd, "workflow.mjs"),
    `import { access } from 'node:fs/promises';
    import { dirname, join } from 'node:path';
    import { fileURLToPath } from 'node:url';
    import { authoring } from '@trailstep/core';
    const { document, done, step } = authoring;
    const workflowDir = dirname(fileURLToPath(import.meta.url));
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export const retryFeature = {
      id: 'retryFeature',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'review' }).do(async (stepInput) => {
        let fixed = true;
        try {
          await access(join(workflowDir, 'fixed.txt'));
        } catch {
          fixed = false;
        }
        await document(fixed ? 'retried attempt' : 'failed attempt');
        if (!fixed) {
          throw new Error('review unavailable');
        }
        return done({ ...stepInput, reviewed: true });
      })(input),
    };`,
    "utf8",
  );
}

async function writeBlockedRetryWorkflow(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  await writeFile(
    join(cwd, "workflow.mjs"),
    `import { access } from 'node:fs/promises';
    import { dirname, join } from 'node:path';
    import { fileURLToPath } from 'node:url';
    import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const workflowDir = dirname(fileURLToPath(import.meta.url));
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export const retryFeature = {
      id: 'retryFeature',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'review' }).do(async (stepInput) => {
        let fixed = true;
        try {
          await access(join(workflowDir, 'fixed.txt'));
        } catch {
          fixed = false;
        }
        if (!fixed) {
          throw new Error('review unavailable');
        }
        return done({ status: 'blocked', summary: 'Retry blocked' });
      })(input),
    };`,
    "utf8",
  );
}

function parseEvents(jsonl: string): readonly { type: string; payload: Record<string, unknown> }[] {
  return jsonl
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; payload: Record<string, unknown> });
}

async function writeWaitingWorkflow(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  await mkdir(join(cwd, "workflows"), { recursive: true });
  await writeFile(
    join(cwd, "workflows", "waiting.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'waiting',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'publish' })
        .wait({ id: 'approval', kind: 'input', message: 'Approve this change?', output: { approved: 'boolean' } })
        .do(({ waits }) => done({ ok: waits.approval.approved }))(input),
    };`,
    "utf8",
  );
}

describe("retry command", () => {
  it("rejects a reserved run name before touching its event trail", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRetryWorkflow(cwd);
    const stagingDir = join(cwd, ".trailstep", "runs", ".staging");
    await mkdir(stagingDir, { recursive: true });
    const eventsPath = join(stagingDir, "events.jsonl");
    const original = '{"type":"workflow.started","payload":{}}\n';
    await writeFile(eventsPath, original, "utf8");
    const errors: string[] = [];

    await expect(
      main({
        argv: ["retry", "./workflow.mjs#retryFeature", ".staging"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/reserved for TrailStep storage infrastructure/i);
    expect(errors.join("\n")).not.toMatch(/\n\s+at /u);
    await expect(readFile(eventsPath, "utf8")).resolves.toBe(original);
  });

  it("fails safely with no target in non-interactive mode", async () => {
    const errors: string[] = [];

    await expect(
      main({
        argv: ["retry"],
        prompts: undefined,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/explicit retry target|required/i);
  });

  it("exits cleanly when no eligible failed runs exist", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["retry"],
        cwd,
        prompts: { text: async () => "", select: async () => "" },
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines.join("\n")).toMatch(/No eligible failed runs found/i);
  });

  it("prompts to select and confirm an eligible failed run when retry has no arguments", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeRetryWorkflow(cwd);
    const errors: string[] = [];

    for (const runName of ["failed-alpha", "failed-beta"]) {
      await expect(
        main({
          argv: ["./workflow.mjs#retryFeature", runName, "--input", "{}"],
          cwd,
          io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
        }),
      ).resolves.toBe(1);
    }

    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    await expect(
      main({
        argv: ["./workflow.mjs#retryFeature", "completed-run", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const selectCalls: { prompt: string; choices: readonly string[] }[] = [];
    const lines: string[] = [];

    await expect(
      main({
        argv: ["retry"],
        cwd,
        prompts: {
          text: async () => "./workflow.mjs#retryFeature",
          select: async (prompt, choices) => {
            selectCalls.push({ prompt, choices });
            if (prompt.includes("confirm") || prompt.includes("Retry run")) {
              return "yes";
            }
            return choices.find((choice) => choice.includes("failed-beta")) ?? choices[0] ?? "";
          },
        },
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(selectCalls[0]).toMatchObject({ prompt: "Select a failed run to retry" });
    expect(selectCalls[0]?.choices).toHaveLength(2);
    expect(selectCalls[0]?.choices.join("\n")).toContain("failed-alpha");
    expect(selectCalls[0]?.choices.join("\n")).toContain("failed-beta");
    expect(selectCalls[0]?.choices.join("\n")).not.toContain("completed-run");
    expect(selectCalls[0]?.choices.join("\n")).toMatch(
      /retryFeature.*latest.*step review.*review unavailable/,
    );
    expect(selectCalls[1]).toMatchObject({
      prompt: "Retry run failed-beta for workflow retryFeature?",
    });

    const events = parseEvents(
      await readFile(join(cwd, ".trailstep", "runs", "failed-beta", "events.jsonl"), "utf8"),
    );
    expect(events.map((event) => event.type)).toContain("workflow.retryStarted");
    expect(lines.join("\n")).toContain(join(cwd, ".trailstep", "runs", "failed-beta"));
  });

  it("includes a dangling step.started run in the no-argument eligible retry prompt", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeRetryWorkflow(cwd);
    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    const runName = "dangling-run";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    const danglingEvents = [
      {
        id: "workflow-started",
        runId: runName,
        workflowId: "retryFeature",
        timestamp: "2026-01-01T00:00:00.000Z",
        schemaVersion: "v0",
        type: "workflow.started",
        payload: { input: {}, workflowRef: "./workflow.mjs#retryFeature" },
      },
      {
        id: "review-started",
        runId: runName,
        workflowId: "retryFeature",
        stepId: "review",
        timestamp: "2026-01-01T00:00:01.000Z",
        schemaVersion: "v0",
        type: "step.started",
        payload: {},
      },
    ];
    await writeFile(
      join(runDir, "events.jsonl"),
      `${danglingEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );

    const selectCalls: { prompt: string; choices: readonly string[] }[] = [];
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["retry"],
        cwd,
        prompts: {
          text: async () => "./workflow.mjs#retryFeature",
          select: async (prompt, choices) => {
            selectCalls.push({ prompt, choices });
            if (prompt.includes("confirm") || prompt.includes("Retry run")) {
              return "yes";
            }
            return choices.find((choice) => choice.includes(runName)) ?? choices[0] ?? "";
          },
        },
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(selectCalls[0]).toMatchObject({ prompt: "Select a failed run to retry" });
    expect(selectCalls[0]?.choices.join("\n")).toMatch(
      /retryFeature.*dangling-run.*interrupted step review/,
    );
    const events = parseEvents(await readFile(join(runDir, "events.jsonl"), "utf8"));
    expect(events.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "workflow.retryStarted",
      "step.started",
      "step.completed",
      "branch.statusChanged",
      "workflow.completed",
    ]);
    expect(events[2]?.payload).toMatchObject({
      retryKind: "manual",
      retriedStepId: "review",
      sourceFailureEventId: "review-started",
      sourceFailureReplayPosition: 1,
    });
    expect(lines.join("\n")).toContain(runDir);
  });

  it("fresh retry starts a new run from the original input and leaves the old run unchanged", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeRetryWorkflow(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflow.mjs#retryFeature", "fresh-me", "--input", '{"topic":"retry"}'],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    const oldRunDir = join(cwd, ".trailstep", "runs", "fresh-me");
    const oldEventsBefore = await readFile(join(oldRunDir, "events.jsonl"), "utf8");
    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    const lines: string[] = [];

    await expect(
      main({
        argv: ["retry", "./workflow.mjs#retryFeature", "fresh-me", "--fresh"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const freshRunDir = join(cwd, ".trailstep", "runs", "fresh-me-2");
    const oldEventsAfter = await readFile(join(oldRunDir, "events.jsonl"), "utf8");
    const freshEvents = parseEvents(await readFile(join(freshRunDir, "events.jsonl"), "utf8"));

    expect(oldEventsAfter).toBe(oldEventsBefore);
    expect(freshEvents.map((event) => event.type)).not.toContain("workflow.retryStarted");
    expect(freshEvents[0]?.payload).toMatchObject({ input: { topic: "retry" } });
    expect(lines.join("\n")).toContain(freshRunDir);
  });

  it("retries an explicitly targeted failed run and preserves failed attempt artifacts", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeRetryWorkflow(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflow.mjs#retryFeature", "retry-me", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    const runDir = join(cwd, ".trailstep", "runs", "retry-me");
    const failedStepDir = join(runDir, "steps", "0001-review");
    expect((await stat(failedStepDir)).isDirectory()).toBe(true);
    await expect(readFile(join(failedStepDir, "document-1.md"), "utf8")).resolves.toBe(
      "failed attempt",
    );

    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    const lines: string[] = [];

    await expect(
      main({
        argv: ["retry", "./workflow.mjs#retryFeature", "retry-me"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const retriedStepDir = join(runDir, "steps", "0002-review");
    const events = parseEvents(await readFile(join(runDir, "events.jsonl"), "utf8"));

    expect(events.map((event) => event.type)).toContain("workflow.retryStarted");
    expect(events.find((event) => event.type === "workflow.retryStarted")?.payload).toMatchObject({
      retryKind: "manual",
      sourceFailureEventId: expect.any(String),
      sourceFailureReplayPosition: expect.any(Number),
    });
    await expect(readFile(join(failedStepDir, "document-1.md"), "utf8")).resolves.toBe(
      "failed attempt",
    );
    await expect(readFile(join(retriedStepDir, "document-1.md"), "utf8")).resolves.toBe(
      "retried attempt",
    );
    await expect(stat(join(cwd, ".trailstep", "runs", "retry-me-2"))).rejects.toThrow();
    expect(lines.join("\n")).toContain(runDir);
  });

  it("reports blocked retry output without claiming completion", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-blocked`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeBlockedRetryWorkflow(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflow.mjs#retryFeature", "blocked-retry", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);
    expect(errors.join("\n")).toContain("review unavailable");

    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    const lines: string[] = [];
    await expect(
      main({
        argv: ["retry", "./workflow.mjs#retryFeature", "blocked-retry"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    expect(output).toContain("! Workflow blocked: Retry blocked");
    expect(output).toContain(
      `Workflow blocked: ${resolve(cwd, "workflow.mjs")}#retryFeature at ${resolve(cwd, ".trailstep", "runs", "blocked-retry")}`,
    );
    expect(output).not.toContain("Workflow completed");
  });

  it("reports a retry refusal against a completed run as Retry failed", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeRetryWorkflow(cwd);
    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    const completedErrors: string[] = [];

    await expect(
      main({
        argv: ["./workflow.mjs#retryFeature", "completed-run", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => completedErrors.push(line) },
      }),
    ).resolves.toBe(0);
    expect(completedErrors).toEqual([]);

    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["retry", "./workflow.mjs#retryFeature", "completed-run"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^Retry failed: /);
    expect(errors[0]).toContain("Retry target has no latest unresolved failure.");
    expect(errors[0]).not.toMatch(/^Workflow failed:/);
    expect(lines.join("\n")).not.toContain("Workflow failed");
    const events = parseEvents(
      await readFile(join(cwd, ".trailstep", "runs", "completed-run", "events.jsonl"), "utf8"),
    );
    expect(events.map((event) => event.type)).not.toContain("workflow.failed");
  });

  it("retries a cancelled run and consumes its pending cancellation", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeWaitingWorkflow(cwd);
    const errors: string[] = [];
    const io = { writeLine: () => undefined, writeError: (line: string) => errors.push(line) };

    // The run starts and parks on a wait.
    await expect(
      main({
        argv: ["./workflows/waiting.mjs", "wait-run", "--input", "{}"],
        cwd,
        io,
      }),
    ).resolves.toBe(0);

    // Cancelling it leaves a pending cancellation request behind.
    await expect(main({ argv: ["cancel", "wait-run"], cwd, io })).resolves.toBe(0);
    const runDir = join(cwd, ".trailstep", "runs", "wait-run");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).resolves.toContain("requestedAt");

    const lines: string[] = [];
    await expect(
      main({
        argv: ["retry", "./workflows/waiting.mjs", "wait-run"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    // The retry consumes the pending cancellation, so the retried run is not
    // cancelled again by the request it replaces.
    expect(lines.join("\n")).toContain("Cleared pending cancellation: wait-run");
    await expect(readFile(join(runDir, "cancel.json"), "utf8")).rejects.toThrow();

    const events = parseEvents(await readFile(join(runDir, "events.jsonl"), "utf8"));
    const types = events.map((event) => event.type);
    expect(types).toContain("workflow.cancelRequested");
    expect(types).toContain("workflow.cancelled");
    expect(types).toContain("workflow.retryStarted");
    // The retried run re-executed the cancelled step and is waiting again; the
    // branch status transition follows the wait event on the trail.
    expect(types.filter((type) => type === "step.started")).toHaveLength(2);
    expect(types.at(-2)).toBe("wait.started");
    expect(types.at(-1)).toBe("branch.statusChanged");
    expect(events.at(-1)?.payload).toMatchObject({ status: "waiting" });
    expect(errors.join("\n")).toBe("");
  });
});

async function writeCompositionRetryProject(
  cwd: string,
  options: { readonly failing: boolean },
): Promise<void> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(join(cwd, "workflows"), { recursive: true });
  await markProjectRoot(cwd);
  await writeFile(
    join(cwd, "workflows", "stage1.mjs"),
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, done, step } = authoring;
export default defineWorkflow({
  id: 'stage-one',
  start: () => step({ id: 'stage-one-work' }).do(() => done({ value: 1 }))(),
});`,
    "utf8",
  );
  await writeFile(
    join(cwd, "workflows", "stage2.mjs"),
    `import { access } from 'node:fs/promises';
import { authoring } from '@trailstep/core';
const { defineWorkflow, done, step } = authoring;
export default defineWorkflow({
  id: 'stage-two',
  start: () => step({ id: 'stage-two-work' }).do(async () => {
    let fixed = true;
    try {
      await access(${JSON.stringify(join(cwd, "fixed.txt"))});
    } catch {
      fixed = false;
    }
    if (!fixed) {
      throw new Error('stage two unavailable');
    }
    return done({ value: 2 });
  })(),
});`,
    "utf8",
  );
  if (!options.failing) {
    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
  }
  await mkdir(join(cwd, ".mountain", "flows"), { recursive: true });
  await writeFile(
    join(cwd, ".mountain", "flows", "composed.json"),
    JSON.stringify({
      schemaVersion: 1,
      description: "Composed retry flow",
      steps: [
        { id: "stage1", use: "./workflows/stage1.mjs" },
        { id: "stage2", use: "./workflows/stage2.mjs" },
      ],
    }),
    "utf8",
  );
}

describe("retry composition failure preservation", () => {
  it("preserves typed composition_stage_failed details and human stderr with empty stdout", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-composition-failure`);
    await writeCompositionRetryProject(cwd, { failing: true });
    const runIoLines: string[] = [];
    const runIoErrors: string[] = [];
    const initial = await main({
      argv: ["flow://composed", "comp-run", "--input", "{}"],
      cwd,
      homeDir: join(cwd, "home"),
      env: { NODE_ENV: "test" },
      io: {
        writeLine: (line) => runIoLines.push(line),
        writeError: (line) => runIoErrors.push(line),
      },
    });
    expect(initial).toBe(1);

    const directLines: string[] = [];
    let directError: unknown;
    try {
      await retryCommand.run(
        {
          mode: "explicit",
          workflowId: "flow://composed",
          workflowRunName: "comp-run",
          filter: { mode: "default" },
          fresh: false,
        },
        {
          cwd,
          homeDir: join(cwd, "home"),
          env: { NODE_ENV: "test" },
          io: { writeLine: (line) => directLines.push(line), writeError: () => undefined },
        },
      );
    } catch (error) {
      directError = error;
    }
    expect(directError).toBeInstanceOf(CliCommandError);
    const typed = directError as CliCommandError;
    expect(typed.code).toBe("composition_stage_failed");
    expect(typed.message).toContain("flow://composed");
    expect(typed.message).toContain("stage2");
    expect(typed.message).toContain("./workflows/stage2.mjs");
    expect(typed.message).toContain("stage two unavailable");
    expect(typed.details).toMatchObject({
      composition: "flow://composed",
      stepId: "stage2",
      ref: "./workflows/stage2.mjs",
      failure: {
        code: expect.any(String),
        message: expect.stringContaining("stage two unavailable"),
      },
    });
    expect(directLines).toEqual([]);

    const lines: string[] = [];
    const errors: string[] = [];
    const humanExit = await main({
      argv: ["retry", "flow://composed", "comp-run"],
      cwd,
      homeDir: join(cwd, "home"),
      env: { NODE_ENV: "test" },
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });
    expect(humanExit).toBe(1);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Composition flow://composed stage stage2");
    expect(errors[0]).toContain("./workflows/stage2.mjs");
    expect(errors[0]).toContain("stage two unavailable");
  });

  it("leaves a successful composition retry unaffected", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-composition-success`);
    await writeCompositionRetryProject(cwd, { failing: true });
    const silentIo = { writeLine: () => undefined, writeError: () => undefined };
    await expect(
      main({
        argv: ["flow://composed", "comp-success", "--input", "{}"],
        cwd,
        homeDir: join(cwd, "home"),
        env: { NODE_ENV: "test" },
        io: silentIo,
      }),
    ).resolves.toBe(1);
    await writeFile(join(cwd, "fixed.txt"), "fixed\n", "utf8");
    const lines: string[] = [];
    const errors: string[] = [];
    await expect(
      main({
        argv: ["retry", "flow://composed", "comp-success"],
        cwd,
        homeDir: join(cwd, "home"),
        env: { NODE_ENV: "test" },
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);
    expect(errors).toEqual([]);
    expect(lines.join("\n")).toContain("Workflow completed: flow://composed");
  });
});
