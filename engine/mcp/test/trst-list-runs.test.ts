import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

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
});
