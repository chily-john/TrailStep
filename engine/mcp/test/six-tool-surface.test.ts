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
  "trst_list_runs",
  "trst_watch",
  "trst_answer",
  "trst_resume",
];

async function connectedClient(
  projectDir: string,
  homeDir: string = tmpProject("mcp-surface-home-"),
): Promise<Client> {
  const server = createServer({ projectDir, homeDir });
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

describe("fixed seven-tool MCP surface", () => {
  it("lists exactly the seven static tools regardless of workflow count or legacy artifacts/config", async () => {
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
      // Unconditional parity: dropping structuredContent must fail this test.
      expect(first.structuredContent).toBeDefined();
      expect(first.structuredContent).toEqual(firstPayload);
      expect(first.structuredContent).toEqual(JSON.parse(firstText(first)));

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

      // Remove alpha; the tool list is still the static seven and discovery no longer returns it.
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

  it("returns structuredContent equal to text JSON for describe success and an error envelope with no structuredContent", async () => {
    const projectDir = tmpProject("mcp-describe-parity-");
    await mkdir(path.join(projectDir, ".git"), { recursive: true });
    await mkdir(path.join(projectDir, "workflows"), { recursive: true });
    await writeFile(
      path.join(projectDir, "workflows", "alpha.mjs"),
      'export const alpha = { id: "alpha", description: "Alpha.", start: (input) => input };\n',
      "utf8",
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_describe_workflow",
        arguments: { ref: "./workflows/alpha.mjs" },
      });
      expect(call.isError).not.toBe(true);
      const payload = JSON.parse(firstText(call)) as {
        ref: string;
        name: string;
        description: string;
        hasInputs: boolean;
      };
      expect(payload).toMatchObject({
        name: "alpha",
        description: "Alpha.",
        hasInputs: false,
      });
      expect(call.structuredContent).toBeDefined();
      expect(call.structuredContent).toEqual(payload);
      expect(JSON.parse(firstText(call))).toEqual(call.structuredContent);

      const missing = await client.callTool({
        name: "trst_describe_workflow",
        arguments: { ref: "project/missing" },
      });
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent).toBeUndefined();
      const missingPayload = JSON.parse(firstText(missing)) as {
        error: { code: string };
      };
      expect(missingPayload.error.code).toBe("workflow_not_found");
    } finally {
      await client.close();
    }
  }, 30_000);

  it("returns structuredContent equal to text JSON for answer success and no structuredContent on failure", async () => {
    const projectDir = tmpProject("mcp-answer-parity-");
    const runDir = path.join(projectDir, ".trailstep", "runs", "answer-run");
    mkdirSync(path.join(runDir, "waits"), { recursive: true });
    const now = new Date(0).toISOString();
    writeFileSync(
      path.join(runDir, "events.jsonl"),
      `${[
        JSON.stringify({
          id: "evt-start",
          runId: "answer-run",
          workflowId: "wf",
          type: "workflow.started",
          timestamp: now,
          schemaVersion: "v0",
          payload: {},
        }),
        JSON.stringify({
          id: "evt-wait",
          runId: "answer-run",
          workflowId: "wf",
          stepId: "ask",
          type: "wait.started",
          timestamp: now,
          schemaVersion: "v0",
          payload: {
            waitId: "approval",
            kind: "input",
            message: "Approve?",
            artifactPaths: {
              requestFile: "waits/approval.request.json",
              answerFile: "waits/approval.answer.json",
            },
          },
        }),
      ].join("\n")}\n`,
      "utf8",
    );
    writeFileSync(
      path.join(runDir, "waits", "approval.request.json"),
      `${JSON.stringify({ outputSchema: { type: "object" } })}\n`,
      "utf8",
    );
    const client = await connectedClient(projectDir);
    try {
      const call = await client.callTool({
        name: "trst_answer",
        arguments: { runId: "answer-run", waitId: "approval", answer: { approved: true } },
      });
      expect(call.isError).not.toBe(true);
      const payload = JSON.parse(firstText(call)) as {
        persisted: boolean;
        waitId: string;
      };
      expect(payload).toMatchObject({ persisted: true, waitId: "approval" });
      expect(call.structuredContent).toBeDefined();
      expect(call.structuredContent).toEqual(payload);
      expect(JSON.parse(firstText(call))).toEqual(call.structuredContent);

      const missing = await client.callTool({
        name: "trst_answer",
        arguments: { runId: "no-such-run", waitId: "approval", answer: { approved: true } },
      });
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent).toBeUndefined();
      const missingPayload = JSON.parse(firstText(missing)) as {
        error: { code: string };
      };
      expect(missingPayload.error.code).toBe("run_not_found");
    } finally {
      await client.close();
    }
  }, 30_000);

  it("returns structuredContent equal to text JSON for resume success and no structuredContent on failure", async () => {
    const projectDir = tmpProject("mcp-resume-parity-");
    const stub = path.join(projectDir, "stub-cli.mjs");
    writeFileSync(
      stub,
      'process.stdout.write(JSON.stringify({ resumed: true, runDir: "/tmp/run-1", status: "running", background: true }) + "\\n");\n',
      "utf8",
    );
    const savedCliEntry = process.env.TRAILSTEP_CLI_ENTRY;
    process.env.TRAILSTEP_CLI_ENTRY = stub;
    try {
      const client = await connectedClient(projectDir);
      try {
        const call = await client.callTool({
          name: "trst_resume",
          arguments: { runId: "run-1" },
        });
        expect(call.isError).not.toBe(true);
        const payload = JSON.parse(firstText(call)) as {
          resumed: boolean;
          runDir: string;
          status: string;
          background: boolean;
        };
        expect(payload).toEqual({
          resumed: true,
          runDir: "/tmp/run-1",
          status: "running",
          background: true,
        });
        expect(call.structuredContent).toBeDefined();
        expect(call.structuredContent).toEqual(payload);
        expect(JSON.parse(firstText(call))).toEqual(call.structuredContent);
      } finally {
        await client.close();
      }
    } finally {
      if (savedCliEntry === undefined) {
        delete process.env.TRAILSTEP_CLI_ENTRY;
      } else {
        process.env.TRAILSTEP_CLI_ENTRY = savedCliEntry;
      }
    }
  }, 30_000);

  it("wires homeDir into spawned CLI global workflow discovery", async () => {
    const projectDir = tmpProject("mcp-home-wire-project-");
    const homeDir = tmpProject("mcp-home-wire-home-");
    await mkdir(path.join(projectDir, ".git"), { recursive: true });
    await mkdir(path.join(homeDir, ".trailstep", "workflows"), { recursive: true });
    await writeFile(
      path.join(homeDir, ".trailstep", "workflows", "demo.mjs"),
      'export const demo = { id: "demo", description: "Global demo.", start: (input) => input };\n',
      "utf8",
    );
    await writeFile(
      path.join(homeDir, ".trailstep", "config.json"),
      JSON.stringify({
        version: 1,
        workflows: { global: { demo: "~/.trailstep/workflows/demo.mjs" } },
      }),
      "utf8",
    );
    const client = await connectedClient(projectDir, homeDir);
    try {
      const call = await client.callTool({ name: "trst_list_workflows", arguments: {} });
      expect(call.isError).not.toBe(true);
      const payload = JSON.parse(firstText(call)) as {
        workflows: { ref: string; name: string; description: string }[];
      };
      expect(payload.workflows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ref: "global/demo",
            name: "demo",
            description: "Global demo.",
          }),
        ]),
      );
      expect(call.structuredContent).toEqual(payload);
    } finally {
      await client.close();
    }
  }, 30_000);
});
