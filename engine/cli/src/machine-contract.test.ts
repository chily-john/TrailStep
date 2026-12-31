import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "./index.js";
import { tmpProject } from "./test-support/isolated.js";
import { markProjectRoot } from "./test-support/project-root-fixture.js";

const testRoot = tmpProject("trailstep-machine-contract-tests-");

interface CliResult {
  readonly code: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}

async function createCwd(taskId: string): Promise<string> {
  const cwd = join(testRoot, taskId);
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(cwd, { recursive: true });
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
    io: {
      writeLine: (line) => lines.push(line),
      writeError: (line) => errors.push(line),
    },
  });
  return { code, lines, errors };
}

async function writeEchoWorkflow(cwd: string): Promise<string> {
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  const path = join(workflowDir, "echo.mjs");
  await writeFile(
    path,
    `import { authoring } from '@trailstep/core';
    const { done, jsonSchema, step } = authoring;
    export default {
      id: 'echo',
      input: jsonSchema({
        type: 'object',
        properties: {
          task: { type: 'string' },
          mode: { type: 'string', default: 'general' },
        },
        required: ['task'],
        additionalProperties: false,
      }),
      start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
    };`,
    "utf8",
  );
  return "./workflows/echo.mjs";
}

function eventLine(
  type: string,
  payload: Record<string, unknown> = {},
  runId = "fixture-run",
): string {
  return JSON.stringify({
    id: `${type}-1`,
    runId,
    workflowId: "fixture-workflow",
    type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload,
  });
}

async function writeScalarWorkflow(cwd: string): Promise<string> {
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  const path = join(workflowDir, "scalar.mjs");
  await writeFile(
    path,
    `import { authoring } from '@trailstep/core';
    const { done, jsonSchema, step } = authoring;
    export default {
      id: 'scalar',
      input: jsonSchema({
        type: 'object',
        properties: {
          count: { type: 'number' },
          limit: { type: 'integer' },
          enabled: { type: 'boolean' },
        },
        required: ['count', 'limit', 'enabled'],
        additionalProperties: false,
      }),
      start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
    };`,
    "utf8",
  );
  return "./workflows/scalar.mjs";
}

async function writeCustomSchemaWorkflow(cwd: string): Promise<string> {
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  const path = join(workflowDir, "custom-schema.mjs");
  await writeFile(
    path,
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const isValid = (value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value) &&
      typeof value.token === 'string' &&
      (value.count === undefined || typeof value.count === 'number');
    const schema = {
      validate: isValid,
      diagnostics: (value) =>
        isValid(value) ? [] : [{ path: '/token', message: 'must be a string' }],
      assert: (value, label) => {
        if (isValid(value)) return value;
        throw new Error(label + ' must include a string token');
      },
      jsonSchema: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          count: { type: 'number' },
        },
        required: ['token'],
        additionalProperties: false,
      },
    };
    export default {
      id: 'custom-schema',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
    };`,
    "utf8",
  );
  return "./workflows/custom-schema.mjs";
}

async function writeCompletedRun(cwd: string, runId: string): Promise<void> {
  const runDir = join(cwd, ".trailstep", "runs", runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine("workflow.started", {}, runId)}\n${eventLine(
      "workflow.completed",
      { output: { summary: "ok" }, message: "Finished" },
      runId,
    )}\n`,
    "utf8",
  );
  // Keep fixture runs recent so automatic storage lifecycle cleanup does not
  // archive them before the command under test reads them.
  const recent = new Date(Date.now() - 60_000).toISOString();
  const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
  await writeFile(
    join(runDir, "events.jsonl"),
    contents.replaceAll("2026-01-01T00:00:00.000Z", recent),
    "utf8",
  );
}

/** Mirrors the documented MCP wrapper parsing assumptions without touching MCP. */
function mcpWrapperParse(result: CliResult): {
  readonly structuredContent?: unknown;
  readonly isError: boolean;
} {
  if (result.code === 0) {
    const payload: unknown = JSON.parse(result.lines.join("\n"));
    return { structuredContent: payload, isError: false };
  }
  const payload = JSON.parse(result.errors.join("\n")) as { readonly error?: unknown };
  return { isError: true, structuredContent: payload.error };
}

