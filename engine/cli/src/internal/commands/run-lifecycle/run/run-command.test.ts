import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { WorkingAgentProcessRunner } from "@trailstep/core";
import { describe, expect, it, vi } from "vitest";
import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeDirectWorkflowFile(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "review.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'review',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'prepare' })
        .do((stepInput) => done({ ...stepInput, prepared: true }))(input),
    };`,
    "utf8",
  );
}

async function writeInputEchoWorkflowFile(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "input-echo.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, jsonSchema, step } = authoring;
    export default {
      id: 'input-echo',
      input: jsonSchema({
        type: 'object',
        properties: {
          task: { type: 'string' },
          mode: { type: 'string', default: 'general' },
          summarize: { type: 'boolean', default: true },
          worktree: {
            type: 'object',
            properties: { cleanup: { type: 'string' } },
            additionalProperties: false,
          },
          nested: {
            type: 'object',
            properties: { value: { type: 'boolean' } },
            additionalProperties: false,
          },
        },
        required: ['task', 'mode', 'summarize'],
        additionalProperties: false,
      }),
      output: jsonSchema({
        type: 'object',
        properties: {
          task: { type: 'string' },
          mode: { type: 'string' },
          summarize: { type: 'boolean' },
          worktree: {
            type: 'object',
            properties: { cleanup: { type: 'string' } },
            additionalProperties: false,
          },
          nested: {
            type: 'object',
            properties: { value: { type: 'boolean' } },
            additionalProperties: false,
          },
        },
        required: ['task', 'mode', 'summarize'],
        additionalProperties: false,
      }),
      start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
    };`,
    "utf8",
  );
}

async function writeWaitingWorkflowFile(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "waiting.mjs"),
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
        .do(() => done({ ok: true }))(input),
    };`,
    "utf8",
  );
}

async function writeBlockedWorkflowFile(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "blocked.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'blocked',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'work' })
        .do(() => done({ status: 'blocked', summary: 'Agent cell exceeded maxTurns.' }))(input),
    };`,
    "utf8",
  );
}

async function writeWaitSchemaWorkflowFile(
  cwd: string,
  outputSchema: Record<string, unknown>,
): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "schema-wait.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, jsonSchema, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'schema-wait',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'publish' })
        .wait({
          id: 'approval',
          kind: 'input',
          message: 'Provide answer',
          output: jsonSchema(${JSON.stringify(outputSchema)}),
        })
        .do(({ waits }) => done({ ok: true, answer: waits.approval }))(input),
    };`,
    "utf8",
  );
}

function extractAnswerHint(lines: readonly string[]): {
  payloadLiteral: string;
  payload: string;
} {
  const line = lines.find((candidate) => candidate.trimStart().startsWith("trailstep answer "));
  expect(line).toBeDefined();
  const marker = " --json ";
  const markerIndex = (line as string).lastIndexOf(marker);
  expect(markerIndex).toBeGreaterThan(-1);
  const payloadLiteral = (line as string).slice(markerIndex + marker.length);
  expect(payloadLiteral.startsWith("'")).toBe(true);
  expect(payloadLiteral.endsWith("'")).toBe(true);
  const payload = payloadLiteral.slice(1, -1).replaceAll("'\\''", "'");
  return { payloadLiteral, payload };
}

async function writeAmbiguousDirectWorkflowFile(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "ambiguous.mjs"),
    `const schema = {
      validate: () => true,
      diagnostics: () => [],
      assert: (value) => value,
      jsonSchema: { type: 'object' },
    };
    export const review = {
      id: 'review',
      inputShape: schema,
      start: (input) => ({ kind: 'done', output: input }),
    };
    export const cleanup = {
      id: 'cleanup',
      inputShape: schema,
      start: (input) => ({ kind: 'done', output: input }),
    };`,
    "utf8",
  );
}

async function writeRegisteredProjectWorkflow(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const workflowDir = join(cwd, ".trailstep", "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    version: 1,
    customProviders: {
      local: { binary: "pi" },
    },
    agents: {},
    workflows: {
      project: {
        release: "./.trailstep/workflows/release.mjs",
      },
      review: {
        agents: {
          reviewer: [{ provider: "local" }],
        },
      },
    },
  });
  await writeRegisteredWorkflowFile(workflowDir, "release", { released: true });
}

async function writeRegisteredWorkflowFile(
  workflowDir: string,
  workflowName: string,
  output: Record<string, boolean>,
): Promise<void> {
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, `${workflowName}.mjs`),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export const ${workflowName} = {
      id: '${workflowName}',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'prepare' })
        .do((stepInput) => done({ ...stepInput, ...${JSON.stringify(output)} }))(input),
    };`,
    "utf8",
  );
}

