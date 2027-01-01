import { existsSync } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, describe, expect, it } from "vitest";
import { tmpProject } from "../../../../test-support/isolated.js";

// Verification: `trailstep mcp --project <dir>` runs the MCP server in the CLI
// process itself (foreground stdio), stays alive across requests, completes the
// MCP handshake, and surfaces tool errors as MCP error results.

const cliEntry = pathToFileURL(join(import.meta.dirname, "..", "..", "..", "..", "index.ts")).href;
const tsxLoader = pathToFileURL(
  join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "..",
    "..",
    "node_modules",
    "tsx",
    "dist",
    "loader.mjs",
  ),
).href;
const tmpRoot = tmpProject("trailstep-mcp-tests-");

// The CLI bin auto-run guard fires only for the built index.js entry, so the
// test drives main() through a tiny wrapper module (run via tsx) that mimics
// `trailstep mcp --project <dir>`.
async function writeMcpEntry(argv: readonly string[]): Promise<string> {
  await mkdir(tmpRoot, { recursive: true });
  const entryPath = resolve(
    tmpRoot,
    `mcp-entry-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
  );
  await writeFile(
    entryPath,
    `import { main } from ${JSON.stringify(cliEntry)};\n` +
      `process.exitCode = await main({ argv: ${JSON.stringify(argv)} });\n`,
  );
  return entryPath;
}

// The CLI bin auto-run guard fires only for the built index.js entry, so the
// test drives main() through a tiny wrapper module (run via tsx) that mimics
// `trailstep mcp --project <dir>`.
//
// TRAILSTEP_CLI_ENTRY points the server's run_workflow spawn at a stub CLI
// entry that materializes the run directory: the real entry cannot start a
// `demo` workflow, and without a materialized run the tool reports
// status "failed" (isError) instead of "started" — see
// engine/mcp/src/tools/run_workflow.ts start verification. The stub makes
// the dispatch assertion deterministic on every platform (win32 refuses the
// PATH fallback outright).
async function writeStubCliEntry(): Promise<string> {
  await mkdir(tmpRoot, { recursive: true });
  const stubPath = resolve(
    tmpRoot,
    `stub-cli-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
  );
  await writeFile(
    stubPath,
    'import { mkdirSync, writeFileSync } from "node:fs";\n' +
      'import { join } from "node:path";\n' +
      'const runsRoot = join(process.cwd(), ".trailstep", "runs");\n' +
      "const runName = process.argv[3];\n" +
      "mkdirSync(join(runsRoot, runName), { recursive: true });\n" +
      'writeFileSync(join(runsRoot, runName, "events.jsonl"), JSON.stringify({ type: "workflow.started", runId: runName }) + String.fromCharCode(10));\n',
  );
  return stubPath;
}

interface SpawnMcpOptions {
  readonly homeDir?: string;
  readonly env?: Record<string, string>;
  readonly cwd?: string;
  readonly argv?: readonly string[];
}

interface SpawnedMcpServer {
  readonly client: Client;
  readonly pid: number | null;
}

async function spawnMcpServer(
  projectDir: string,
  options: SpawnMcpOptions = {},
): Promise<SpawnedMcpServer> {
  const entryPath = await writeMcpEntry(options.argv ?? ["mcp", "--project", projectDir]);
  const stubCliEntry = await writeStubCliEntry();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", tsxLoader, entryPath],
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: {
      TRAILSTEP_CLI_ENTRY: stubCliEntry,
      ...(options.homeDir === undefined
        ? {}
        : { HOME: options.homeDir, USERPROFILE: options.homeDir }),
      ...(options.env ?? {}),
    },
  });
  const client = new Client({ name: "trailstep-mcp-test", version: "0.0.0" });
  await client.connect(transport);
  return { client, pid: transport.pid };
}

async function spawnMcpClient(projectDir: string, options: SpawnMcpOptions = {}): Promise<Client> {
  return (await spawnMcpServer(projectDir, options)).client;
}

