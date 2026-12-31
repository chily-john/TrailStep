import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";
import { MCP_TOOL_NAMES } from "../src/tools/tool_definitions.js";
import { trstListRuns } from "../src/tools/trst_watch.js";

const tempRoots: string[] = [];

async function tempRoot(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterAll(async () => {
  for (const dir of tempRoots) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("trst_list_runs thin CLI wrapper", () => {
  it("spawns trailstep ps --json and returns its fleet snapshot", async () => {
    const dir = await tempRoot("trst-list-runs-wrapper-");
    const argvLog = join(dir, "argv.json");
    const stub = join(dir, "stub-cli.mjs");
    await writeFile(
      stub,
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ generatedAt: "2026-12-31T12:00:00.000Z", counts: { total: 1, active: 1, waiting: 0, attention: 0, terminal: 0 }, runs: [{ runId: "run-a", runDir: "/tmp/run-a", state: "active", attention: false, branchCount: 0, branches: [], waits: [] }] }) + "\\n");`,
      "utf8",
    );

    const payload = await trstListRuns({
      cwd: dir,
      cliEntry: stub,
      env: { MCP_ARGV_LOG: argvLog },
    });
    expect(payload).toMatchObject({
      generatedAt: "2026-12-31T12:00:00.000Z",
      counts: { total: 1, active: 1, waiting: 0, attention: 0, terminal: 0 },
      runs: [{ runId: "run-a", state: "active", attention: false }],
    });
    expect(JSON.parse(await readFile(argvLog, "utf8"))).toEqual(["ps", "--json"]);
  });

  it("forwards all: true as --all", async () => {
    const dir = await tempRoot("trst-list-runs-all-");
    const argvLog = join(dir, "argv.json");
    const stub = join(dir, "stub-cli.mjs");
    await writeFile(
      stub,
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ generatedAt: "2026-12-31T12:00:00.000Z", counts: { total: 0, active: 0, waiting: 0, attention: 0, terminal: 0 }, runs: [] }) + "\\n");`,
      "utf8",
    );

    await trstListRuns({
      all: true,
      cwd: dir,
      cliEntry: stub,
      env: { MCP_ARGV_LOG: argvLog },
    });
    expect(JSON.parse(await readFile(argvLog, "utf8"))).toEqual(["ps", "--json", "--all"]);
  });

  it("is dispatched by the MCP server (seven tools listed, trst_list_runs calls ps --json)", async () => {
    const dir = await tempRoot("trst-list-runs-server-");
    const argvLog = join(dir, "argv.json");
    const stub = join(dir, "stub-cli.mjs");
    const payload = {
      generatedAt: "2026-12-31T12:00:00.000Z",
      counts: { total: 1, active: 1, waiting: 0, attention: 0, terminal: 0 },
      runs: [
        {
          runId: "run-a",
          runDir: "/tmp/run-a",
          state: "active",
          attention: false,
          branchCount: 0,
          branches: [],
          waits: [],
        },
      ],
    };
    await writeFile(
      stub,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(${JSON.stringify(JSON.stringify(payload))} + "\\n");`,
      "utf8",
    );

    const previousEntry = process.env.TRAILSTEP_CLI_ENTRY;
    process.env.TRAILSTEP_CLI_ENTRY = stub;
    const server = createServer({ projectDir: dir, homeDir: dir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "trst-list-runs-server-test", version: "0.0.0" });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const listed = await client.listTools();
      expect(listed.tools).toHaveLength(7);
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        MCP_TOOL_NAMES.listWorkflows,
        MCP_TOOL_NAMES.describeWorkflow,
        MCP_TOOL_NAMES.runWorkflow,
        MCP_TOOL_NAMES.listRuns,
        MCP_TOOL_NAMES.watch,
        MCP_TOOL_NAMES.answer,
        MCP_TOOL_NAMES.resume,
      ]);
      const listRunsTool = listed.tools.find((tool) => tool.name === MCP_TOOL_NAMES.listRuns);
      const listRunsSchema = listRunsTool?.outputSchema as
        | {
            readonly properties?: {
              readonly runs?: {
                readonly items?: {
                  readonly properties?: {
                    readonly failure?: { readonly properties?: Record<string, unknown> };
                    readonly branches?: {
                      readonly items?: {
                        readonly properties?: {
                          readonly failure?: { readonly properties?: Record<string, unknown> };
                        };
                      };
                    };
                  };
                };
              };
            };
          }
        | undefined;
      const schemaFields = listRunsSchema?.properties?.runs?.items?.properties;
      expect(schemaFields?.failure?.properties).toMatchObject({
        code: expect.any(Object),
        message: expect.any(Object),
        details: expect.any(Object),
        retryable: expect.any(Object),
        stepId: expect.any(Object),
      });
      expect(schemaFields?.branches?.items?.properties?.failure?.properties).toMatchObject({
        code: expect.any(Object),
        message: expect.any(Object),
        details: expect.any(Object),
        retryable: expect.any(Object),
      });

      const call = await client.callTool({
        name: MCP_TOOL_NAMES.listRuns,
        arguments: { all: true },
      });
      expect(call.isError).not.toBe(true);
      expect(call.structuredContent).toEqual(payload);
      const first = (call.content as readonly { readonly text?: string }[])[0];
      expect(JSON.parse(first?.text ?? "null")).toEqual(payload);
      expect(JSON.parse(await readFile(argvLog, "utf8"))).toEqual(["ps", "--json", "--all"]);
    } finally {
      await client.close();
      if (previousEntry === undefined) {
        delete process.env.TRAILSTEP_CLI_ENTRY;
      } else {
        process.env.TRAILSTEP_CLI_ENTRY = previousEntry;
      }
    }
  });
});
