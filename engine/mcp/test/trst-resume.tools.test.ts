import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { trstResume } from "../src/tools/run_control.js";
import { ToolReportError } from "../src/tools/tool_result.js";

// Thin-wrapper contract tests: trst_resume spawns the CLI `continue <run>
// --background --machine-json` contract and forwards its payload/error envelope.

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

async function writeStubCli(dir: string, body: string): Promise<string> {
  const path = join(dir, "stub-cli.mjs");
  await writeFile(path, body, "utf8");
  return path;
}

describe("trst_resume thin CLI wrapper", () => {
  it("spawns CLI continue --background --machine-json and returns its payload", async () => {
    const dir = await tempRoot("trst-resume-wrapper-");
    const argvLog = join(dir, "argv.json");
    const stub = await writeStubCli(
      dir,
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.MCP_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ resumed: true, runDir: "/tmp/run-1", status: "running", background: true }) + "\\n");`,
    );

    const result = await trstResume({
      runId: "run-1",
      cwd: dir,
      cliEntry: stub,
      env: { MCP_ARGV_LOG: argvLog },
    });

    expect(result).toEqual({
      resumed: true,
      runDir: "/tmp/run-1",
      status: "running",
      background: true,
    });
    expect(JSON.parse(await readFile(argvLog, "utf8"))).toEqual([
      "continue",
      "run-1",
      "--background",
      "--machine-json",
    ]);
  });

  it("forwards the blocked status reported by the CLI", async () => {
    const dir = await tempRoot("trst-resume-wrapper-blocked-");
    const stub = await writeStubCli(
      dir,
      `process.stdout.write(JSON.stringify({ resumed: true, runDir: "/tmp/run-1", status: "blocked" }) + "\\n");`,
    );

    const result = await trstResume({ runId: "run-1", cwd: dir, cliEntry: stub });

    expect(result).toEqual({ resumed: true, runDir: "/tmp/run-1", status: "blocked" });
  });

  it("maps a CLI failure envelope to a structured tool error", async () => {
    const dir = await tempRoot("trst-resume-wrapper-fail-");
    const stub = await writeStubCli(
      dir,
      `process.stderr.write(JSON.stringify({ error: { code: "run_not_found", message: "Run not found", details: { runId: "nope" } } }) + "\\n");
process.exit(1);`,
    );

    await expect(trstResume({ runId: "nope", cwd: dir, cliEntry: stub })).rejects.toMatchObject({
      payload: {
        error: { code: "run_not_found", message: "Run not found", details: { runId: "nope" } },
      },
    });
  });

  it("returns an actionable structured error when the CLI entry is missing", async () => {
    const dir = await tempRoot("trst-resume-wrapper-missing-");
    await expect(
      trstResume({ runId: "run-1", cwd: dir, cliEntry: join(dir, "missing", "index.js") }),
    ).rejects.toMatchObject({
      payload: { error: { code: "cli_entry_not_found" } },
    });
  });

  it("uses the built CLI for an unresolved run and surfaces its run_not_found envelope", async () => {
    const dir = await tempRoot("trst-resume-wrapper-real-");
    const cliEntry = join(import.meta.dirname, "../../cli/dist/index.js");
    let failure: unknown;
    try {
      await trstResume({ runId: "no-such-run", cwd: dir, cliEntry });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ToolReportError);
    const payload = (failure as ToolReportError).payload as {
      error: { code: string; message: string };
    };
    expect(payload.error.code).toBe("run_not_found");
    expect(payload.error.message).toContain("no-such-run");
  });
});
