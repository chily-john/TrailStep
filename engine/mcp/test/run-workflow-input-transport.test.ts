import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { runWorkflowTool } from "../src/tools/run_workflow.js";

// Transport-level tests for the run_workflow tool: the workflow input is staged
// to a private temp file and passed as `--input-file`, so it never enters argv
// and the platform's per-argument ceiling (MAX_ARG_STRLEN, 131 072 bytes on
// Linux, which made spawn throw E2BIG synchronously) cannot limit it. No real
// CLI is spawned: each stub records what the child received and materializes a
// run directory so the bounded start verification can succeed.

const tempRoots: string[] = [];

async function projectDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

afterAll(async () => {
  for (const root of tempRoots) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** Stub CLI: records argv + the --input-file contents, then materializes a run. */
function stubSource(): string {
  return `import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const inputFileIndex = argv.indexOf("--input-file");
const inputPath = inputFileIndex === -1 ? undefined : argv[inputFileIndex + 1];
const inputText = inputPath === undefined ? undefined : readFileSync(inputPath, "utf8");
appendFileSync(
  process.env.MCP_TEST_ARGV_LOG,
  JSON.stringify({
    argv,
    inputText,
    mode: inputPath === undefined ? undefined : statSync(inputPath).mode & 0o777,
  }) + "\\n",
);

const configuredRoot = process.env.TRAILSTEP_RUNS_ROOT;
const runsRoot = configuredRoot
  ? resolve(process.cwd(), configuredRoot)
  : join(process.cwd(), ".trailstep", "runs");
const runName = argv[1];
const runDir = join(runsRoot, runName);
mkdirSync(runDir, { recursive: true });
writeFileSync(
  join(runDir, "events.jsonl"),
  JSON.stringify({
    id: "evt-stub-started",
    runId: runName,
    workflowId: "review",
    type: "workflow.started",
    timestamp: new Date().toISOString(),
    schemaVersion: "v0",
    payload: { input: {} },
  }) + "\\n",
  "utf8",
);
`;
}

/* Input-transport cases spawn the real CLI; the explicit 30s opt-ins cover
 * child-process startup over the shared 10s default. */
describe("run_workflow input transport (--input-file)", () => {
  it("delivers a >200 KB non-ASCII input byte-identically and removes the staged file", async () => {
    const root = await projectDir("trailstep-mcp-input-large-");
    const stub = join(root, "stub-cli.mjs");
    const argvLog = join(root, "spawned.jsonl");
    await writeFile(stub, stubSource(), "utf8");

    const marker = "é中🎉";
    const input = {
      task: "large-input",
      text: marker.repeat(30_000),
      nested: { note: "non-ASCII: ñ—✓" },
    };
    const serialized = JSON.stringify(input);
    expect(Buffer.byteLength(serialized, "utf8")).toBeGreaterThan(200_000);

    const result = await runWorkflowTool({
      workflowRef: "./flows/large.mjs",
      input,
      cwd: root,
      cliEntry: stub,
      env: { MCP_TEST_ARGV_LOG: argvLog },
      verifyStartTimeoutMs: 15_000,
      now: () => new Date("2026-01-02T03:04:05.678Z"),
      randomSuffix: () => "11223344",
    });

    expect(result.status).toBe("started");
    if (result.status !== "started") {
      throw new Error(`expected started, got failed: ${result.error.message}`);
    }
    expect(result.runId).toBe("large-20260102-030405-11223344");

    const record = JSON.parse((await readFile(argvLog, "utf8")).trim()) as {
      argv: string[];
      inputText: string;
      mode?: number;
    };

    // The child read the staged file byte-for-byte: same JSON string, including
    // every multi-byte character.
    expect(record.inputText).toBe(serialized);

    // The payload travels by file, not by argv, and the wrapper uses the CLI
    // machine JSON contract.
    expect(record.argv[2]).toBe("--input-file");
    expect(record.argv).toContain("--json");
    const stagedPath = record.argv[3];
    expect(stagedPath).toBeDefined();
    if (stagedPath === undefined) {
      throw new Error("expected --input-file to carry a path");
    }
    expect(isAbsolute(stagedPath)).toBe(true);
    expect(stagedPath.startsWith(root)).toBe(false);
    expect(record.argv).not.toContain(serialized);
    for (const arg of record.argv) {
      expect(arg).not.toContain(marker);
    }
    expect(record.argv.join("").length).toBeLessThan(10_000);
    if (process.platform !== "win32") {
      // Restrictive permissions: the input can contain project material.
      expect(record.mode).toBe(0o600);
    }

    // Removed once the run materialized (the CLI reads it before creating the
    // run directory).
    expect(existsSync(stagedPath)).toBe(false);
    expect(existsSync(dirname(stagedPath))).toBe(false);
  }, 30_000);

  it("removes the staged input file when the child exits before the run materializes", async () => {
    const root = await projectDir("trailstep-mcp-input-failed-");
    const stub = join(root, "fail-cli.mjs");
    const pathLog = join(root, "input-path.txt");
    await writeFile(
      stub,
      `import { writeFileSync } from "node:fs";
const index = process.argv.indexOf("--input-file");
writeFileSync(process.env.MCP_TEST_INPUT_PATH_LOG, process.argv[index + 1], "utf8");
process.exit(7);
`,
      "utf8",
    );

    const result = await runWorkflowTool({
      workflowRef: "./flows/fail.mjs",
      input: { ok: false },
      cwd: root,
      cliEntry: stub,
      env: { MCP_TEST_INPUT_PATH_LOG: pathLog },
      verifyStartTimeoutMs: 15_000,
    });

    expect(result.status).toBe("failed");
    if (result.status !== "failed") {
      throw new Error("expected failed, got started");
    }
    expect(result.error.code).toBe("cli_exited_early");
    expect(result.error.message).toMatch(/exited with code 7/u);

    const stagedPath = (await readFile(pathLog, "utf8")).trim();
    expect(stagedPath).not.toBe("");
    expect(existsSync(stagedPath)).toBe(false);
    expect(existsSync(dirname(stagedPath))).toBe(false);
  }, 30_000);

  it("returns the structured failed report when spawn throws synchronously", async () => {
    const root = await projectDir("trailstep-mcp-input-sync-throw-");
    const stub = join(root, "stub-cli.mjs");
    await writeFile(stub, "// never executed: the spawn itself throws\n", "utf8");

    // A NUL byte makes Node's spawn() throw synchronously
    // (ERR_INVALID_ARG_VALUE) after the temp input file was staged, the same
    // way E2BIG used to throw before the listener/existing failure path.
    const result = await runWorkflowTool({
      workflowRef: "./flows/demo\0.mjs",
      input: { ok: true },
      cwd: root,
      cliEntry: stub,
    });

    expect(result.status).toBe("failed");
    if (result.status !== "failed") {
      throw new Error("expected failed, got started");
    }
    expect(result.error.code).toBe("spawn_failed");
    expect(result.error.details).toEqual({ errno: "ERR_INVALID_ARG_VALUE" });
    expect(result.error.message).toContain("failed to spawn the background run");
    expect(result.error.message).toContain("null bytes");
    // No run was ever started, so no identity is invented.
    expect(result).not.toHaveProperty("runId");
    expect(result).not.toHaveProperty("runDir");
  });
});
