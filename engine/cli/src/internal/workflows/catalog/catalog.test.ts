import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { main } from "../../../index.js";
import { tmpProject } from "../../../test-support/isolated.js";
import { markProjectRoot } from "../../../test-support/project-root-fixture.js";

const testRoot = tmpProject("trailstep-workflow-catalog-tests-");
const REFERENCE_KEY = "$from";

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

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeWorkflowFile(cwd: string, relativePath: string, source: string): Promise<void> {
  const path = join(cwd, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, source, "utf8");
}

async function writeCatalogProject(cwd: string): Promise<void> {
  await writeWorkflowFile(
    cwd,
    "workflows/new-feature.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done } = authoring;
    export default defineWorkflow({
      id: 'new-feature',
      description: 'Create a new feature',
      tags: [' Implementation ', 'implementation', '', '   ', 'Review', 'review'],
      inputShape: { request: 'string' },
      start: () => done({ ok: true }),
    });`,
  );
  await writeWorkflowFile(
    cwd,
    "workflows/review.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done } = authoring;
    export default defineWorkflow({
      id: 'review',
      description: 'Review changes',
      tags: ['review'],
      start: () => done({ ok: true }),
    });`,
  );
  await writeWorkflowFile(
    cwd,
    "workflows/empty-shape.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done } = authoring;
    export default defineWorkflow({
      id: 'empty-shape',
      description: 'No meaningful inputs',
      inputShape: {},
      start: () => done({ ok: true }),
    });`,
  );
  await writeWorkflowFile(
    cwd,
    "workflows/empty-schema.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done, jsonSchema } = authoring;
    export default defineWorkflow({
      id: 'empty-schema',
      description: 'Empty schema',
      input: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
      start: () => done({ ok: true }),
    });`,
  );
  await writeWorkflowFile(
    cwd,
    "workflows/runtime-input.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done, jsonSchema } = authoring;
    export default defineWorkflow({
      id: 'runtime-input',
      description: 'Needs a task',
      input: jsonSchema({
        type: 'object',
        properties: {
          task: { type: 'string' },
          count: { type: 'number', default: 2 },
        },
        required: ['task'],
        additionalProperties: false,
      }),
      start: () => done({ ok: true }),
    });`,
  );
  await writeWorkflowFile(
    cwd,
    "workflows/custom-schema.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done } = authoring;
    const hasToken = (value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value) &&
      typeof value.token === 'string';
    const schema = {
      validate: hasToken,
      diagnostics: (value) =>
        hasToken(value) ? [] : [{ path: '/token', message: 'must be a string' }],
      assert: (value, label) => {
        if (hasToken(value)) return value;
        throw new Error(label + ' must include a string token');
      },
      jsonSchema: {
        type: 'object',
        properties: { token: { type: 'string' } },
        required: ['token'],
        additionalProperties: false,
      },
    };
    export default defineWorkflow({
      id: 'custom-schema',
      description: 'Custom runtime schema',
      input: schema,
      start: () => done({ ok: true }),
    });`,
  );
  await writeWorkflowFile(
    cwd,
    "workflows/unregistered.mjs",
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done } = authoring;
    export default defineWorkflow({
      id: 'unregistered',
      description: 'Unregistered direct workflow',
      tags: [' Direct '],
      inputShape: { target: 'string' },
      start: () => done({ ok: true }),
    });`,
  );
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    version: 1,
    workflows: {
      project: {
        review: "./workflows/review.mjs",
        "new-feature": "./workflows/new-feature.mjs",
        "runtime-input": "./workflows/runtime-input.mjs",
        "empty-shape": "./workflows/empty-shape.mjs",
        "empty-schema": "./workflows/empty-schema.mjs",
        "custom-schema": "./workflows/custom-schema.mjs",
      },
    },
  });
}

async function writeBundlePackage(cwd: string): Promise<void> {
  const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
  await writeJson(join(packageDir, "package.json"), {
    name: "@acme/trailstep-workflows",
    version: "1.0.0",
    type: "module",
    exports: "./index.mjs",
    trailstep: { workflows: { "bundle-review": "./index.mjs#bundleReview" } },
  });
  await writeFile(
    join(packageDir, "index.mjs"),
    `import { authoring } from '@trailstep/core';
    const { defineWorkflow, done, jsonSchema } = authoring;
    export const bundleReview = defineWorkflow({
      id: 'bundle-review',
      description: 'Review bundle changes',
      tags: [' Bundle '],
      input: jsonSchema({
        type: 'object',
        properties: { target: { type: 'string' } },
        required: ['target'],
        additionalProperties: false,
      }),
      start: () => done({ ok: true }),
    });`,
    "utf8",
  );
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

function parseSuccess(result: CliResult): Record<string, unknown> {
  expect(result.code).toBe(0);
  expect(result.errors).toEqual([]);
  expect(result.lines).toHaveLength(1);
  return JSON.parse(result.lines[0] as string) as Record<string, unknown>;
}

function parseMachineFailure(result: CliResult): {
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

const SORTED_REFS = [
  "project/custom-schema",
  "project/empty-schema",
  "project/empty-shape",
  "project/new-feature",
  "project/review",
  "project/runtime-input",
];

describe("workflows list --json", () => {
  it("lists registered workflows deterministically with normalized tags and one default page", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const payload = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));

    expect(payload.nextCursor).toBeNull();
    const workflows = payload.workflows as readonly Record<string, unknown>[];
    expect(workflows.map((entry) => entry.ref)).toEqual(SORTED_REFS);
    expect(payload).not.toHaveProperty("schemaKnown");

    const feature = workflows.find((entry) => entry.ref === "project/new-feature");
    expect(feature).toEqual({
      ref: "project/new-feature",
      name: "new-feature",
      description: "Create a new feature",
      tags: ["implementation", "review"],
      hasInputs: true,
      requiredInputs: ["request"],
    });

    const review = workflows.find((entry) => entry.ref === "project/review");
    expect(review).toEqual({
      ref: "project/review",
      name: "review",
      description: "Review changes",
      tags: ["review"],
      hasInputs: false,
    });
    expect(review).not.toHaveProperty("requiredInputs");
    expect(review).not.toHaveProperty("inputSchema");
    expect(review).not.toHaveProperty("exampleInput");

    const tagless = workflows.find((entry) => entry.ref === "project/empty-shape");
    expect(tagless).toEqual({
      ref: "project/empty-shape",
      name: "empty-shape",
      description: "No meaningful inputs",
      hasInputs: false,
    });
    expect(tagless).not.toHaveProperty("tags");
  });

  it("reports hasInputs/requiredInputs truthfully and has no schemaKnown field", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const payload = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect(JSON.stringify(payload)).not.toContain("schemaKnown");
    const byRef = new Map(
      (payload.workflows as readonly Record<string, unknown>[]).map((entry) => [
        entry.ref as string,
        entry,
      ]),
    );

    expect(byRef.get("project/empty-schema")).toMatchObject({ hasInputs: false });
    expect(byRef.get("project/empty-schema")).not.toHaveProperty("requiredInputs");
    expect(byRef.get("project/empty-shape")).toMatchObject({ hasInputs: false });
    expect(byRef.get("project/runtime-input")).toMatchObject({
      hasInputs: true,
      requiredInputs: ["task"],
    });
    expect(byRef.get("project/custom-schema")).toMatchObject({
      hasInputs: true,
      requiredInputs: ["token"],
    });
  });

  it("searches ref/name/description/tags case-insensitively by token", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const descriptionSearch = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--query", "CREATE feature"]),
    );
    expect(
      (descriptionSearch.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/new-feature"]);

    const tokenSearch = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--query", "review changes"]),
    );
    expect(
      (tokenSearch.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/review"]);

    const tagSearch = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--query", "IMPLEMENTATION"]),
    );
    expect(
      (tagSearch.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/new-feature"]);

    const refSearch = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--query", "PROJECT/RUNTIME"]),
    );
    expect(
      (refSearch.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/runtime-input"]);

    const noMatch = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--query", "does-not-exist"]),
    );
    expect(noMatch).toEqual({ workflows: [], nextCursor: null });
  });

  it("filters exact normalized tags and rejects blank query/tag inputs", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const filtered = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--tag", "  IMPLEMENTATION "]),
    );
    expect(
      (filtered.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/new-feature"]);

    const noTagMatch = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--tag", "missing"]),
    );
    expect(noTagMatch).toEqual({ workflows: [], nextCursor: null });

    for (const argv of [
      ["workflows", "list", "--json", "--query", "   "],
      ["workflows", "list", "--json", "--tag", "   "],
      ["workflows", "list", "--json", "--detail", "verbose"],
      ["workflows", "list", "--json", "--limit", "0"],
      ["workflows", "list", "--json", "--limit", "abc"],
      ["workflows", "list", "--json", "--cursor", "not-a-cursor"],
      ["workflows", "list", "--json", "--bogus"],
    ]) {
      const failure = parseMachineFailure(await runCli(cwd, argv));
      expect(failure.error.code).toBe("usage_error");
      expect(failure.error.message).not.toContain("\n");
      expect(failure.error.details).toEqual(expect.any(Object));
    }
  });

  it("paginates with limit/cursor round-trip and returns nextCursor only when more exist", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const first = parseSuccess(await runCli(cwd, ["workflows", "list", "--json", "--limit", "2"]));
    expect(
      (first.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(SORTED_REFS.slice(0, 2));
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--limit",
        "2",
        "--cursor",
        first.nextCursor as string,
      ]),
    );
    expect(
      (second.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(SORTED_REFS.slice(2, 4));
    expect(second.nextCursor).toEqual(expect.any(String));

    const third = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--limit",
        "2",
        "--cursor",
        second.nextCursor as string,
      ]),
    );
    expect(
      (third.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(SORTED_REFS.slice(4, 6));
    expect(third.nextCursor).toBeNull();

    const exactFit = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--limit", "6"]),
    );
    expect(exactFit.nextCursor).toBeNull();
  });

  it("detail full adds inputSchema/exampleInput only for entries with hasInputs true", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const runtimeInput = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--query",
        "runtime-input",
        "--detail",
        "full",
      ]),
    );
    expect(runtimeInput.workflows).toEqual([
      {
        ref: "project/runtime-input",
        name: "runtime-input",
        description: "Needs a task",
        hasInputs: true,
        requiredInputs: ["task"],
        inputSchema: {
          type: "object",
          properties: {
            task: { type: "string" },
            count: { type: "number", default: 2 },
          },
          required: ["task"],
          additionalProperties: false,
        },
        exampleInput: { task: "" },
      },
    ]);

    const feature = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--query",
        "new-feature",
        "--detail",
        "full",
      ]),
    );
    expect((feature.workflows as readonly Record<string, unknown>[])[0]).toMatchObject({
      ref: "project/new-feature",
      tags: ["implementation", "review"],
      hasInputs: true,
      requiredInputs: ["request"],
      inputSchema: {
        type: "object",
        properties: { request: { type: "string" } },
        required: ["request"],
        additionalProperties: false,
      },
      exampleInput: { request: "" },
    });

    const noInputs = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--query",
        "project/review",
        "--detail",
        "full",
      ]),
    );
    const review = (noInputs.workflows as readonly Record<string, unknown>[])[0];
    expect(review).toEqual({
      ref: "project/review",
      name: "review",
      description: "Review changes",
      tags: ["review"],
      hasInputs: false,
    });
    expect(review).not.toHaveProperty("inputSchema");
    expect(review).not.toHaveProperty("exampleInput");
    expect(review).not.toHaveProperty("requiredInputs");
  });
});

describe("workflows describe --json", () => {
  it("describes registered refs with normalized tags, input schema and example", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const feature = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "project/new-feature", "--json"]),
    );
    expect(feature).toEqual({
      ref: "project/new-feature",
      name: "new-feature",
      description: "Create a new feature",
      tags: ["implementation", "review"],
      hasInputs: true,
      requiredInputs: ["request"],
      inputSchema: {
        type: "object",
        properties: { request: { type: "string" } },
        required: ["request"],
        additionalProperties: false,
      },
      exampleInput: { request: "" },
    });
    expect(feature).not.toHaveProperty("schemaKnown");
  });

  it("describes hasInputs false entries without schema/template fields", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const review = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "project/review", "--json"]),
    );
    expect(review).toEqual({
      ref: "project/review",
      name: "review",
      description: "Review changes",
      tags: ["review"],
      hasInputs: false,
    });
    expect(review).not.toHaveProperty("requiredInputs");
    expect(review).not.toHaveProperty("inputSchema");
    expect(review).not.toHaveProperty("exampleInput");

    const emptyShape = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "project/empty-shape", "--json"]),
    );
    expect(emptyShape).toEqual({
      ref: "project/empty-shape",
      name: "empty-shape",
      description: "No meaningful inputs",
      hasInputs: false,
    });
    expect(emptyShape).not.toHaveProperty("tags");
  });

  it("describes a valid custom runtime Schema including jsonSchema in describe and list full detail", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const expectedSchema = {
      type: "object",
      properties: { token: { type: "string" } },
      required: ["token"],
      additionalProperties: false,
    };
    const custom = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "project/custom-schema", "--json"]),
    );
    expect(custom).toEqual({
      ref: "project/custom-schema",
      name: "custom-schema",
      description: "Custom runtime schema",
      hasInputs: true,
      requiredInputs: ["token"],
      inputSchema: expectedSchema,
      exampleInput: { token: "" },
    });

    const listed = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--query",
        "custom-schema",
        "--detail",
        "full",
      ]),
    );
    expect(listed.workflows).toEqual([
      {
        ref: "project/custom-schema",
        name: "custom-schema",
        description: "Custom runtime schema",
        hasInputs: true,
        requiredInputs: ["token"],
        inputSchema: expectedSchema,
        exampleInput: { token: "" },
      },
    ]);
  });

  it("fails closed for malformed custom schemas with invalid_workflow_schema through describe/list and a clear message through input-template", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeWorkflowFile(
      cwd,
      "workflows/malformed.mjs",
      `const schema = {
        validate: (value) => typeof value === 'object' && value !== null,
        diagnostics: () => [],
        assert: (value) => value,
      };
      export default {
        id: 'malformed',
        description: 'Malformed custom schema',
        input: schema,
        start: () => ({ kind: 'done', output: { ok: true } }),
      };`,
    );
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      workflows: {
        project: {
          malformed: "./workflows/malformed.mjs",
        },
      },
    });

    for (const argv of [
      ["workflows", "describe", "./workflows/malformed.mjs", "--json"],
      ["workflows", "describe", "project/malformed", "--json"],
      ["workflows", "list", "--json"],
    ]) {
      const failure = parseMachineFailure(await runCli(cwd, argv));
      expect(failure.error.code).toBe("invalid_workflow_schema");
      expect(failure.error.message).toContain("jsonSchema");
      expect(failure.error.details).toEqual({ workflowId: "malformed", field: "input" });
    }

    const template = await runCli(cwd, ["input-template", "./workflows/malformed.mjs"]);
    expect(template.code).toBe(1);
    expect(template.lines).toEqual([]);
    expect(template.errors).toHaveLength(1);
    expect(template.errors[0]).toContain("invalid input schema");
    expect(template.errors[0]).toContain("jsonSchema");
  });

  it("resolves non-registered direct-file and bundle refs with the run resolver", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);
    await writeBundlePackage(cwd);

    const direct = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "./workflows/unregistered.mjs", "--json"]),
    );
    expect(direct).toEqual({
      ref: resolve(cwd, "workflows", "unregistered.mjs"),
      name: "unregistered",
      description: "Unregistered direct workflow",
      tags: ["direct"],
      hasInputs: true,
      requiredInputs: ["target"],
      inputSchema: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
        additionalProperties: false,
      },
      exampleInput: { target: "" },
    });

    const bundle = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "describe",
        "@acme/trailstep-workflows#bundle-review",
        "--json",
      ]),
    );
    expect(bundle).toEqual({
      ref: "@acme/trailstep-workflows#bundle-review",
      name: "bundle-review",
      description: "Review bundle changes",
      tags: ["bundle"],
      hasInputs: true,
      requiredInputs: ["target"],
      inputSchema: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
        additionalProperties: false,
      },
      exampleInput: { target: "" },
    });
  });

  it("returns workflow_not_found with suggestions for an unknown ref", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const failure = parseMachineFailure(
      await runCli(cwd, ["workflows", "describe", "project/reviw", "--json"]),
    );

    expect(failure.error.code).toBe("workflow_not_found");
    expect(failure.error.message).toContain("Workflow not found");
    expect(failure.error.details.suggestions).toEqual(
      expect.arrayContaining(["project/review", expect.stringContaining("trailstep workflows")]),
    );
  });

  it("shares the input-template helper with describe (same template output)", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const described = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "project/runtime-input", "--json"]),
    );
    const templateResult = await runCli(cwd, ["input-template", "project/runtime-input"]);
    expect(templateResult.code).toBe(0);
    expect(templateResult.errors).toEqual([]);
    expect(JSON.parse(templateResult.lines.join("\n"))).toEqual(described.exampleInput);
  });

  it("validates usage and machine mode flag placement", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const missingRef = parseMachineFailure(await runCli(cwd, ["workflows", "describe", "--json"]));
    expect(missingRef.error.code).toBe("usage_error");

    const unknownOption = parseMachineFailure(
      await runCli(cwd, ["workflows", "describe", "project/review", "--json", "--bogus"]),
    );
    expect(unknownOption.error.code).toBe("usage_error");

    const flagBeforeRef = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "--json", "project/review"]),
    );
    expect(flagBeforeRef.hasInputs).toBe(false);
  });
});

function simpleWorkflowSource(id: string, description: string): string {
  return `export default {
    id: '${id}',
    description: '${description}',
    start: () => ({ kind: 'done', output: { ok: true } }),
  };`;
}

describe("workflows list catalog layering and skipping", () => {
  it("prefers local over project for the same registered ref", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeWorkflowFile(
      cwd,
      "workflows/project.mjs",
      simpleWorkflowSource("project-variant", "Project variant"),
    );
    await writeWorkflowFile(
      cwd,
      "workflows/local.mjs",
      simpleWorkflowSource("local-variant", "Local variant"),
    );
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      workflows: { shared: { demo: "./workflows/project.mjs" } },
    });
    await writeJson(join(cwd, ".trailstep", "config-local.json"), {
      version: 1,
      workflows: { shared: { demo: "./workflows/local.mjs" } },
    });

    const payload = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect(payload.workflows).toEqual([
      {
        ref: "shared/demo",
        name: "local-variant",
        description: "Local variant",
        hasInputs: false,
      },
    ]);
  });

  it("lets a project namespace shadow the whole global namespace of the same name", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const homeDir = join(cwd, "home");
    await writeWorkflowFile(
      cwd,
      "workflows/project-alpha.mjs",
      simpleWorkflowSource("project-alpha", "Project alpha"),
    );
    await writeWorkflowFile(
      homeDir,
      "workflows/global-alpha.mjs",
      simpleWorkflowSource("global-alpha", "Global alpha"),
    );
    await writeWorkflowFile(
      homeDir,
      "workflows/global-beta.mjs",
      simpleWorkflowSource("global-beta", "Global beta"),
    );
    await writeWorkflowFile(
      homeDir,
      "workflows/global-cleanup.mjs",
      simpleWorkflowSource("global-cleanup", "Global cleanup"),
    );
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      workflows: { team: { alpha: "./workflows/project-alpha.mjs" } },
    });
    await writeJson(join(homeDir, ".trailstep", "config.json"), {
      version: 1,
      workflows: {
        team: {
          alpha: "./workflows/global-alpha.mjs",
          beta: "./workflows/global-beta.mjs",
        },
        global: { disney: "./workflows/global-cleanup.mjs" },
      },
    });

    const payload = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect(
      (payload.workflows as readonly Record<string, unknown>[]).map((entry) => [
        entry.ref,
        entry.name,
      ]),
    ).toEqual([
      ["global/disney", "global-cleanup"],
      ["team/alpha", "project-alpha"],
    ]);
  });

  it("keeps reserved project/global namespaces in their own layer and ignores cross-layer entries", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    const homeDir = join(cwd, "home");
    await writeWorkflowFile(
      cwd,
      "workflows/project-regular.mjs",
      simpleWorkflowSource("project-regular", "Project regular"),
    );
    await writeWorkflowFile(
      cwd,
      "workflows/project-global.mjs",
      simpleWorkflowSource("project-global", "Project global namespace entry"),
    );
    await writeWorkflowFile(
      homeDir,
      "workflows/global-cleanup.mjs",
      simpleWorkflowSource("global-cleanup", "Global cleanup"),
    );
    await writeWorkflowFile(
      homeDir,
      "workflows/global-project.mjs",
      simpleWorkflowSource("global-project", "Global project namespace entry"),
    );
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      workflows: {
        global: { rogue: "./workflows/project-global.mjs" },
        project: { regular: "./workflows/project-regular.mjs" },
      },
    });
    await writeJson(join(homeDir, ".trailstep", "config.json"), {
      version: 1,
      workflows: {
        project: { rogue: "./workflows/global-project.mjs" },
        global: { cleanup: "./workflows/global-cleanup.mjs" },
      },
    });

    const payload = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect(
      (payload.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["global/cleanup", "project/regular"]);
  });

  it("skips an unresolved registered entry while healthy entries still list and paginate", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeWorkflowFile(
      cwd,
      "workflows/alpha.mjs",
      simpleWorkflowSource("alpha", "Alpha flow"),
    );
    await writeWorkflowFile(cwd, "workflows/zeta.mjs", simpleWorkflowSource("zeta", "Zeta flow"));
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      workflows: {
        project: {
          zeta: "./workflows/zeta.mjs",
          broken: "./workflows/missing.mjs",
          alpha: "./workflows/alpha.mjs",
        },
      },
    });

    const all = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect((all.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref)).toEqual(
      ["project/alpha", "project/zeta"],
    );
    expect(all.nextCursor).toBeNull();

    const first = parseSuccess(await runCli(cwd, ["workflows", "list", "--json", "--limit", "1"]));
    expect(
      (first.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/alpha"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--limit",
        "1",
        "--cursor",
        first.nextCursor as string,
      ]),
    );
    expect(
      (second.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/zeta"]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("workflows list/describe human mode", () => {
  it("renders readable list and describe output", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeCatalogProject(cwd);

    const list = await runCli(cwd, ["workflows", "list"]);
    expect(list.code).toBe(0);
    expect(list.errors).toEqual([]);
    const listText = list.lines.join("\n");
    expect(listText).toContain("project/new-feature");
    expect(listText).toContain("Create a new feature");
    expect(listText).toContain("[implementation, review]");
    expect(listText).toContain("project/review");
    expect(listText.indexOf("project/new-feature")).toBeLessThan(
      listText.indexOf("project/review"),
    );

    const describe = await runCli(cwd, ["workflows", "describe", "project/runtime-input"]);
    expect(describe.code).toBe(0);
    expect(describe.errors).toEqual([]);
    const describeText = describe.lines.join("\n");
    expect(describeText).toContain("project/runtime-input");
    expect(describeText).toContain("Needs a task");
    expect(describeText).toContain("hasInputs: true");
    expect(describeText).toContain('"task": ""');

    const unknown = await runCli(cwd, ["workflows", "describe", "project/reviw"]);
    expect(unknown.code).toBe(1);
    expect(unknown.lines).toEqual([]);
    expect(unknown.errors.join("\n")).toContain("Workflow not found");
    expect(() => JSON.parse(unknown.errors.join("\n"))).toThrow();
  });
});

async function writeSavedFlowDescriptor(
  cwd: string,
  name: string,
  descriptor: unknown,
): Promise<void> {
  const dir = join(cwd, ".mountain", "flows");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${name}.json`),
    typeof descriptor === "string" ? descriptor : `${JSON.stringify(descriptor, null, 2)}\n`,
    "utf8",
  );
}

