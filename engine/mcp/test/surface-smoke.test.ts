import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tmpProject, withEnv } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";
import { MCP_TOOL_NAMES } from "../src/tools/tools.js";

const cliEntry = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));
const coreDistUrl = pathToFileURL(
  fileURLToPath(new URL("../../core/dist/index.js", import.meta.url)),
).href;

const EXPECTED_TOOLS = [
  "trst_list_workflows",
  "trst_describe_workflow",
  "trst_run_workflow",
  "trst_list_runs",
  "trst_watch",
  "trst_answer",
  "trst_resume",
];

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  if (!("content" in result) || !Array.isArray(result.content)) {
    return "";
  }
  const first: unknown = result.content[0];
  return typeof first === "object" && first !== null && "text" in first ? String(first.text) : "";
}

function parsePayload(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  expect(result.isError).not.toBe(true);
  const payload = JSON.parse(firstText(result)) as Record<string, unknown>;
  expect(result.structuredContent).toEqual(payload);
  return payload;
}

/* Drives a real workflow through the in-memory MCP server and the real CLI;
 * the explicit 120s test timeout is the justified slow opt-in under parallel load. */
describe("MCP surface smoke (in-memory transport)", () => {
  it("lists the seven static tools and drives run -> list -> watch -> answer -> resume", async () => {
    const projectDir = tmpProject("mcp-surface-smoke-project-");
    const homeDir = tmpProject("mcp-surface-smoke-home-");
    mkdirSync(join(projectDir, ".git"), { recursive: true });
    mkdirSync(join(projectDir, "workflows"), { recursive: true });
    mkdirSync(join(projectDir, ".trailstep"), { recursive: true });
    writeFileSync(
      join(projectDir, ".trailstep", "config.json"),
      JSON.stringify({
        version: 1,
        workflows: { project: { "smoke-wait": "./workflows/smoke-wait.mjs" } },
      }),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "workflows", "smoke-wait.mjs"),
      `import { authoring } from ${JSON.stringify(coreDistUrl)};
const { done, jsonSchema, step } = authoring;
export default {
  id: "smoke-wait",
  input: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
  output: jsonSchema({
    type: "object",
    properties: { approved: { type: "boolean" } },
    required: ["approved"],
    additionalProperties: false,
  }),
  start: (input) =>
    step({ id: "approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve via MCP?",
        output: { approved: "boolean" },
      })
      .do(({ waits }) => done({ approved: waits.approval.approved === true }))(input),
};
`,
      "utf8",
    );

    await withEnv({ TRAILSTEP_CLI_ENTRY: cliEntry }, async () => {
      const server = createServer({ projectDir, homeDir });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "mcp-surface-smoke", version: "0.0.0" });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toEqual(EXPECTED_TOOLS);
        expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
          Object.values(MCP_TOOL_NAMES).sort(),
        );

        const workflows = parsePayload(
          await client.callTool({ name: "trst_list_workflows", arguments: { query: "smoke" } }),
        );
        expect(workflows.workflows).toEqual([
          expect.objectContaining({ ref: "project/smoke-wait", name: "smoke-wait" }),
        ]);

        const described = parsePayload(
          await client.callTool({
            name: "trst_describe_workflow",
            arguments: { ref: "./workflows/smoke-wait.mjs" },
          }),
        );
        expect(described).toMatchObject({ name: "smoke-wait" });

        const started = parsePayload(
          await client.callTool({
            name: "trst_run_workflow",
            arguments: { workflow: "./workflows/smoke-wait.mjs", input: {} },
          }),
        );
        expect(started.status).toBe("started");
        const runId = String(started.runId);

        const waiting = parsePayload(
          await client.callTool({
            name: "trst_watch",
            arguments: { runId, waitFor: "attention", verbosity: "brief", maxWaitMs: 20_000 },
          }),
        );
        expect(waiting.state).toBe("waiting");
        expect(waiting.waits).toEqual([
          expect.objectContaining({ waitId: "approval", question: "Approve via MCP?" }),
        ]);

        const answered = parsePayload(
          await client.callTool({
            name: "trst_answer",
            arguments: { runId, waitId: "approval", answer: { approved: true } },
          }),
        );
        expect(answered.persisted).toBe(true);

        const resumed = parsePayload(
          await client.callTool({ name: "trst_resume", arguments: { runId } }),
        );
        expect(resumed.resumed).toBe(true);

        const terminal = parsePayload(
          await client.callTool({
            name: "trst_watch",
            arguments: { runId, waitFor: "terminal", verbosity: "brief", maxWaitMs: 20_000 },
          }),
        );
        expect(terminal.state).toBe("terminal");
        expect(terminal.output).toEqual({ approved: true });
      } finally {
        await client.close();
      }
    });
  }, 120_000);
});