async function writeConflictingRegisteredWorkflows(cwd: string, homeDir: string): Promise<void> {
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    workflows: {
      project: {
        review: "./.trailstep/workflows/review.mjs",
      },
    },
  });
  await writeJson(join(homeDir, ".trailstep", "config.json"), {
    workflows: {
      global: {
        review: "~/.trailstep/workflows/review.mjs",
      },
    },
  });
  await writeRegisteredWorkflowFile(join(cwd, ".trailstep", "workflows"), "review", {
    projectSelected: true,
  });
  await writeRegisteredWorkflowFile(join(homeDir, ".trailstep", "workflows"), "review", {
    userSelected: true,
  });
}

async function writeBundleWorkflowPackage(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const packageDir = join(cwd, "node_modules", "@acme", "workflows");
  await mkdir(packageDir, { recursive: true });
  await writeJson(join(cwd, "package.json"), {
    name: "consumer",
    dependencies: { "@acme/workflows": "1.0.0" },
  });
  await writeJson(join(packageDir, "package.json"), {
    name: "@acme/workflows",
    version: "1.0.0",
    type: "module",
    trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export const reviewWorkflow = {
      id: 'reviewWorkflow',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'prepare' })
        .do((stepInput) => done({ ...stepInput, prepared: true }))(input),
    };`,
    "utf8",
  );
}

async function writeGlobalBundleWorkflowPackage(homeDir: string): Promise<void> {
  const packageStore = join(homeDir, ".trailstep", "packages");
  const packageDir = join(packageStore, "node_modules", "@acme", "workflows");
  await mkdir(packageDir, { recursive: true });
  await writeJson(join(packageStore, "package.json"), {
    dependencies: { "@acme/workflows": "1.2.3" },
  });
  await writeJson(join(homeDir, ".trailstep", "config.json"), {
    workflows: {
      global: {
        review: "@acme/workflows#review",
      },
    },
    workflowMetadata: {
      global: {
        review: {
          kind: "package",
          sourceType: "npm",
          packageName: "@acme/workflows",
          requestedSpec: "@acme/workflows@latest",
          requestedRange: "latest",
          installScope: "global",
          targetRef: "@acme/workflows#review",
          workflowName: "review",
          exportName: "reviewWorkflow",
          resolvedVersion: "1.2.3",
        },
      },
    },
  });
  await writeJson(join(packageDir, "package.json"), {
    name: "@acme/workflows",
    version: "1.2.3",
    type: "module",
    trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export const reviewWorkflow = {
      id: 'reviewWorkflow',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'prepare' })
        .do((stepInput) => done({ ...stepInput, globalPackageSelected: true }))(input),
    };`,
    "utf8",
  );
}