afterAll(async () => {
  // On Windows the spawned stdio server handles release briefly after
  // client.close(); rm retries cover that EBUSY window without a fixed sleep.
  await rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/* These cases spawn the real MCP stdio server; explicit 30s opt-ins cover
 * child-process startup over the shared 10s default. */
describe("mcp command (foreground stdio server)", () => {
  it("completes handshake, stays alive, and serves tools", async () => {
    const projectDir = resolve(tmpRoot, "handshake");
    await mkdir(join(projectDir, ".git"), { recursive: true });

    // Handshake (initialize) must succeed via the real MCP client.
    const { client, pid } = await spawnMcpServer(projectDir);
    if (pid === null) {
      throw new Error("spawned MCP server has no pid");
    }
    try {
      // Server stays alive across sequential round-trips: verify the actual
      // server process is still alive after the first round-trip (no quick exit).
      const tools = await client.listTools();
      const toolNames = tools.tools.map((tool) => tool.name);
      expect(() => process.kill(pid, 0)).not.toThrow();
      const toolsStillAlive = await client.listTools();
      expect(toolNames).toEqual(toolsStillAlive.tools.map((tool) => tool.name));
      expect(toolNames).toEqual([
        "trst_list_workflows",
        "trst_describe_workflow",
        "trst_run_workflow",
        "trst_list_runs",
        "trst_watch",
        "trst_answer",
        "trst_resume",
      ]);

      // Tool dispatch works end-to-end and returns structured results.
      const call = await client.callTool({
        name: "trst_run_workflow",
        arguments: { workflow: "demo" },
      });
      expect(call.isError).not.toBe(true);
      const payload = JSON.parse(
        (call.content as readonly { type: string; text: string }[])[0]?.text ?? "{}",
      ) as { runId?: unknown; status?: unknown; workflow?: unknown };
      expect(typeof payload.runId).toBe("string");
      expect(payload.status).toBe("started");
      expect(payload.workflow).toBe("demo");
    } finally {
      await client.close();
    }
  }, 30_000);

  it("prunes legacy TrailStep-owned generated tool JSON at startup and preserves foreign files", async () => {
    const projectDir = join(tmpRoot, "startup-prune");
    const homeDir = join(tmpRoot, "startup-prune-home");
    await mkdir(join(projectDir, ".trailstep", "mcp"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeFile(
      join(projectDir, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { alpha: "./alpha.mjs" } } }),
      "utf8",
    );
    await writeFile(
      join(projectDir, "alpha.mjs"),
      'export const alpha = { id: "alpha", description: "Alpha flow.", start: (input) => input };\n',
      "utf8",
    );
    const legacyOwned = join(projectDir, ".trailstep", "mcp", "trst_alpha.json");
    const foreign = join(projectDir, ".trailstep", "mcp", "trst_foreign.json");
    await writeFile(legacyOwned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");
    await writeFile(foreign, JSON.stringify({ owner: "someone" }), "utf8");

    const client = await spawnMcpClient(projectDir, { homeDir });
    try {
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      expect(tools).toEqual([
        "trst_list_workflows",
        "trst_describe_workflow",
        "trst_run_workflow",
        "trst_list_runs",
        "trst_watch",
        "trst_answer",
        "trst_resume",
      ]);
      expect(tools).not.toContain("trst_alpha");
    } finally {
      await client.close();
    }
    expect(existsSync(legacyOwned)).toBe(false);
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(join(projectDir, ".trailstep", "mcp", "trst_alpha.json"))).toBe(false);
  }, 30_000);

  it("anchors startup cleanup and server resources on the resolved project root from a nested cwd", async () => {
    const projectDir = join(tmpRoot, "nested-project");
    const nestedCwd = join(projectDir, "packages", "sub");
    await mkdir(join(projectDir, ".git"), { recursive: true });
    await mkdir(join(projectDir, ".trailstep", "mcp"), { recursive: true });
    await mkdir(nestedCwd, { recursive: true });
    const legacyOwned = join(projectDir, ".trailstep", "mcp", "trst_alpha.json");
    await writeFile(legacyOwned, JSON.stringify({ generatedBy: "trailstep" }), "utf8");

    const client = await spawnMcpClient(projectDir, { argv: ["mcp"], cwd: nestedCwd });
    try {
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      expect(tools).toHaveLength(7);
      const resource = await client.readResource({ uri: "trailstep://project" });
      const text = (resource.contents as readonly { readonly text?: string }[])[0]?.text ?? "";
      expect(JSON.parse(text)).toEqual({ projectDir: resolve(projectDir) });
    } finally {
      await client.close();
    }
    expect(existsSync(legacyOwned)).toBe(false);
    await expect(stat(join(nestedCwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);

  it("surfaces unknown-tool failures as MCP error results, not silent hangs", async () => {
    const projectDir = join(tmpRoot, "tool-error");
    await mkdir(projectDir, { recursive: true });

    const client = await spawnMcpClient(projectDir);
    try {
      const call = await client.callTool({ name: "no_such_tool", arguments: {} });
      expect(call.isError).toBe(true);
      const text = (call.content as readonly { type: string; text: string }[])[0]?.text ?? "";
      expect(text).toContain("Unknown tool");
    } finally {
      await client.close();
    }
  }, 30_000);
});
