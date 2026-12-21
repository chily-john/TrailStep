import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";
import { MCP_TOOL_NAMES } from "../src/tools/tools.js";

const expectedTools = [
  "trst_list_workflows",
  "trst_describe_workflow",
  "trst_run_workflow",
  "trst_watch",
  "trst_answer",
  "trst_resume",
];

async function connectedClient(projectDir: string): Promise<Client> {
  const server = createServer({ projectDir, homeDir: tmpProject("mcp-surface-home-") });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mcp-surface-test", version: "0.0.0" });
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

describe("fixed six-tool MCP surface", () => {
  it("lists exactly the six static tools regardless of workflow count or legacy artifacts/config", async () => {
    const projectDir = tmpProject("mcp-six-surface-");
    // Legacy per-workflow artifacts and the retired config key are ignored.
    const legacyDir = path.join(projectDir, ".trailstep", "mcp");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      path.join(legacyDir, "trst_demo.json"),
      JSON.stringify({ schemaVersion: "1.0.0", name: "trst_demo", generatedBy: "trailstep" }),
      "utf8",
    );
    writeFileSync(
      path.join(projectDir, ".trailstep", "config.json"),
      JSON.stringify({
        version: 1,
        mcp: { perWorkflowTools: false },
        workflows: { project: { demo: "./demo.mjs" } },
      }),
      "utf8",
    );
    await writeFile(
      path.join(projectDir, "demo.mjs"),
      'export const demo = { id: "demo", description: "Demo.", start: (input) => input };\n',
      "utf8",
    );

    const client = await connectedClient(projectDir);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(expectedTools);
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
        Object.values(MCP_TOOL_NAMES).sort(),
      );
      expect(listed.tools.map((tool) => tool.name)).not.toContain("trst_list");
      expect(listed.tools.map((tool) => tool.name)).not.toContain("trst_demo");
      for (const tool of listed.tools) {
        expect(tool.outputSchema).toBeDefined();
      }
    } finally {
      await client.close();
    }
  });

  it("reflects workflow add/remove on the next discovery call without re-handshake", async () => {
    const projectDir = tmpProject("mcp-discover-live-");
    await mkdir(path.join(projectDir, ".git"), { recursive: true });
    await mkdir(path.join(projectDir, ".trailstep"), { recursive: true });
    await writeFile(
      path.join(projectDir, ".trailstep", "config.json"),
      JSON.stringify({ version: 1, workflows: { project: { alpha: "./alpha.mjs" } } }),
      "utf8",
    );
    await writeFile(
      path.join(projectDir, "alpha.mjs"),
      'export const alpha = { id: "alpha", description: "Alpha.", start: (input) => input };\n',
      "utf8",
    );

    const client = await connectedClient(projectDir);
    try {
      const first = await client.callTool({ name: "trst_list_workflows", arguments: {} });
      expect(first.isError).not.toBe(true);
      const firstPayload = JSON.parse(firstText(first)) as {
        workflows: { ref: string; hasInputs: boolean }[];
        nextCursor: null;
      };
      expect(firstPayload.workflows).toEqual([
        { ref: "project/alpha", name: "alpha", description: "Alpha.", hasInputs: false },
      ]);
      if ("structuredContent" in first) {
        expect(first.structuredContent).toEqual(firstPayload);
      }

      // Add a workflow registration after the handshake; the same server and
      // client session sees it on the next discovery call.
      await writeFile(
        path.join(projectDir, "beta.mjs"),
        'export const beta = { id: "beta", description: "Beta.", start: (input) => input };\n',
        "utf8",
      );
      await writeFile(
        path.join(projectDir, ".trailstep", "config.json"),
        JSON.stringify({
          version: 1,
          workflows: { project: { alpha: "./alpha.mjs", beta: "./beta.mjs" } },
        }),
        "utf8",
      );
      const second = await client.callTool({
        name: "trst_list_workflows",
        arguments: { query: "beta" },
      });
      const secondPayload = JSON.parse(firstText(second)) as { workflows: { ref: string }[] };
      expect(secondPayload.workflows.map((entry) => entry.ref)).toEqual(["project/beta"]);

      // Remove alpha; the tool list is still the static six and discovery no longer returns it.
      await writeFile(
        path.join(projectDir, ".trailstep", "config.json"),
        JSON.stringify({ version: 1, workflows: { project: { beta: "./beta.mjs" } } }),
        "utf8",
      );
      const listedAgain = await client.listTools();
      expect(listedAgain.tools.map((tool) => tool.name)).toEqual(expectedTools);
      const third = await client.callTool({ name: "trst_list_workflows", arguments: {} });
      const thirdPayload = JSON.parse(firstText(third)) as { workflows: { ref: string }[] };
      expect(thirdPayload.workflows.map((entry) => entry.ref)).toEqual(["project/beta"]);
    } finally {
      await client.close();
    }
  }, 30_000);
});