async function writeWorkflowPackage(cwd: string): Promise<void> {
  await markProjectRoot(cwd);
  const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
  await mkdir(packageDir, { recursive: true });
  await writeJson(join(cwd, "package.json"), {
    name: "consumer",
    dependencies: { "@acme/trailstep-workflows": "1.0.0" },
  });
  await writeJson(join(packageDir, "package.json"), {
    name: "@acme/trailstep-workflows",
    version: "1.0.0",
    type: "module",
    main: "./index.mjs",
    keywords: ["trailstep-workflow"],
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export const reviewFeature = {
      id: 'reviewFeature',
      input: schema,
      output: schema,
      start: (input) => step({
        id: 'prepare',
      }).do((stepInput) => done({ ...stepInput, prepared: true }))(input),
    };`,
    "utf8",
  );
}

async function writeAgentProviderSandbox(
  cwd: string,
  options: { readonly fail?: boolean; readonly marker?: string } = {},
): Promise<{ readonly marker: string; readonly scriptPath: string }> {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await markProjectRoot(cwd);
  const marker = options.marker ?? "provider-warning-marker";
  const scriptPath = resolve(cwd, "provider-script.mjs");
  const scriptLines = [
    'import { writeFileSync } from "node:fs";',
    `process.stderr.write(${JSON.stringify(`${marker}\n`)});`,
    options.fail === true
      ? "process.exit(7);"
      : 'writeFileSync(process.argv[3], JSON.stringify({ answer: "from-provider" }));',
  ];
  await writeFile(scriptPath, `${scriptLines.join("\n")}\n`, "utf8");
  const manifest = {
    schemaVersion: 1,
    id: "local",
    displayName: "Local",
    working: {
      supported: true,
      command: process.execPath,
      args: [scriptPath, "{{promptFile}}", "{{outputFile}}"],
      prompt: { kind: "prompt-file" },
      output: { style: "provider-output-file" },
    },
    interactive: { supported: false, reason: "Working-agent only." },
    model: { supported: false },
    thinking: { supported: false },
  };
  await writeJson(join(cwd, "provider.json"), manifest);
  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    version: 1,
    providers: {
      local: {
        source: { type: "local-manifest", path: "./provider.json" },
        manifest,
      },
    },
    agents: { small: [{ provider: "local" }] },
  });
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "agent-run.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    export default {
      id: 'agent-run',
      inputShape: { ok: 'boolean' },
      outputShape: { answer: 'string' },
      agents: { builder: { size: 'small' } },
      start: () => step({ id: 'delegate' })
        .prompt('answer from configured agent', { output: { answer: 'string' }, agent: 'builder' })
        .do(done)({}),
    };`,
    "utf8",
  );
  return { marker, scriptPath };
}

function mirroredStderr(spy: {
  readonly mock: { readonly calls: readonly (readonly unknown[])[] };
}): string {
  return spy.mock.calls.map((call) => String(call[0])).join("");
}

describe("run command", () => {
  it("runs a directly referenced workflow file without a run name and writes events", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeDirectWorkflowFile(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["./workflows/review.mjs", "--input", '{"ok":true}'],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        runNameClock: () => new Date("2026-07-17T15:30:45.000Z"),
        runNameRandomSuffix: () => "abc123",
      }),
    ).resolves.toBe(0);

    const runDir = join(cwd, ".trailstep", "runs", "review-20260717-153045-abc123");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      '"prepared":true',
    );
    expect(lines.join("\n")).toContain(resolve(cwd, "workflows", "review.mjs"));
    expect(lines.join("\n")).toContain(runDir);
  });

  it("builds workflow input from generated input flags like input-file JSON", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeInputEchoWorkflowFile(cwd);
    await writeJson(join(cwd, "input.json"), {
      task: "Investigate failing tests",
      mode: "explore",
      summarize: true,
    });

    await expect(
      main({
        argv: [
          "./workflows/input-echo.mjs",
          "flags-run",
          "--task",
          "Investigate failing tests",
          "--mode",
          "explore",
          "--summarize",
          "true",
        ],
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    await expect(
      main({
        argv: ["./workflows/input-echo.mjs", "file-run", "--input-file", "input.json"],
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const flagEvents = await readFile(
      join(cwd, ".trailstep", "runs", "flags-run", "events.jsonl"),
      "utf8",
    );
    const fileEvents = await readFile(
      join(cwd, ".trailstep", "runs", "file-run", "events.jsonl"),
      "utf8",
    );
    expect(flagEvents).toContain('"task":"Investigate failing tests"');
    expect(flagEvents).toContain('"mode":"explore"');
    expect(flagEvents).toContain('"summarize":true');
    expect(fileEvents).toContain('"task":"Investigate failing tests"');
    expect(fileEvents).toContain('"mode":"explore"');
    expect(fileEvents).toContain('"summarize":true');
  });

  it("applies --set nested paths with JSON-like scalar values", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeInputEchoWorkflowFile(cwd);

    await expect(
      main({
        argv: [
          "./workflows/input-echo.mjs",
          "set-run",
          "--input",
          '{"task":"Investigate","mode":"general","summarize":true}',
          "--set",
          "nested.value=true",
          "--set",
          "worktree.cleanup=on-success",
        ],
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const events = await readFile(
      join(cwd, ".trailstep", "runs", "set-run", "events.jsonl"),
      "utf8",
    );
    expect(events).toContain('"nested":{"value":true}');
    expect(events).toContain('"worktree":{"cleanup":"on-success"}');
  });

  it("prints a clear waiting message and exits successfully when a workflow waits", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeWaitingWorkflowFile(cwd);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflows/waiting.mjs", "delegate-run", "--input", "{}"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(errors).toEqual([]);
    expect(lines.join("\n")).toContain("Workflow waiting: delegate-run");
    expect(lines.join("\n")).toContain("Waiting for approval:");
    expect(lines.join("\n")).toContain("Approve this change?");
    expect(lines.join("\n")).toContain(
      "trailstep answer delegate-run approval --json '{\"approved\":false}'",
    );
  });

  it("reports blocked workflow output without claiming completion", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", `${task.id}-blocked`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeBlockedWorkflowFile(cwd);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflows/blocked.mjs", "blocked-run", "--input", "{}"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    expect(errors).toEqual([]);
    expect(output).toContain("! Workflow blocked: Agent cell exceeded maxTurns.");
    expect(output).toContain(
      `Workflow blocked: ${resolve(cwd, "workflows", "blocked.mjs")} at ${resolve(cwd, ".trailstep", "runs", "blocked-run")}`,
    );
    expect(output).not.toContain("Workflow completed");
    expect(output).not.toContain("✓ Workflow completed");
  });

  it.each([
    {
      name: "agentCell-style string answer",
      outputSchema: {
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
        additionalProperties: false,
      },
      expectedJson: '{"answer":""}',
    },
    {
      name: "boolean answer",
      outputSchema: {
        type: "object",
        properties: { approved: { type: "boolean" } },
        required: ["approved"],
        additionalProperties: false,
      },
      expectedJson: '{"approved":false}',
    },
    {
      name: "enum answer",
      outputSchema: {
        type: "object",
        properties: { choice: { type: "string", enum: ["red", "green"] } },
        required: ["choice"],
        additionalProperties: false,
      },
      expectedJson: '{"choice":"red"}',
    },
    {
      name: "nested answer",
      outputSchema: {
        type: "object",
        properties: {
          nested: {
            type: "object",
            properties: {
              flag: { type: "boolean" },
              note: { type: "string" },
            },
            required: ["flag"],
            additionalProperties: false,
          },
          optional: { type: "string" },
        },
        required: ["nested"],
        additionalProperties: false,
      },
      expectedJson: '{"nested":{"flag":false}}',
    },
  ])(
    "derives a schema-valid wait answer hint for $name",
    async ({ name, outputSchema, expectedJson }) => {
      const cwd = join(
        "node_modules",
        ".tmp-trailstep-run-command-tests",
        `wait-hint-${name.replaceAll(/[^a-z0-9]+/gi, "-")}`,
      );
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await writeWaitSchemaWorkflowFile(cwd, outputSchema);
      const lines: string[] = [];
      const errors: string[] = [];
      const runName = "schema-wait-run";

      await expect(
        main({
          argv: ["./workflows/schema-wait.mjs", runName, "--input", "{}"],
          cwd,
          io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
        }),
      ).resolves.toBe(0);

      expect(errors).toEqual([]);
      const { payloadLiteral, payload } = extractAnswerHint(lines);
      expect(payloadLiteral).toBe(`'${expectedJson}'`);
      expect(JSON.parse(payload)).toEqual(JSON.parse(expectedJson));

      const answerLines: string[] = [];
      const answerErrors: string[] = [];
      await expect(
        main({
          argv: ["answer", runName, "approval", "--json", payload],
          cwd,
          io: {
            writeLine: (line) => answerLines.push(line),
            writeError: (line) => answerErrors.push(line),
          },
        }),
      ).resolves.toBe(0);
      expect(answerErrors).toEqual([]);
      expect(answerLines.join("\n")).toContain("Wrote wait answer:");
      await expect(
        readFile(
          join(
            cwd,
            ".trailstep",
            "runs",
            runName,
            "steps",
            "0001-publish",
            "waits",
            "approval",
            "answer.json",
          ),
          "utf8",
        ),
      ).resolves.toBe(`${JSON.stringify(JSON.parse(expectedJson), null, 2)}\n`);
    },
  );

  it.each([
    { name: "missing", corrupt: "missing" as const },
    { name: "invalid", corrupt: "invalid" as const },
    { name: "no-example", corrupt: "no-example" as const },
  ])("prints a safe placeholder when the wait request is $name", async ({ corrupt }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-run-command-tests",
      `wait-placeholder-${corrupt}`,
    );
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeWaitingWorkflowFile(cwd);
    const lines: string[] = [];
    const errors: string[] = [];
    const runName = "placeholder-run";

    await expect(
      main({
        argv: ["./workflows/waiting.mjs", runName, "--input", "{}"],
        cwd,
        eventSink: async (event) => {
          if (event.type !== "wait.started") return;
          const artifactPaths = event.payload.artifactPaths as
            | { readonly requestFile?: string }
            | undefined;
          const requestFile = artifactPaths?.requestFile;
          if (typeof requestFile !== "string") return;
          const requestPath = join(cwd, ".trailstep", "runs", runName, ...requestFile.split("/"));
          if (corrupt === "missing") {
            await rm(requestPath);
          } else if (corrupt === "invalid") {
            await writeFile(requestPath, "{not-json", "utf8");
          } else {
            await writeJson(requestPath, {
              outputSchema: {
                type: "object",
                properties: { impossible: { type: "string", const: 1 } },
                required: ["impossible"],
                additionalProperties: false,
              },
            });
          }
        },
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(errors).toEqual([]);
    expect(lines.join("\n")).toContain(
      `trailstep answer ${runName} approval --json '<schema-valid JSON object>'`,
    );
    expect(lines.join("\n")).not.toContain('{"approved"');
    expect(lines.join("\n")).not.toContain("{not-json");
  });

  it("runs a directly referenced workflow file into TRAILSTEP_RUNS_ROOT", async ({ task }) => {
    const root = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    const cwd = join(root, "worktree");
    const runsRoot = resolve(root, "source", ".trailstep", "runs");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeDirectWorkflowFile(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["./workflows/review.mjs", "central-run", "--input", '{"ok":true}'],
        cwd,
        env: { TRAILSTEP_RUNS_ROOT: runsRoot },
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const runDir = join(runsRoot, "central-run");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    await expect(stat(join(cwd, ".trailstep", "runs"))).rejects.toThrow();
    expect(lines.join("\n")).toContain(runDir);
  });

  it("runs a directly referenced workflow file with an explicit run name", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeDirectWorkflowFile(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["./workflows/review.mjs", "run-one", "--input", '{"ok":true}'],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const runDir = join(cwd, ".trailstep", "runs", "run-one");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    expect(lines.join("\n")).toContain(runDir);
  });

  it("resolves config, the registry and run artifacts at the project root from a subdirectory", async ({
    task,
  }) => {
    const root = join(
      "node_modules",
      ".tmp-trailstep-run-command-tests",
      `${task.id}-project-root`,
    );
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(join(root, ".trailstep"), { recursive: true });
    await mkdir(join(root, ".git"), { recursive: true });
    await mkdir(join(root, "workflows"), { recursive: true });
    await writeJson(join(root, "package.json"), { name: "consumer" });
    await writeFile(
      join(root, "workflows", "review.mjs"),
      [
        "import { authoring } from '@trailstep/core';",
        "const { done, state, step } = authoring;",
        "export const review = {",
        "  id: 'review',",
        "  inputShape: {},",
        "  start: () => step({ id: 'record' })",
        "    .do(() => done({ cwd: state.cwd, projectCwd: state.projectCwd }))({}),",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );
    await writeJson(join(root, ".trailstep", "config.json"), {
      version: 1,
      customProviders: {},
      agents: {},
      workflows: { project: { review: "./workflows/review.mjs" } },
    });

    const lines: string[] = [];
    const exitCode = await main({
      argv: ["project/review", "subdir-run", "--input", "{}"],
      cwd,
      homeDir: join(root, "home"),
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    const runDir = join(root, ".trailstep", "runs", "subdir-run");
    await expect(stat(runDir)).resolves.toBeDefined();
    expect(lines.join("\n")).toContain(runDir);
    // No second `.trailstep` tree in the invocation directory.
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });

    // Only config/run resolution moved: agents still run in the invocation directory.
    const events = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(events).toContain(JSON.stringify(cwd));
    expect(events).toContain(JSON.stringify(resolve(root)).slice(1, -1));
  });

  it("fails clearly for a missing directly referenced workflow file", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflows/missing.mjs", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/Direct workflow file not found:/);
  });

  it("fails direct workflow files with multiple valid exports before creating a run directory", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeAmbiguousDirectWorkflowFile(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["./workflows/ambiguous.mjs", "ambiguous-run", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/path#exportName.*bulk add/i);
    expect(errors.join("\n")).toMatch(/Available workflow exports: cleanup, review/i);
    await expect(stat(join(cwd, ".trailstep", "runs", "ambiguous-run"))).rejects.toThrow();
  });

  it("runs a project-registered workflow from .trailstep/config.json", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRegisteredProjectWorkflow(cwd);
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["project/release", "--input", '{"ok":true}'],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      runNameClock: () => new Date("2026-07-17T15:30:45.000Z"),
      runNameRandomSuffix: () => "abc123",
    });
    expect({ errors, exitCode }).toEqual({ errors: [], exitCode: 0 });

    const runDir = join(cwd, ".trailstep", "runs", "release-20260717-153045-abc123");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      '"released":true',
    );
    expect(lines.join("\n")).toContain("project/release");
    expect(lines.join("\n")).toContain(runDir);
  });

  it("runs an unqualified project-registered workflow from .trailstep/config.json", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRegisteredProjectWorkflow(cwd);
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["release", "--input", "{}"],
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });
    expect({ errors, exitCode }).toEqual({ errors: [], exitCode: 0 });
  });

  it("prefers project registrations for unqualified conflicts while explicit global refs remain available", async ({
    task,
  }) => {
    const root = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    const cwd = join(root, "project");
    const homeDir = join(root, "home");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeConflictingRegisteredWorkflows(cwd, homeDir);
    const projectLines: string[] = [];
    const userLines: string[] = [];

    await expect(
      main({
        argv: ["review", "project-run", "--input", "{}"],
        cwd,
        homeDir,
        io: { writeLine: (line) => projectLines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    await expect(
      main({
        argv: ["global/review", "user-run", "--input", "{}"],
        cwd,
        homeDir,
        io: { writeLine: (line) => userLines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    await expect(
      readFile(join(cwd, ".trailstep", "runs", "project-run", "events.jsonl"), "utf8"),
    ).resolves.toContain('"projectSelected":true');
    await expect(
      readFile(join(cwd, ".trailstep", "runs", "user-run", "events.jsonl"), "utf8"),
    ).resolves.toContain('"userSelected":true');
    expect(projectLines.join("\n")).toContain("project/review");
    expect(userLines.join("\n")).toContain("global/review");
  });

  it("prints a non-blocking update notice when starting a workflow run", async ({ task }) => {
    const root = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    const cwd = join(root, "project");
    const homeDir = join(root, "home");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await writeDirectWorkflowFile(cwd);
    const lines: string[] = [];
    const packageRequests: unknown[] = [];

    const exitCode = await main({
      argv: ["./workflows/review.mjs", "notice-run", "--input", "{}"],
      cwd,
      homeDir,
      env: { NODE_ENV: "development" },
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageRequests.push(request);
        return { exitCode: 0, stdout: JSON.stringify([{ version: "99.0.0" }]) };
      },
    });

    expect(exitCode).toBe(0);
    expect(packageRequests).toHaveLength(1);
    expect(lines.join("\n")).toContain("TrailStep update available:");
    expect(lines.join("\n")).toContain(
      "Run `trailstep update` to update the CLI and refresh tracked skills.",
    );
    expect(lines.join("\n")).toContain("Workflow completed");
  });

  it("runs a global package-backed workflow from the managed global package store", async ({
    task,
  }) => {
    const root = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    const cwd = join(root, "outside-node-project");
    const homeDir = join(root, "home");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    await writeGlobalBundleWorkflowPackage(homeDir);
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["global/review", "global-run", "--input", "{}"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Workflow completed");
    await expect(
      readFile(join(cwd, ".trailstep", "runs", "global-run", "events.jsonl"), "utf8"),
    ).resolves.toContain('"globalPackageSelected":true');
  });

  it("runs a workflow from scoped package bundle manifest metadata", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeBundleWorkflowPackage(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["@acme/workflows#review", "--input", '{"ok":true}'],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        runNameClock: () => new Date("2026-07-17T15:30:45.000Z"),
        runNameRandomSuffix: () => "abc123",
      }),
    ).resolves.toBe(0);

    const runDir = join(cwd, ".trailstep", "runs", "review-workflow-20260717-153045-abc123");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      '"prepared":true',
    );
    expect(lines.join("\n")).toContain("@acme/workflows#review");
    expect(lines.join("\n")).toContain(runDir);
  });

  it("resolves a package bundle from projectRoot when run from a nested cwd", async ({ task }) => {
    const base = join("node_modules", ".tmp-trailstep-run-command-tests", `${task.id}-nested`);
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeBundleWorkflowPackage(projectRoot);
    await writeJson(join(projectRoot, "node_modules", "@acme", "workflows", "package.json"), {
      name: "@acme/workflows",
      version: "1.0.0",
      type: "module",
      exports: { ".": { import: "./index.mjs" } },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await mkdir(cwd, { recursive: true });
    const lines: string[] = [];

    await expect(
      main({
        argv: ["@acme/workflows#review", "--input", '{"ok":true}'],
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        runNameClock: () => new Date("2026-07-17T15:30:45.000Z"),
        runNameRandomSuffix: () => "abc123",
      }),
    ).resolves.toBe(0);

    const runDir = join(
      projectRoot,
      ".trailstep",
      "runs",
      "review-workflow-20260717-153045-abc123",
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    expect(lines.join("\n")).toContain("@acme/workflows#review");
  });

  it("runs a discovered workflow without a run name and creates a generated run directory", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeWorkflowPackage(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["@acme/trailstep-workflows:reviewFeature", "--input", '{"ok":true}'],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        runNameClock: () => new Date("2026-07-17T15:30:45.000Z"),
        runNameRandomSuffix: () => "abc123",
      }),
    ).resolves.toBe(0);

    const runDir = join(cwd, ".trailstep", "runs", "review-feature-20260717-153045-abc123");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      '"prepared":true',
    );
    expect(lines.join("\n")).toContain(runDir);
  });

  it("runs a discovered workflow and creates a numbered run directory when the requested name already exists", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeWorkflowPackage(cwd);
    await mkdir(join(cwd, ".trailstep", "runs", "my-run"), { recursive: true });
    await writeJson(join(cwd, "input.json"), { ok: true });
    const lines: string[] = [];

    await expect(
      main({
        argv: ["@acme/trailstep-workflows:reviewFeature", "my-run", "--input-file", "input.json"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    const runDir = join(cwd, ".trailstep", "runs", "my-run-2");
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      "workflow.completed",
    );
    await expect(readFile(join(runDir, "events.jsonl"), "utf8")).resolves.toContain(
      '"prepared":true',
    );
    expect(lines.join("\n")).toContain("@acme/trailstep-workflows:reviewFeature");
    expect(lines.join("\n")).toContain(runDir);
  });

  it("rejects legacy resume syntax and points users to retry", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const errors: string[] = [];

    await expect(
      main({
        argv: ["@acme/trailstep-workflows:reviewFeature", "resume-run", "--resume"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/trailstep retry <workflow-ref> <runName>/i);
  });

  it("fails with a list suggestion when the package-qualified workflow id is unknown", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeWorkflowPackage(cwd);
    const errors: string[] = [];

    await expect(
      main({
        argv: ["@acme/trailstep-workflows:missing", "my-run", "--input", "{}"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toMatch(/workflow.*not found/i);
    expect(errors.join("\n")).toContain("trailstep workflows");
  });
});

describe("run command provider stderr mode", () => {
  it("forwards providerStderrMode capture for --json and mirror for human runs", async () => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", "provider-stderr-mode");
    await writeAgentProviderSandbox(cwd);
    const modes: (string | undefined)[] = [];
    const runner: WorkingAgentProcessRunner = async (request) => {
      modes.push(request.stderrMode);
      await writeFile(request.outputFile, JSON.stringify({ answer: "from-runner" }), "utf8");
      return { exitCode: 0 };
    };

    const machineLines: string[] = [];
    const machineErrors: string[] = [];
    await expect(
      main({
        argv: ["./workflows/agent-run.mjs", "machine-run", "--input", '{"ok":true}', "--json"],
        cwd,
        io: {
          writeLine: (line) => machineLines.push(line),
          writeError: (line) => machineErrors.push(line),
        },
        workingAgentProcessRunner: runner,
      }),
    ).resolves.toBe(0);
    expect(machineErrors).toEqual([]);
    expect(JSON.parse(machineLines[0] as string)).toMatchObject({ status: "started" });

    const humanLines: string[] = [];
    await expect(
      main({
        argv: ["./workflows/agent-run.mjs", "human-run", "--input", '{"ok":true}'],
        cwd,
        io: { writeLine: (line) => humanLines.push(line), writeError: () => undefined },
        workingAgentProcessRunner: runner,
      }),
    ).resolves.toBe(0);

    expect(modes).toEqual(["capture", "mirror"]);
    expect(humanLines.join("\n")).toContain("Workflow completed");
  });

  it("does not leak a real spawned provider stderr warning in --json and mirrors it in human mode", async () => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", "provider-stderr-real");
    const { marker } = await writeAgentProviderSandbox(cwd, {
      marker: "real-provider-warning",
    });
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const machineLines: string[] = [];
      const machineErrors: string[] = [];
      await expect(
        main({
          argv: ["./workflows/agent-run.mjs", "machine-real", "--input", '{"ok":true}', "--json"],
          cwd,
          io: {
            writeLine: (line) => machineLines.push(line),
            writeError: (line) => machineErrors.push(line),
          },
        }),
      ).resolves.toBe(0);

      expect(machineErrors).toEqual([]);
      expect(JSON.parse(machineLines[0] as string)).toMatchObject({ status: "started" });
      expect(mirroredStderr(writeSpy)).not.toContain(marker);

      const beforeHuman = writeSpy.mock.calls.length;
      const humanLines: string[] = [];
      await expect(
        main({
          argv: ["./workflows/agent-run.mjs", "human-real", "--input", '{"ok":true}'],
          cwd,
          io: { writeLine: (line) => humanLines.push(line), writeError: () => undefined },
        }),
      ).resolves.toBe(0);
      const humanMirrored = writeSpy.mock.calls
        .slice(beforeHuman)
        .map((call) => String(call[0]))
        .join("");
      expect(humanLines.join("\n")).toContain("Workflow completed");
      expect(humanMirrored).toContain(marker);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it("keeps captured stderr artifacts and failure details while suppressing the machine-mode leak", async () => {
    const cwd = join("node_modules", ".tmp-trailstep-run-command-tests", "provider-stderr-fail");
    const { marker } = await writeAgentProviderSandbox(cwd, {
      fail: true,
      marker: "failing-provider-warning",
    });
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const lines: string[] = [];
      const errors: string[] = [];
      const exitCode = await main({
        argv: ["./workflows/agent-run.mjs", "failure-run", "--input", '{"ok":true}', "--json"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      });

      expect(exitCode).toBe(1);
      expect(lines).toEqual([]);
      expect(errors).toHaveLength(1);
      const payload = JSON.parse(errors[0] as string) as {
        readonly error: {
          readonly code: string;
          readonly details?: {
            readonly attempts?: readonly {
              readonly details?: { readonly stderrTail?: string };
            }[];
          };
        };
      };
      expect(payload.error.code).toBe("agent_target_exhausted");
      expect(payload.error.details?.attempts?.[0]?.details?.stderrTail).toContain(marker);
      expect(mirroredStderr(writeSpy)).not.toContain(marker);
      await expect(
        readFile(
          join(cwd, ".trailstep", "runs", "failure-run", "steps", "0001-delegate", "stderr.txt"),
          "utf8",
        ),
      ).resolves.toContain(marker);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it("keeps run --json quiet when the automatic storage lifecycle would warn", async ({ task }) => {
    const machineCwd = join(
      "node_modules",
      ".tmp-trailstep-run-command-tests",
      `${task.id}-machine-lifecycle-warning`,
    );
    const humanCwd = join(
      "node_modules",
      ".tmp-trailstep-run-command-tests",
      `${task.id}-human-lifecycle-warning`,
    );
    for (const cwd of [machineCwd, humanCwd]) {
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await writeDirectWorkflowFile(cwd);
      // A directory at the state-file path makes recording the lifecycle outcome warn.
      await mkdir(join(cwd, ".trailstep", ".storage-lifecycle.json"), { recursive: true });
    }

    const machineLines: string[] = [];
    const machineErrors: string[] = [];
    await expect(
      main({
        argv: ["./workflows/review.mjs", "machine-lifecycle", "--input", '{"ok":true}', "--json"],
        cwd: machineCwd,
        io: {
          writeLine: (line) => machineLines.push(line),
          writeError: (line) => machineErrors.push(line),
        },
      }),
    ).resolves.toBe(0);
    expect(machineErrors).toEqual([]);
    expect(JSON.parse(machineLines[0] as string)).toMatchObject({ status: "started" });

    const humanErrors: string[] = [];
    await expect(
      main({
        argv: ["./workflows/review.mjs", "human-lifecycle", "--input", '{"ok":true}'],
        cwd: humanCwd,
        io: { writeLine: () => undefined, writeError: (line) => humanErrors.push(line) },
      }),
    ).resolves.toBe(0);
    expect(humanErrors.join("\n")).toContain("could not record storage lifecycle state");
  });
});
