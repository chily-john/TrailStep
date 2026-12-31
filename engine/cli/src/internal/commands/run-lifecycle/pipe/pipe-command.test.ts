import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import { parsePipeInvocation } from "./parse-pipe-args.js";

const TEST_ROOT = tmpProject("trailstep-pipe-command-tests-");

interface CliResult {
  readonly code: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}

async function createCwd(name: string): Promise<string> {
  const cwd = join(TEST_ROOT, name);
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(join(cwd, "workflows"), { recursive: true });
  await markProjectRoot(cwd);
  return cwd;
}

async function runCli(cwd: string, argv: readonly string[]): Promise<CliResult> {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await main({
    argv,
    cwd,
    homeDir: join(cwd, "home"),
    env: { NODE_ENV: "test" },
    io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
  });
  return { code, lines, errors };
}

async function writeNumberStage(
  cwd: string,
  fileName: string,
  workflowId: string,
  delta: number,
): Promise<string> {
  const path = join(cwd, "workflows", fileName);
  await writeFile(
    path,
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, done, jsonSchema, step } = authoring;
export default defineWorkflow({
  id: '${workflowId}',
  input: jsonSchema({
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  }),
  output: jsonSchema({
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  }),
  start: (input) =>
    step({ id: '${workflowId}-work' }).do((stepInput) =>
      done({ value: stepInput.value + ${delta} }),
    )(input),
});`,
    "utf8",
  );
  return `./workflows/${fileName}`;
}

async function writeFailingStage(cwd: string): Promise<string> {
  await writeFile(
    join(cwd, "workflows", "fail.mjs"),
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, step } = authoring;
export default defineWorkflow({
  id: 'failing-stage',
  start: () => step({ id: 'fail-work' }).do(() => {
    throw new Error('stage boom');
  })(),
});`,
    "utf8",
  );
  return "./workflows/fail.mjs";
}

async function writeBlockedStage(cwd: string): Promise<string> {
  await writeFile(
    join(cwd, "workflows", "blocked.mjs"),
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, done, step } = authoring;
export default defineWorkflow({
  id: 'blocked-stage',
  start: () =>
    step({ id: 'blocked-work' }).do(() =>
      done({ status: 'blocked', summary: 'blocked by stage' }),
    )(),
});`,
    "utf8",
  );
  return "./workflows/blocked.mjs";
}

async function writeWaitingStage(cwd: string): Promise<string> {
  await writeFile(
    join(cwd, "workflows", "waiting.mjs"),
    `import { authoring } from '@trailstep/core';
const { defineWorkflow, done, jsonSchema, step } = authoring;
export default defineWorkflow({
  id: 'waiting-stage',
  input: jsonSchema({
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  }),
  output: jsonSchema({
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  }),
  start: (input) =>
    step({ id: 'gate' })
      .wait({ id: 'approval', kind: 'input', message: 'Approve?', output: { approved: 'boolean' } })
      .do(({ waits }) => done({ value: waits.approval.approved ? 10 : -1 }))(input),
});`,
    "utf8",
  );
  return "./workflows/waiting.mjs";
}

async function writeSavedFlowFile(cwd: string, name: string, descriptor: unknown): Promise<string> {
  const path = join(cwd, ".mountain", "flows", `${name}.json`);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(descriptor, null, 2)}\n`, "utf8");
  return path;
}

function parseSuccess(result: CliResult): Record<string, unknown> {
  expect(result.code).toBe(0);
  expect(result.errors).toEqual([]);
  expect(result.lines).toHaveLength(1);
  return JSON.parse(result.lines[0] as string) as Record<string, unknown>;
}

function parseFailure(result: CliResult): {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: Record<string, unknown>;
  };
} {
  expect(result.code).toBe(1);
  expect(result.lines).toEqual([]);
  expect(result.errors).toHaveLength(1);
  return JSON.parse(result.errors[0] as string) as {
    readonly error: {
      readonly code: string;
      readonly message: string;
      readonly details: Record<string, unknown>;
    };
  };
}

