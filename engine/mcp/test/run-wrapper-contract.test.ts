import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";

const coreDistUrl = pathToFileURL(
  fileURLToPath(new URL("../../core/dist/index.js", import.meta.url)),
).href;

async function connectedClient(projectDir: string): Promise<Client> {
  const server = createServer({ projectDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mcp-run-wrapper-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  if (!("content" in result) || !Array.isArray(result.content)) {
    return "";
  }
  const first: unknown = result.content[0];
  return typeof first === "object" && first !== null && "text" in first ? String(first.text) : "";
}

function writeWorkflow(dir: string, name: string, source: string): string {
  const workflowDir = path.join(dir, "workflows");
  mkdirSync(workflowDir, { recursive: true });
  const file = path.join(workflowDir, name);
  writeFileSync(file, source, "utf8");
  return `./workflows/${name}`;
}

/* Wrapper contract cases spawn real CLI child processes; they explicitly opt
 * in to 30s per test over the shared 10s default. */
describe("trst_run_workflow CLI contract mapping", () => {
  it("returns structuredContent + text JSON for a started run and outputSchema fields", async () => {
    const projectDir = tmpProject("mcp-run-success-");
    const workflow = writeWorkflow(
      projectDir,
      "simple.mjs",
      `import { authoring } from '${coreDistUrl}';
const { done, step } = authoring;
export default {
  id: 'simple',
  start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
};`,
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow },
      });
      expect(call.isError).not.toBe(true);
      const payload = JSON.parse(firstText(call)) as {
        runId: string;
        runDir: string;
        status: string;
        workflow: string;
      };
      expect(payload).toMatchObject({
        status: "started",
        workflow,
      });
      expect(payload.runId).toEqual(expect.any(String));
      expect(payload.runDir).toContain(payload.runId);
      expect(existsSync(path.join(payload.runDir, "events.jsonl"))).toBe(true);
      // Unconditional parity: dropping structuredContent must fail this test.
      expect(call.structuredContent).toBeDefined();
      expect(call.structuredContent).toEqual(payload);
      expect(JSON.parse(firstText(call))).toEqual(call.structuredContent);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("maps a validation failure to an isError envelope with diagnostics/schema/example and creates no run", async () => {
    const projectDir = tmpProject("mcp-run-validation-");
    const workflow = writeWorkflow(
      projectDir,
      "typed.mjs",
      `import { authoring } from '${coreDistUrl}';
const { done, jsonSchema, step } = authoring;
export default {
  id: 'typed',
  input: jsonSchema({
    type: 'object',
    properties: { task: { type: 'string' }, mode: { type: 'string', default: 'general' } },
    required: ['task'],
    additionalProperties: false,
  }),
  start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
};`,
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow, input: { mode: "fast" } },
      });
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as {
        error: {
          code: string;
          message: string;
          details: {
            diagnostics?: { path?: string; message?: string }[];
            inputSchema?: unknown;
            exampleInput?: unknown;
          };
        };
      };
      expect(payload.error.code).toBe("validation_failed");
      expect(payload.error.details.diagnostics?.length).toBeGreaterThan(0);
      expect(payload.error.details.inputSchema).toMatchObject({
        type: "object",
        required: ["task"],
      });
      expect(payload.error.details.exampleInput).toEqual({ task: "" });
      expect(existsSync(path.join(projectDir, ".trailstep", "runs"))).toBe(false);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("fails closed with invalid_workflow_schema for a malformed custom input schema and creates no run", async () => {
    const projectDir = tmpProject("mcp-run-malformed-schema-");
    const workflow = writeWorkflow(
      projectDir,
      "malformed.mjs",
      `const schema = {
  validate: (value) => typeof value === 'object' && value !== null,
  diagnostics: () => [],
  assert: (value) => value,
};
export default {
  id: 'malformed',
  input: schema,
  start: (input) => ({ kind: 'done', output: input }),
};`,
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow, input: { ok: true } },
      });
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as {
        error: { code: string; message: string; details?: { workflowId?: string } };
      };
      expect(payload.error.code).toBe("invalid_workflow_schema");
      expect(payload.error.message).toContain("jsonSchema");
      expect(payload.error.details?.workflowId).toBe("malformed");
      expect(existsSync(path.join(projectDir, ".trailstep", "runs"))).toBe(false);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("runs a saved project flow through the real CLI", async () => {
    const projectDir = tmpProject("mcp-run-saved-flow-");
    const stagePath = writeWorkflow(
      projectDir,
      "stage.mjs",
      `import { authoring } from '${coreDistUrl}';
const { done, jsonSchema, step } = authoring;
export default {
  id: 'stage',
  input: jsonSchema({
    type: 'object',
    properties: { scope: { type: 'string' } },
    required: ['scope'],
    additionalProperties: false,
  }),
  start: (input) => step({ id: 'stage-work' }).do((stepInput) => done(stepInput))(input),
};`,
    );
    mkdirSync(path.join(projectDir, ".mountain", "flows"), { recursive: true });
    writeFileSync(
      path.join(projectDir, ".mountain", "flows", "saved-run.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          description: "Saved run flow",
          inputSchema: {
            type: "object",
            properties: { scope: { type: "string" } },
            required: ["scope"],
            additionalProperties: false,
          },
          steps: [{ id: "stage", use: stagePath }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow: "flow://saved-run", input: { scope: "review docs" } },
      });
      expect(call.isError).not.toBe(true);
      const payload = JSON.parse(firstText(call)) as {
        runId: string;
        status: string;
        workflow: string;
      };
      expect(payload).toMatchObject({ status: "started", workflow: "flow://saved-run" });
    } finally {
      await client.close();
    }
  });

  it("maps an unknown workflow ref to workflow_not_found with suggestions", async () => {
    const projectDir = tmpProject("mcp-run-unknown-");
    writeWorkflow(
      projectDir,
      "release.mjs",
      `export default { id: 'release', start: () => ({ kind: 'done', output: {} }) };`,
    );
    mkdirSync(path.join(projectDir, ".trailstep"), { recursive: true });
    writeFileSync(
      path.join(projectDir, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { release: "./workflows/release.mjs" } } }),
      "utf8",
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow: "project/releas" },
      });
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as {
        error: { code: string; details: { suggestions?: string[] } };
      };
      expect(payload.error.code).toBe("workflow_not_found");
      expect(payload.error.details.suggestions).toEqual(
        expect.arrayContaining([expect.stringContaining("trailstep workflows")]),
      );
    } finally {
      await client.close();
    }
  }, 30_000);

  it("rejects a missing workflow argument as a structured usage error without spawning", async () => {
    const client = await connectedClient(tmpProject("mcp-run-missing-arg-"));
    try {
      const call = await client.callTool({ name: "trst_run_workflow", arguments: {} });
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as { error: { code: string; message: string } };
      expect(payload.error.code).toBe("usage_error");
      expect(payload.error.message).toContain("workflow");
    } finally {
      await client.close();
    }
  });

  it("accepts only the documented workflow argument, not a legacy workflowRef alias", async () => {
    const client = await connectedClient(tmpProject("mcp-run-alias-"));
    try {
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflowRef: "./flows/demo.mjs" },
      });
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toBeUndefined();
      const payload = JSON.parse(firstText(call)) as { error: { code: string; message: string } };
      expect(payload.error.code).toBe("usage_error");
      expect(payload.error.message).toContain("workflow");
    } finally {
      await client.close();
    }
  });
});