describe("shared CLI machine --json contract", () => {
  it("run --json emits one bare success ack on stdout with quiet stderr", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeEchoWorkflow(cwd);

    const result = await runCli(cwd, [
      workflow,
      "machine-ack-run",
      "--input",
      '{"task":"validate"}',
      "--json",
    ]);

    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines).toHaveLength(1);
    expect(JSON.parse(result.lines[0] as string)).toEqual({
      runId: "machine-ack-run",
      runDir: expect.stringContaining(join(".trailstep", "runs", "machine-ack-run")),
      status: "started",
      workflow,
    });
    await expect(
      stat(join(cwd, ".trailstep", "runs", "machine-ack-run", "events.jsonl")),
    ).resolves.toBeDefined();
  });

  it("fails with one JSON error object on stderr and empty stdout for usage errors", async () => {
    const cwd = await createCwd("usage-error");

    const result = await runCli(cwd, ["output", "--json"]);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toHaveLength(1);
    const payload = JSON.parse(result.errors[0] as string) as {
      readonly error?: {
        readonly code?: unknown;
        readonly message?: unknown;
        readonly details?: unknown;
      };
    };
    expect(payload.error?.code).toBe("usage_error");
    expect(payload.error?.message).toEqual(expect.any(String));
    expect(payload.error?.message).not.toContain("\n");
    expect(payload.error?.message).not.toContain("Cancellation lifecycle:");
    expect(payload.error?.details).toEqual(expect.any(Object));

    const unknownOption = await runCli(cwd, ["runs", "--json", "--bogus"]);
    expect(unknownOption.code).toBe(1);
    expect(unknownOption.lines).toEqual([]);
    expect(unknownOption.errors).toHaveLength(1);
    expect(
      (JSON.parse(unknownOption.errors[0] as string) as { readonly error?: { code?: string } })
        .error?.code,
    ).toBe("usage_error");
  });

  it("validates workflow input before creating a run and returns fixable details", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeEchoWorkflow(cwd);

    const invalid = await runCli(cwd, [
      workflow,
      "never-created-run",
      "--input",
      '{"mode":"fast"}',
      "--json",
    ]);

    expect(invalid.code).toBe(1);
    expect(invalid.lines).toEqual([]);
    expect(invalid.errors).toHaveLength(1);
    const payload = JSON.parse(invalid.errors[0] as string) as {
      readonly error?: {
        readonly code?: unknown;
        readonly message?: unknown;
        readonly details?: {
          readonly diagnostics?: readonly { readonly path?: unknown; readonly message?: unknown }[];
          readonly inputSchema?: unknown;
          readonly exampleInput?: unknown;
        };
      };
    };
    expect(payload.error?.code).toBe("validation_failed");
    expect(payload.error?.message).toEqual(expect.any(String));
    expect(payload.error?.details?.diagnostics?.length).toBeGreaterThan(0);
    expect(payload.error?.details?.diagnostics?.[0]).toMatchObject({
      path: expect.any(String),
      message: expect.any(String),
    });
    expect(payload.error?.details?.inputSchema).toMatchObject({
      type: "object",
      required: ["task"],
    });
    expect(payload.error?.details?.exampleInput).toEqual({ task: "" });
    await expect(stat(join(cwd, ".trailstep", "runs", "never-created-run"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const valid = await runCli(cwd, [
      workflow,
      "valid-run",
      "--input",
      '{"task":"ship"}',
      "--json",
    ]);
    expect(valid.code).toBe(0);
    expect(valid.errors).toEqual([]);
    await expect(
      stat(join(cwd, ".trailstep", "runs", "valid-run", "events.jsonl")),
    ).resolves.toBeDefined();
  });

  it("accepts stringified scalar input in machine and human modes", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeScalarWorkflow(cwd);

    const machine = await runCli(cwd, [
      workflow,
      "scalar-machine-run",
      "--input",
      '{"count":"3","limit":"7","enabled":"true"}',
      "--json",
    ]);
    expect(machine.code).toBe(0);
    expect(machine.errors).toEqual([]);
    expect(machine.lines).toHaveLength(1);
    expect(JSON.parse(machine.lines[0] as string)).toMatchObject({
      runId: "scalar-machine-run",
      status: "started",
      workflow,
    });
    const machineOutput = await runCli(cwd, [
      "output",
      "scalar-machine-run",
      "--field",
      "count",
      "--json",
    ]);
    expect(machineOutput.code).toBe(0);
    expect(machineOutput.errors).toEqual([]);
    expect(JSON.parse(machineOutput.lines[0] as string)).toBe(3);

    const human = await runCli(cwd, [
      workflow,
      "scalar-human-run",
      "--input",
      '{"count":"4","limit":"9","enabled":"false"}',
    ]);
    expect(human.code).toBe(0);
    expect(human.errors).toEqual([]);
    expect(human.lines.join("\n")).toContain("Workflow completed");
    const humanOutput = await runCli(cwd, ["output", "scalar-human-run", "--field", "count"]);
    expect(humanOutput.code).toBe(0);
    expect(humanOutput.lines).toEqual(["4"]);

    const invalid = await runCli(cwd, [
      workflow,
      "scalar-invalid-run",
      "--input",
      '{"count":"not-a-number","limit":"7","enabled":"true"}',
      "--json",
    ]);
    expect(invalid.code).toBe(1);
    expect(invalid.lines).toEqual([]);
    expect(invalid.errors).toHaveLength(1);
    const failure = JSON.parse(invalid.errors[0] as string) as {
      readonly error?: { readonly code?: unknown };
    };
    expect(failure.error?.code).toBe("validation_failed");
    await expect(stat(join(cwd, ".trailstep", "runs", "scalar-invalid-run"))).rejects.toMatchObject(
      {
        code: "ENOENT",
      },
    );
  });

  it("validates custom input schemas that lack a JSON schema before creating a run", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeCustomSchemaWorkflow(cwd);

    const invalid = await runCli(cwd, [
      workflow,
      "custom-invalid-run",
      "--input",
      '{"other":"missing-token"}',
      "--json",
    ]);

    expect(invalid.code).toBe(1);
    expect(invalid.lines).toEqual([]);
    expect(invalid.errors).toHaveLength(1);
    const payload = JSON.parse(invalid.errors[0] as string) as {
      readonly error?: {
        readonly code?: unknown;
        readonly message?: unknown;
        readonly details?: {
          readonly diagnostics?: readonly { readonly path?: unknown; readonly message?: unknown }[];
          readonly inputSchema?: unknown;
          readonly exampleInput?: unknown;
        };
      };
    };
    expect(payload.error?.code).toBe("validation_failed");
    expect(payload.error?.message).toContain("/token must be a string");
    expect(payload.error?.details?.diagnostics).toEqual([
      { path: "/token", message: "must be a string" },
    ]);
    expect(payload.error?.details?.inputSchema).toEqual({
      type: "object",
      properties: {
        token: { type: "string" },
        count: { type: "number" },
      },
      required: ["token"],
      additionalProperties: false,
    });
    expect(payload.error?.details?.exampleInput).toEqual({ token: "" });
    await expect(stat(join(cwd, ".trailstep", "runs", "custom-invalid-run"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );

    const valid = await runCli(cwd, [
      workflow,
      "custom-valid-run",
      "--input",
      '{"token":"ok"}',
      "--json",
    ]);
    expect(valid.code).toBe(0);
    expect(valid.errors).toEqual([]);
    await expect(
      stat(join(cwd, ".trailstep", "runs", "custom-valid-run", "events.jsonl")),
    ).resolves.toBeDefined();

    // Custom runtime schemas still validate through their own validator and
    // use their declared jsonSchema for scalar coercion before validation.
    const coerced = await runCli(cwd, [
      workflow,
      "custom-coerced-run",
      "--input",
      '{"token":"ok","count":"3"}',
      "--json",
    ]);
    expect(coerced.code).toBe(0);
    expect(coerced.errors).toEqual([]);
    await expect(
      stat(join(cwd, ".trailstep", "runs", "custom-coerced-run", "events.jsonl")),
    ).resolves.toBeDefined();
  });

  it("fails closed with invalid_workflow_schema when a direct workflow schema lacks jsonSchema", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const workflowDir = join(cwd, "workflows");
    await mkdir(workflowDir, { recursive: true });
    const workflow = "./workflows/malformed-schema.mjs";
    await writeFile(
      join(cwd, workflow),
      `const schema = {
        validate: (value) => typeof value === 'object' && value !== null,
        diagnostics: () => [],
        assert: (value) => value,
      };
      export default {
        id: 'malformed-schema',
        input: schema,
        start: (input) => ({ kind: 'done', output: input }),
      };`,
      "utf8",
    );

    const result = await runCli(cwd, [
      workflow,
      "malformed-schema-run",
      "--input",
      '{"ok":true}',
      "--json",
    ]);
    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toHaveLength(1);
    const payload = JSON.parse(result.errors[0] as string) as {
      readonly error?: {
        readonly code?: unknown;
        readonly message?: unknown;
        readonly details?: Record<string, unknown>;
      };
    };
    expect(payload.error?.code).toBe("invalid_workflow_schema");
    expect(payload.error?.message).toContain("jsonSchema");
    expect(payload.error?.details).toEqual({ workflowId: "malformed-schema", field: "input" });
    await expect(
      stat(join(cwd, ".trailstep", "runs", "malformed-schema-run")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("treats legacy --resume and --resume=value as rejected flags with no value in either --json order", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    for (const argv of [
      ["./workflows/simple.mjs", "r1", "--resume", "--json"],
      ["./workflows/simple.mjs", "r1", "--json", "--resume"],
      ["./workflows/simple.mjs", "r1", "--resume=1", "--json"],
      ["./workflows/simple.mjs", "r1", "--json", "--resume=1"],
    ]) {
      const result = await runCli(cwd, argv);
      expect(result.code).toBe(1);
      expect(result.lines).toEqual([]);
      expect(result.errors).toHaveLength(1);
      const payload = JSON.parse(result.errors[0] as string) as {
        readonly error?: { readonly code?: unknown; readonly message?: unknown };
      };
      expect(payload.error?.code).toBe("usage_error");
      expect(payload.error?.message).toContain("trailstep retry");
    }
  });

  it("does not treat a value flag's --json value as machine mode", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCompletedRun(cwd, "field-value-run");

    const result = await runCli(cwd, ["output", "field-value-run", "--field", "--json"]);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("Final workflow output has no field: --json.");
    expect(() => JSON.parse(result.errors[0] as string)).toThrow();
  });

  it("returns suggestions for an unknown workflow ref", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const workflowDir = join(cwd, ".trailstep", "workflows");
    await mkdir(workflowDir, { recursive: true });
    await writeFile(
      join(workflowDir, "release.mjs"),
      `export default { id: 'release', start: () => ({ kind: 'done', output: {} }) };`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      `${JSON.stringify({
        version: 1,
        workflows: { project: { release: "./.trailstep/workflows/release.mjs" } },
      })}\n`,
      "utf8",
    );

    const result = await runCli(cwd, ["project/releas", "--json"]);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toHaveLength(1);
    const payload = JSON.parse(result.errors[0] as string) as {
      readonly error?: {
        readonly code?: unknown;
        readonly message?: unknown;
        readonly details?: { readonly suggestions?: readonly string[] };
      };
    };
    expect(payload.error?.code).toBe("workflow_not_found");
    expect(payload.error?.message).toContain("Workflow not found");
    expect(payload.error?.details?.suggestions).toEqual(
      expect.arrayContaining(["project/release", expect.stringContaining("trailstep workflows")]),
    );
  });

  it("aligns output and runs --json success/error with the shared contract", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCompletedRun(cwd, "completed-run");

    const output = await runCli(cwd, ["output", "completed-run", "--json"]);
    expect(output.code).toBe(0);
    expect(output.errors).toEqual([]);
    expect(output.lines).toHaveLength(1);
    expect(JSON.parse(output.lines[0] as string)).toEqual({ summary: "ok" });

    const runs = await runCli(cwd, ["runs", "--json"]);
    expect(runs.code).toBe(0);
    expect(runs.errors).toEqual([]);
    expect(runs.lines).toHaveLength(1);
    expect(JSON.parse(runs.lines[0] as string)).toEqual(
      expect.arrayContaining([expect.objectContaining({ runId: "completed-run" })]),
    );

    const missing = await runCli(cwd, ["output", "does-not-exist", "--json"]);
    expect(missing.code).toBe(1);
    expect(missing.lines).toEqual([]);
    expect(missing.errors).toHaveLength(1);
    const failure = JSON.parse(missing.errors[0] as string) as {
      readonly error?: { readonly code?: unknown };
    };
    expect(failure.error?.code).toBe("run_not_found");

    const human = await runCli(cwd, ["output", "completed-run", "--field", "summary"]);
    expect(human.code).toBe(0);
    expect(human.lines).toEqual(["ok"]);
    expect(human.errors).toEqual([]);
  });

  it("keeps --jsonl watch output as unwrapped NDJSON", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCompletedRun(cwd, "ndjson-run");

    const result = await runCli(cwd, ["watch", "ndjson-run", "--jsonl", "--no-follow"]);

    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines.length).toBeGreaterThan(0);
    const parsed = result.lines.map((line) => JSON.parse(line) as { readonly type?: unknown });
    expect(parsed.map((entry) => entry.type)).toEqual(["workflow.started", "workflow.completed"]);
    expect(parsed.every((entry) => !("ok" in entry) && !("data" in entry))).toBe(true);
  });

  it("produces single-document payloads that MCP wrapper parsing maps directly", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeEchoWorkflow(cwd);

    const success = await runCli(cwd, [
      workflow,
      "mcp-parse-run",
      "--input",
      '{"task":"parse"}',
      "--json",
    ]);
    const successParsed = mcpWrapperParse(success);
    expect(successParsed.isError).toBe(false);
    expect(successParsed.structuredContent).toMatchObject({
      runId: "mcp-parse-run",
      status: "started",
      workflow,
    });

    const failure = await runCli(cwd, [workflow, "mcp-parse-invalid", "--input", "{}", "--json"]);
    const failureParsed = mcpWrapperParse(failure);
    expect(failureParsed.isError).toBe(true);
    expect(failureParsed.structuredContent).toMatchObject({ code: "validation_failed" });
  });

  it("preserves answer --json as the answer payload and human success text", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const runId = "answered-run";
    const runDir = join(cwd, ".trailstep", "runs", runId);
    await mkdir(join(runDir, "steps", "0001-ask", "waits", "ask"), { recursive: true });
    await writeFile(
      join(runDir, "steps", "0001-ask", "waits", "ask", "request.json"),
      `${JSON.stringify({ outputSchema: { type: "object" } })}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine("workflow.started", {}, runId),
        JSON.stringify({
          id: "wait-started",
          runId,
          workflowId: "fixture-workflow",
          stepId: "ask",
          type: "wait.started",
          timestamp: "2026-01-01T00:00:00.000Z",
          schemaVersion: "v0",
          payload: {
            waitId: "ask",
            branchId: "root",
            artifactPaths: {
              requestFile: "steps/0001-ask/waits/ask/request.json",
              answerFile: "steps/0001-ask/waits/ask/answer.json",
            },
          },
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    const result = await runCli(cwd, ["answer", runId, "ask", "--json", '{"approved":true}']);

    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines.join("\n")).toContain("Wrote wait answer:");
  });
});

describe("pipe --json machine envelopes", () => {
  it("emits one bare success payload for a pipe composition", async ({ task }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeEchoWorkflow(cwd);

    const result = await runCli(cwd, [
      "pipe",
      `${workflow} | ${workflow}`,
      "--input",
      '{"task":"compose"}',
      "--json",
    ]);

    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines).toHaveLength(1);
    const payload = JSON.parse(result.lines[0] as string) as Record<string, unknown>;
    expect(payload).toMatchObject({
      runId: expect.any(String),
      status: "started",
      workflow: expect.stringMatching(/^pipe:\/\//u),
    });
    expect(payload.runDir).toEqual(expect.stringContaining(payload.runId as string));
    expect(payload).not.toHaveProperty("savedFlow");
    const ref = await readFile(
      join(cwd, ".trailstep", "runs", payload.runId as string, "workflow-ref.json"),
      "utf8",
    );
    expect(JSON.parse(ref)).toEqual({ workflowRef: payload.workflow });
  });

  it("emits one usage_error envelope for an empty pipe expression", async ({ task }) => {
    const cwd = await createCwd(task.id);

    const result = await runCli(cwd, ["pipe", "--json"]);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toHaveLength(1);
    const payload = JSON.parse(result.errors[0] as string) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    expect(payload.error.code).toBe("usage_error");
    expect(payload.error.message).toContain("pipe");
  });

  it("emits one composition_ref_unresolved envelope for an unknown pipe stage", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const workflow = await writeEchoWorkflow(cwd);

    const result = await runCli(cwd, ["pipe", `${workflow} | ./workflows/missing.mjs`, "--json"]);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toHaveLength(1);
    const payload = JSON.parse(result.errors[0] as string) as {
      readonly error: { readonly code: string; readonly details: Record<string, unknown> };
    };
    expect(payload.error.code).toBe("composition_ref_unresolved");
    expect(payload.error.details).toMatchObject({
      ref: "./workflows/missing.mjs",
      stepId: "segment 2",
    });
  });

  it("emits pipe_ref_invalid via run and workflows describe for malformed pipe refs", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);

    const runResult = await runCli(cwd, ["pipe://bad!", "bad-pipe-run", "--json"]);
    expect(runResult.code).toBe(1);
    expect(runResult.lines).toEqual([]);
    expect(runResult.errors).toHaveLength(1);
    expect(
      (JSON.parse(runResult.errors[0] as string) as { readonly error: { readonly code: string } })
        .error.code,
    ).toBe("pipe_ref_invalid");

    const describeResult = await runCli(cwd, ["workflows", "describe", "pipe://bad!", "--json"]);
    expect(describeResult.code).toBe(1);
    expect(describeResult.lines).toEqual([]);
    expect(
      (
        JSON.parse(describeResult.errors[0] as string) as {
          readonly error: { readonly code: string };
        }
      ).error.code,
    ).toBe("pipe_ref_invalid");
  });
});