async function runNames(cwd: string): Promise<readonly string[]> {
  try {
    return (await readdir(join(cwd, ".trailstep", "runs"))).sort();
  } catch {
    return [];
  }
}

async function readCompletedOutput(cwd: string, runId: string): Promise<Record<string, unknown>> {
  const text = await readFile(join(cwd, ".trailstep", "runs", runId, "events.jsonl"), "utf8");
  const events = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; payload: Record<string, unknown> });
  const completed = events.find((event) => event.type === "workflow.completed");
  return completed?.payload.output as Record<string, unknown>;
}

describe("parsePipeInvocation", () => {
  it("parses the quoted pipe expression, flags and input overrides", () => {
    const parsed = parsePipeInvocation([
      "pipe",
      " ./a.mjs | @pkg#b | flow://saved | pkg:exp ",
      "--input",
      "{}",
      "--key",
      "v",
      "--save",
      "combo",
      "--json",
    ]);

    expect(parsed).toEqual({
      expression: " ./a.mjs | @pkg#b | flow://saved | pkg:exp ",
      refs: ["./a.mjs", "@pkg#b", "flow://saved", "pkg:exp"],
      input: { kind: "inline", json: "{}" },
      inputOverrides: [{ kind: "flag", path: "key", rawValue: "v", source: "--key" }],
      save: "combo",
      json: true,
    });
  });

  it("accepts flags before the expression and shared --set parsing", () => {
    const parsed = parsePipeInvocation([
      "pipe",
      "--save",
      "combo",
      "--set",
      "nested.value=true",
      "--force",
      "./a.mjs | ./b.mjs",
    ]);

    expect(parsed).toMatchObject({
      refs: ["./a.mjs", "./b.mjs"],
      save: "combo",
      force: true,
      inputOverrides: [
        { kind: "set", path: "nested.value", rawValue: "true", source: "--set nested.value" },
      ],
    });
  });

  it("does not shell-interpret the expression", () => {
    const parsed = parsePipeInvocation(["pipe", "./a.mjs | $(touch pwned); echo hi"]);
    expect(parsed.refs).toEqual(["./a.mjs", "$(touch pwned); echo hi"]);
  });

  it("rejects empty expressions, empty segments, extra positionals and bad flag shapes", () => {
    const invalid: readonly (readonly string[])[] = [
      ["pipe"],
      ["pipe", ""],
      ["pipe", "   "],
      ["pipe", "./a.mjs | | ./b.mjs"],
      ["pipe", "| ./a.mjs"],
      ["pipe", "./a.mjs |"],
      ["pipe", "./a.mjs | ./b.mjs", "./c.mjs"],
      ["pipe", "./a.mjs", "--force"],
      ["pipe", "./a.mjs", "--input", "{}", "--input-file", "input.json"],
    ];
    for (const argv of invalid) {
      expect(() => parsePipeInvocation(argv)).toThrow(CliUsageError);
    }
  });
});