async function writeSavedFlowProject(cwd: string): Promise<void> {
  await writeWorkflowFile(
    cwd,
    "workflows/stage.mjs",
    simpleWorkflowSource("stage", "Stage workflow"),
  );
  await writeJson(join(cwd, ".trailstep", "config.json"), {
    version: 1,
    workflows: { project: { alpha: "./workflows/stage.mjs" } },
  });
  await writeSavedFlowDescriptor(cwd, "alpha", {
    schemaVersion: 1,
    description: "Alpha saved flow",
    steps: [{ id: "only", use: "./workflows/stage.mjs" }],
  });
  await writeSavedFlowDescriptor(cwd, "zeta", {
    schemaVersion: 1,
    description: "Zeta saved flow",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string" },
        optional: { type: "string" },
      },
      required: ["scope"],
      additionalProperties: false,
    },
    steps: [
      {
        id: "first",
        use: "./workflows/stage.mjs",
        input: { scope: { [REFERENCE_KEY]: "input.scope" } },
      },
    ],
  });
}

describe("saved-flow catalog integration", () => {
  it("merges saved flows with registered refs deterministically and paginates", async ({
    task,
  }) => {
    const cwd = await createCwd(task.id);
    await writeSavedFlowProject(cwd);

    const all = parseSuccess(await runCli(cwd, ["workflows", "list", "--json"]));
    expect(all.nextCursor).toBeNull();
    const workflows = all.workflows as readonly Record<string, unknown>[];
    expect(workflows.map((entry) => entry.ref)).toEqual([
      "flow://alpha",
      "flow://zeta",
      "project/alpha",
    ]);
    expect(workflows[0]).toEqual({
      ref: "flow://alpha",
      name: "alpha",
      description: "Alpha saved flow",
      hasInputs: false,
    });
    expect(workflows[1]).toEqual({
      ref: "flow://zeta",
      name: "zeta",
      description: "Zeta saved flow",
      hasInputs: true,
      requiredInputs: ["scope"],
    });
    expect(workflows[1]).not.toHaveProperty("tags");

    const first = parseSuccess(await runCli(cwd, ["workflows", "list", "--json", "--limit", "1"]));
    expect(
      (first.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["flow://alpha"]);
    const second = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--limit",
        "1",
        "--cursor",
        first.nextCursor as string,
      ]),
    );
    expect(
      (second.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["flow://zeta"]);
    const third = parseSuccess(
      await runCli(cwd, [
        "workflows",
        "list",
        "--json",
        "--limit",
        "1",
        "--cursor",
        second.nextCursor as string,
      ]),
    );
    expect(
      (third.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["project/alpha"]);
    expect(third.nextCursor).toBeNull();

    const queried = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--query", "zeta saved"]),
    );
    expect(
      (queried.workflows as readonly Record<string, unknown>[]).map((entry) => entry.ref),
    ).toEqual(["flow://zeta"]);

    const tagged = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--tag", "review"]),
    );
    expect(tagged.workflows).toEqual([]);
  });

  it("returns full saved-flow metadata from list --detail full and describe", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeSavedFlowProject(cwd);

    const full = parseSuccess(
      await runCli(cwd, ["workflows", "list", "--json", "--detail", "full"]),
    );
    const entries = full.workflows as readonly Record<string, unknown>[];
    const zeta = entries.find((entry) => entry.ref === "flow://zeta");
    expect(zeta).toEqual({
      ref: "flow://zeta",
      name: "zeta",
      description: "Zeta saved flow",
      hasInputs: true,
      requiredInputs: ["scope"],
      inputSchema: {
        type: "object",
        properties: {
          scope: { type: "string" },
          optional: { type: "string" },
        },
        required: ["scope"],
        additionalProperties: false,
      },
      exampleInput: { scope: "" },
    });

    const described = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "flow://zeta", "--json"]),
    );
    expect(described).toEqual(zeta);

    const describedAlpha = parseSuccess(
      await runCli(cwd, ["workflows", "describe", "flow://alpha", "--json"]),
    );
    expect(describedAlpha).toEqual({
      ref: "flow://alpha",
      name: "alpha",
      description: "Alpha saved flow",
      hasInputs: false,
    });
  });

  it("serves saved-flow input-template through the shared resolver", async ({ task }) => {
    const cwd = await createCwd(task.id);
    await writeSavedFlowProject(cwd);

    const template = await runCli(cwd, ["input-template", "flow://zeta"]);
    expect(template.code).toBe(0);
    expect(template.errors).toEqual([]);
    expect(template.lines).toHaveLength(1);
    expect(template.lines[0]).toBe(JSON.stringify({ scope: "" }, null, 2));

    const empty = await runCli(cwd, ["input-template", "flow://alpha"]);
    expect(empty.code).toBe(0);
    expect(empty.lines[0]).toBe(JSON.stringify({}, null, 2));

    const missing = await runCli(cwd, ["input-template", "flow://missing"]);
    expect(missing.code).toBe(1);
    expect(missing.lines).toEqual([]);
    expect(missing.errors.join("\n")).toContain("Saved flow not found: flow://missing");
    expect(missing.errors.join("\n")).toContain("flow://zeta");
    expect(missing.errors.join("\n")).toContain(
      "Run trailstep workflows to see available workflows.",
    );
  });

  it("fails closed with typed envelopes for malformed and cyclic saved flows", async ({ task }) => {
    const malformedCwd = await createCwd(`${task.id}-malformed`);
    await writeSavedFlowDescriptor(malformedCwd, "broken", "{ not json");
    const malformedList = parseMachineFailure(
      await runCli(malformedCwd, ["workflows", "list", "--json"]),
    );
    expect(malformedList.error.code).toBe("saved_flow_invalid");
    expect(malformedList.error.details).toMatchObject({ reason: "malformed_json" });
    const malformedDescribe = parseMachineFailure(
      await runCli(malformedCwd, ["workflows", "describe", "flow://broken", "--json"]),
    );
    expect(malformedDescribe.error.code).toBe("saved_flow_invalid");

    const cyclicCwd = await createCwd(`${task.id}-cyclic`);
    await writeSavedFlowDescriptor(cyclicCwd, "one", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://two" }],
    });
    await writeSavedFlowDescriptor(cyclicCwd, "two", {
      schemaVersion: 1,
      steps: [{ id: "next", use: "flow://one" }],
    });
    const cyclicList = parseMachineFailure(
      await runCli(cyclicCwd, ["workflows", "list", "--json"]),
    );
    expect(cyclicList.error.code).toBe("saved_flow_cycle");
    expect(cyclicList.error.details).toMatchObject({ cycle: ["one", "two", "one"] });
    const cyclicDescribe = parseMachineFailure(
      await runCli(cyclicCwd, ["workflows", "describe", "flow://one", "--json"]),
    );
    expect(cyclicDescribe.error.code).toBe("saved_flow_cycle");

    const missingDescribe = parseMachineFailure(
      await runCli(malformedCwd, ["workflows", "describe", "flow://absent", "--json"]),
    );
    expect(missingDescribe.error.code).toBe("saved_flow_not_found");
    expect(missingDescribe.error.details).toMatchObject({
      hint: "Run trailstep workflows to see available workflows.",
      suggestions: expect.any(Array),
    });
  });
});
