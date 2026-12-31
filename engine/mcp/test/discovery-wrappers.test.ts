import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { trstDescribeWorkflow, trstListWorkflows } from "../src/tools/discovery.js";
import { ToolReportError } from "../src/tools/tool_result.js";

const cliEntry = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
const coreDistUrl = pathToFileURL(
  fileURLToPath(new URL("../../core/dist/index.js", import.meta.url)),
).href;

const tempRoots: string[] = [];

async function tempProject(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  await mkdir(join(dir, ".git"), { recursive: true });
  return dir;
}

afterAll(async () => {
  for (const dir of tempRoots) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

async function writeWorkflow(dir: string, fileName: string, source: string): Promise<string> {
  await mkdir(join(dir, "workflows"), { recursive: true });
  const path = join(dir, "workflows", fileName);
  await writeFile(path, source, "utf8");
  return `./workflows/${fileName}`;
}

async function registerWorkflow(dir: string, name: string, target: string): Promise<void> {
  await mkdir(join(dir, ".trailstep"), { recursive: true });
  await writeFile(
    join(dir, ".trailstep", "config.json"),
    JSON.stringify({ workflows: { project: { [name]: target } } }),
    "utf8",
  );
}

// Real-CLI cases spawn the built CLI (measured up to ~6s under parallel load),
// so those cases opt in to 30s explicitly over the shared 10s default.
describe("trst_list_workflows / trst_describe_workflow spawn CLI workflows commands", () => {
  it("maps list arguments to CLI workflows list flags and returns the bare payload", async () => {
    const dir = await tempProject("mcp-list-wrapper-");
    const argvLog = join(dir, "argv.json");
    const stub = join(dir, "stub-cli.mjs");
    await writeFile(
      stub,
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ workflows: [{ ref: "project/demo", name: "demo", description: "Demo", hasInputs: false }], nextCursor: null }) + "\\n");`,
      "utf8",
    );

    const payload = await trstListWorkflows({
      query: "demo flow",
      tag: "Ops",
      limit: 10,
      cursor: "opaque",
      detail: "full",
      cwd: dir,
      cliEntry: stub,
      env: { MCP_ARGV_LOG: argvLog },
    });

    expect(payload).toEqual({
      workflows: [{ ref: "project/demo", name: "demo", description: "Demo", hasInputs: false }],
      nextCursor: null,
    });
    expect(JSON.parse(await readFileLog(argvLog))).toEqual([
      "workflows",
      "list",
      "--query",
      "demo flow",
      "--tag",
      "Ops",
      "--limit",
      "10",
      "--cursor",
      "opaque",
      "--detail",
      "full",
      "--json",
    ]);
  });

  it("lists registered workflows from the real CLI with brief and full detail", async () => {
    const dir = await tempProject("mcp-list-real-");
    const target = await writeWorkflow(
      dir,
      "echo.mjs",
      `import { authoring } from '${coreDistUrl}';
const { done, jsonSchema, step } = authoring;
export default {
  id: 'echo',
  description: 'Echo a task.',
  tags: ['ops', 'utility'],
  input: jsonSchema({
    type: 'object',
    properties: { task: { type: 'string' } },
    required: ['task'],
    additionalProperties: false,
  }),
  start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
};`,
    );
    await registerWorkflow(dir, "echo", target);

    const brief = await trstListWorkflows({ cwd: dir, cliEntry });
    expect(brief).toEqual({
      workflows: [
        {
          ref: "project/echo",
          name: "echo",
          description: "Echo a task.",
          tags: ["ops", "utility"],
          hasInputs: true,
          requiredInputs: ["task"],
        },
      ],
      nextCursor: null,
    });
    expect((brief.workflows as readonly Record<string, unknown>[])[0]).not.toHaveProperty(
      "inputSchema",
    );

    const full = await trstListWorkflows({ cwd: dir, detail: "full", cliEntry });
    const entry = (full.workflows as readonly Record<string, unknown>[])[0];
    expect(entry).toMatchObject({
      ref: "project/echo",
      inputSchema: { type: "object", required: ["task"] },
      exampleInput: { task: "" },
    });

    const filtered = await trstListWorkflows({ cwd: dir, query: "echo ops", cliEntry });
    expect((filtered.workflows as readonly unknown[]).length).toBe(1);
    const none = await trstListWorkflows({ cwd: dir, tag: "missing", cliEntry });
    expect(none.workflows).toEqual([]);
  }, 30_000);

  it("lists and describes saved project flows through the real CLI", async () => {
    const dir = await tempProject("mcp-saved-flow-");
    const target = await writeWorkflow(
      dir,
      "stage.mjs",
      `import { authoring } from '${coreDistUrl}';
const { done, jsonSchema, step } = authoring;
const workflow = {
  id: 'stage',
  description: 'Saved-flow stage.',
  input: jsonSchema({
    type: 'object',
    properties: { scope: { type: 'string' } },
    required: ['scope'],
    additionalProperties: false,
  }),
  start: (input) => step({ id: 'stage-work' }).do((stepInput) => done(stepInput))(input),
};
export default workflow;`,
    );
    await mkdir(join(dir, ".mountain", "flows"), { recursive: true });
    await writeFile(
      join(dir, ".mountain", "flows", "saved-review.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          description: "Saved review flow",
          inputSchema: {
            type: "object",
            properties: { scope: { type: "string" } },
            required: ["scope"],
            additionalProperties: false,
          },
          steps: [{ id: "stage", use: target }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const brief = await trstListWorkflows({ cwd: dir, cliEntry });
    expect(brief).toEqual({
      workflows: [
        {
          ref: "flow://saved-review",
          name: "saved-review",
          description: "Saved review flow",
          hasInputs: true,
          requiredInputs: ["scope"],
        },
      ],
      nextCursor: null,
    });

    const full = await trstDescribeWorkflow({
      ref: "flow://saved-review",
      cwd: dir,
      cliEntry,
    });
    expect(full).toMatchObject({
      ref: "flow://saved-review",
      name: "saved-review",
      description: "Saved review flow",
      hasInputs: true,
      requiredInputs: ["scope"],
      inputSchema: { type: "object", required: ["scope"] },
      exampleInput: { scope: "" },
    });
  });

  it("describes a resolvable direct ref with a valid custom runtime Schema including jsonSchema", async () => {
    const dir = await tempProject("mcp-describe-real-");
    const custom = await writeWorkflow(
      dir,
      "custom.mjs",
      `const hasToken = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value) &&
  typeof value.token === 'string';
const schema = {
  validate: hasToken,
  diagnostics: (value) => (hasToken(value) ? [] : [{ path: '/token', message: 'must be a string' }]),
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
export default {
  id: 'custom',
  description: 'Custom schema flow.',
  input: schema,
  output: schema,
  start: (input) => ({ kind: 'done', output: input }),
};`,
    );

    const payload = await trstDescribeWorkflow({ ref: custom, cwd: dir, cliEntry });
    expect(payload).toEqual({
      ref: join(dir, "workflows", "custom.mjs"),
      name: "custom",
      description: "Custom schema flow.",
      hasInputs: true,
      requiredInputs: ["token"],
      inputSchema: {
        type: "object",
        properties: { token: { type: "string" } },
        required: ["token"],
        additionalProperties: false,
      },
      exampleInput: { token: "" },
    });
  });

  it("fails closed with invalid_workflow_schema for malformed custom schemas on describe and list", async () => {
    const dir = await tempProject("mcp-describe-malformed-");
    const malformed = await writeWorkflow(
      dir,
      "malformed.mjs",
      `const schema = {
  validate: (value) => typeof value === 'object' && value !== null,
  diagnostics: () => [],
  assert: (value) => value,
};
export default {
  id: 'malformed',
  description: 'Malformed schema flow.',
  input: schema,
  output: schema,
  start: (input) => ({ kind: 'done', output: input }),
};`,
    );
    await registerWorkflow(dir, "malformed", malformed);

    for (const call of [
      () => trstDescribeWorkflow({ ref: malformed, cwd: dir, cliEntry }),
      () => trstDescribeWorkflow({ ref: "project/malformed", cwd: dir, cliEntry }),
      () => trstListWorkflows({ cwd: dir, cliEntry }),
    ]) {
      let failure: unknown;
      try {
        await call();
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(ToolReportError);
      const envelope = (failure as ToolReportError).payload as {
        error: { code: string; message: string; details?: { workflowId?: string } };
      };
      expect(envelope.error.code).toBe("invalid_workflow_schema");
      expect(envelope.error.message).toContain("jsonSchema");
      expect(envelope.error.details?.workflowId).toBe("malformed");
    }
  }, 30_000);

  it("maps an unknown describe ref to a workflow_not_found tool error with suggestions", async () => {
    const dir = await tempProject("mcp-describe-missing-");
    let failure: unknown;
    try {
      await trstDescribeWorkflow({ ref: "project/missing", cwd: dir, cliEntry });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ToolReportError);
    const envelope = (failure as ToolReportError).payload as {
      error: { code: string; message: string; details: { suggestions?: string[] } };
    };
    expect(envelope.error.code).toBe("workflow_not_found");
    expect(envelope.error.details.suggestions?.length).toBeGreaterThan(0);
  });

  it("paginates with limit/cursor and returns nextCursor:null on the last page", async () => {
    const dir = await tempProject("mcp-list-pagination-");
    await mkdir(join(dir, ".trailstep"), { recursive: true });
    for (const name of ["alpha", "beta", "gamma"]) {
      await writeWorkflow(
        dir,
        `${name}.mjs`,
        `export const ${name} = { id: '${name}', description: '${name} flow.', start: (input) => input };\n`,
      );
    }
    await writeFile(
      join(dir, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: {
          project: {
            alpha: "./workflows/alpha.mjs",
            beta: "./workflows/beta.mjs",
            gamma: "./workflows/gamma.mjs",
          },
        },
      }),
      "utf8",
    );

    const first = await trstListWorkflows({ cwd: dir, limit: 1, cliEntry });
    expect(first.workflows).toHaveLength(1);
    expect(typeof first.nextCursor).toBe("string");
    const second = await trstListWorkflows({
      cwd: dir,
      limit: 1,
      cursor: first.nextCursor as string,
      cliEntry,
    });
    expect(second.workflows).toHaveLength(1);
    expect((second.workflows as readonly { ref: string }[])[0]?.ref).not.toBe(
      (first.workflows as readonly { ref: string }[])[0]?.ref,
    );
    const third = await trstListWorkflows({
      cwd: dir,
      limit: 1,
      cursor: second.nextCursor as string,
      cliEntry,
    });
    expect(third.workflows).toHaveLength(1);
    expect(third.nextCursor).toBeNull();
  }, 30_000);

  it("honors TRAILSTEP_CLI_ENTRY over the workspace lookup", async () => {
    const dir = await tempProject("mcp-list-env-entry-");
    const log = join(dir, "argv.json");
    const stub = join(dir, "env-stub-cli.mjs");
    await writeFile(
      stub,
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ workflows: [], nextCursor: null }) + "\\n");`,
      "utf8",
    );
    const payload = await trstListWorkflows({
      cwd: dir,
      env: { TRAILSTEP_CLI_ENTRY: stub, MCP_ARGV_LOG: log },
    });
    expect(payload).toEqual({ workflows: [], nextCursor: null });
    expect(JSON.parse(await readFileLog(log))).toEqual(["workflows", "list", "--json"]);
  });

  it("detects the running CLI entry through the built dist layout package.json", async () => {
    const dir = await tempProject("mcp-list-process-entry-");
    const log = join(dir, "argv.json");
    const packageRoot = join(dir, "package");
    const distDir = join(packageRoot, "dist");
    await mkdir(distDir, { recursive: true });
    const entry = join(distDir, "index.js");
    await writeFile(
      entry,
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ workflows: [], nextCursor: null }) + "\\n");`,
      "utf8",
    );
    await writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "@trailstep/cli", version: "0.0.0", type: "module" }),
      "utf8",
    );
    const originalArgv = [...process.argv];
    process.argv[1] = entry;
    try {
      const payload = await trstListWorkflows({ cwd: dir, env: { MCP_ARGV_LOG: log } });
      expect(payload).toEqual({ workflows: [], nextCursor: null });
      expect(JSON.parse(await readFileLog(log))).toEqual(["workflows", "list", "--json"]);
    } finally {
      process.argv.length = 0;
      process.argv.push(...originalArgv);
    }
  });

  it("maps a CLI spawn failure to stable snake_case spawn_failed with errno detail", async () => {
    const dir = await tempProject("mcp-list-spawn-fail-");
    const stub = join(dir, "stub-cli.mjs");
    await writeFile(stub, "process.exit(0);\n", "utf8");
    let failure: unknown;
    try {
      await trstListWorkflows({ cwd: join(dir, "missing-cwd"), cliEntry: stub });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ToolReportError);
    const payload = (failure as ToolReportError).payload as {
      error: { code: string; message: string; details: { errno?: string } };
    };
    expect(payload.error.code).toBe("spawn_failed");
    expect(payload.error.details.errno).toBe("ENOENT");
    expect(payload.error.message).toContain("Failed to spawn");
  });
});

async function readFileLog(path: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  return await readFile(path, "utf8");
}