describe("pipe command", () => {
  it("runs an unsaved pipe composition with canonical pipe:// persistence", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);
    const second = await writeNumberStage(cwd, "second.mjs", "second-stage", 2);

    const result = await runCli(cwd, [
      "pipe",
      `${first} | ${second}`,
      "--input",
      '{"value":2}',
      "--json",
    ]);
    const payload = parseSuccess(result);
    expect(payload.workflow).toMatch(/^pipe:\/\//u);
    expect(payload.savedFlow).toBeUndefined();
    await expect(
      readFile(
        join(cwd, ".trailstep", "runs", payload.runId as string, "workflow-ref.json"),
        "utf8",
      ),
    ).resolves.toBe(`${JSON.stringify({ workflowRef: payload.workflow }, null, 2)}\n`);
    expect(await readCompletedOutput(cwd, payload.runId as string)).toEqual({ value: 5 });
    await expect(statMountainFlows(cwd)).resolves.toEqual([]);
  });

  it("--save writes the validated descriptor atomically before running and runs as flow://", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);
    const second = await writeNumberStage(cwd, "second.mjs", "second-stage", 2);

    const result = await runCli(cwd, [
      "pipe",
      `${first} | ${second}`,
      "--save",
      "saved-combo",
      "--input",
      '{"value":2}',
      "--json",
    ]);
    const payload = parseSuccess(result);
    const savedPath = join(cwd, ".mountain", "flows", "saved-combo.json");
    expect(payload.workflow).toBe("flow://saved-combo");
    expect(payload.savedFlow).toEqual({ name: "saved-combo", path: savedPath });
    const descriptor = JSON.parse(await readFile(savedPath, "utf8")) as Record<string, unknown>;
    expect(descriptor).toEqual({
      schemaVersion: 1,
      description: `Composition of 2 stages: ${first} | ${second}`,
      steps: [
        { id: "step-1", use: first },
        { id: "step-2", use: second },
      ],
    });
    expect(await readCompletedOutput(cwd, payload.runId as string)).toEqual({ value: 5 });
    await expect(
      readFile(
        join(cwd, ".trailstep", "runs", payload.runId as string, "workflow-ref.json"),
        "utf8",
      ),
    ).resolves.toBe(`${JSON.stringify({ workflowRef: "flow://saved-combo" }, null, 2)}\n`);

    const listed = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect(
      (listed.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["flow://saved-combo"]);

    const rerun = await runCli(cwd, ["flow://saved-combo", "--input", '{"value":3}', "--json"]);
    const rerunPayload = parseSuccess(rerun);
    expect(rerunPayload.workflow).toBe("flow://saved-combo");
    expect(await readCompletedOutput(cwd, rerunPayload.runId as string)).toEqual({ value: 6 });
  });

  it("refuses overwrite without --force and overwrites atomically with --force", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);
    const second = await writeNumberStage(cwd, "second.mjs", "second-stage", 2);

    parseSuccess(
      await runCli(cwd, [
        "pipe",
        `${first} | ${second}`,
        "--save",
        "combo",
        "--input",
        '{"value":1}',
        "--json",
      ]),
    );
    const savedPath = join(cwd, ".mountain", "flows", "combo.json");
    const original = await readFile(savedPath, "utf8");
    const before = await runNames(cwd);

    const refused = await runCli(cwd, [
      "pipe",
      `${first} | ${first}`,
      "--save",
      "combo",
      "--input",
      '{"value":1}',
      "--json",
    ]);
    const refusedPayload = parseFailure(refused);
    expect(refusedPayload.error.code).toBe("saved_flow_exists");
    await expect(readFile(savedPath, "utf8")).resolves.toBe(original);
    expect(await runNames(cwd)).toEqual(before);

    const forced = await runCli(cwd, [
      "pipe",
      `${first} | ${first}`,
      "--save",
      "combo",
      "--force",
      "--input",
      '{"value":1}',
      "--json",
    ]);
    const forcedPayload = parseSuccess(forced);
    expect(forcedPayload.workflow).toBe("flow://combo");
    const overwritten = JSON.parse(await readFile(savedPath, "utf8")) as {
      readonly steps: readonly { readonly use: string }[];
    };
    expect(overwritten.steps.map((step) => step.use)).toEqual([first, first]);
    expect(await readCompletedOutput(cwd, forcedPayload.runId as string)).toEqual({ value: 3 });
  });

  it("rejects --save self-cycles and nested cycles before writing or running", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);

    const before = await runNames(cwd);
    const self = await runCli(cwd, [
      "pipe",
      `${first} | flow://self`,
      "--save",
      "self",
      "--input",
      '{"value":1}',
      "--json",
    ]);
    const selfPayload = parseFailure(self);
    expect(selfPayload.error.code).toBe("saved_flow_cycle");
    expect(selfPayload.error.details).toMatchObject({ cycle: ["self", "self"] });
    await expect(statMountainFlows(cwd)).resolves.toEqual([]);
    expect(await runNames(cwd)).toEqual(before);

    await writeSavedFlowFile(cwd, "outer", {
      schemaVersion: 1,
      steps: [{ id: "loop", use: "flow://nested-cycle" }],
    });
    const nested = await runCli(cwd, [
      "pipe",
      `${first} | flow://outer`,
      "--save",
      "nested-cycle",
      "--input",
      '{"value":1}',
      "--json",
    ]);
    const nestedPayload = parseFailure(nested);
    expect(nestedPayload.error.code).toBe("saved_flow_cycle");
    await expect(
      readFile(join(cwd, ".mountain", "flows", "nested-cycle.json"), "utf8"),
    ).rejects.toThrow();
    expect(await runNames(cwd)).toEqual(before);
  });

  it("leaves no file or run for invalid save name, unresolved refs and invalid stage input", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);
    const before = await runNames(cwd);

    const badName = parseFailure(
      await runCli(cwd, ["pipe", first, "--save", "Bad Name", "--input", '{"value":1}', "--json"]),
    );
    expect(badName.error.code).toBe("saved_flow_invalid");
    expect(badName.error.details).toMatchObject({ reason: "invalid_saved_flow_name" });

    const unresolved = parseFailure(
      await runCli(cwd, [
        "pipe",
        `${first} | ./workflows/missing.mjs`,
        "--save",
        "badref",
        "--input",
        '{"value":1}',
        "--json",
      ]),
    );
    expect(unresolved.error.code).toBe("composition_ref_unresolved");

    const invalidInput = parseFailure(
      await runCli(cwd, [
        "pipe",
        first,
        "--save",
        "badinput",
        "--input",
        '{"value":"not-a-number"}',
        "--json",
      ]),
    );
    expect(invalidInput.error.code).toBe("composition_boundary_invalid");
    expect(invalidInput.error.details).toMatchObject({
      stepId: "step-1",
      ref: first,
    });

    await expect(statMountainFlows(cwd)).resolves.toEqual([]);
    expect(await runNames(cwd)).toEqual(before);
  });

  it("wraps stage runtime failures and blocked stage outputs as composition_stage_failed", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);
    const failing = await writeFailingStage(cwd);
    const blocked = await writeBlockedStage(cwd);

    const runtime = parseFailure(
      await runCli(cwd, ["pipe", `${first} | ${failing}`, "--input", '{"value":1}', "--json"]),
    );
    expect(runtime.error.code).toBe("composition_stage_failed");
    expect(runtime.error.message).toContain("step-2");
    expect(runtime.error.details).toMatchObject({
      composition: expect.stringMatching(/^pipe:\/\//u),
      stepId: "step-2",
      ref: failing,
      failure: { code: expect.any(String), message: expect.stringContaining("stage boom") },
    });

    const blockedResult = parseFailure(
      await runCli(cwd, ["pipe", `${blocked} | ${first}`, "--input", '{"value":1}', "--json"]),
    );
    expect(blockedResult.error.code).toBe("composition_stage_failed");
    expect(blockedResult.error.details).toMatchObject({
      composition: expect.stringMatching(/^pipe:\/\//u),
      stepId: "step-1",
      ref: blocked,
      stageStatus: "blocked",
      failure: { code: "blocked", message: expect.stringContaining("blocked by stage") },
    });
  });

  it("resumes an unsaved pipe composition wait through answer and continue --machine-json", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const first = await writeNumberStage(cwd, "first.mjs", "first-stage", 1);
    const waiting = await writeWaitingStage(cwd);

    const started = parseSuccess(
      await runCli(cwd, ["pipe", `${first} | ${waiting}`, "--input", '{"value":2}', "--json"]),
    );
    const runId = started.runId as string;

    const answered = await runCli(cwd, [
      "answer",
      runId,
      "approval",
      "--json",
      '{"approved":true}',
    ]);
    expect(answered.code).toBe(0);
    expect(answered.errors).toEqual([]);

    const continued = parseSuccess(await runCli(cwd, ["continue", runId, "--machine-json"]));
    expect(continued).toMatchObject({ resumed: true, status: "completed" });
    expect(await readCompletedOutput(cwd, runId)).toEqual({ value: 10 });
  });
});

async function statMountainFlows(cwd: string): Promise<readonly string[]> {
  try {
    return (await readdir(join(cwd, ".mountain", "flows"))).sort();
  } catch {
    return [];
  }
}
