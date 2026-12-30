import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runSpawnedCli, SpawnedCliError } from "./index.js";
import { tmpDir } from "./sandbox.js";

async function fixtureScript(prefix: string, source: string): Promise<string> {
  const path = join(tmpDir(prefix), "cli.mjs");
  await writeFile(path, source, "utf8");
  return path;
}

describe("runSpawnedCli", () => {
  it("captures exit code, signal absence, and both streams", async () => {
    const cliEntry = await fixtureScript(
      "trailtest-run-cli-exit-",
      'process.stdout.write("ok-out"); process.stderr.write("ok-err"); process.exit(3);\n',
    );

    const result = await runSpawnedCli({ cliEntry, args: [], cwd: tmpDir("run-cli-cwd-") });

    expect(result.code).toBe(3);
    expect(result.signal).toBeUndefined();
    expect(result.stdout).toBe("ok-out");
    expect(result.stderr).toBe("ok-err");
    expect(result.json).toBeUndefined();
  });

  it("parses JSON stdout when requested and rejects invalid JSON", async () => {
    const valid = await fixtureScript(
      "trailtest-run-cli-json-",
      "process.stdout.write(JSON.stringify({ ok: true, count: 2 }));\n",
    );
    const invalid = await fixtureScript(
      "trailtest-run-cli-bad-json-",
      'process.stdout.write("{");\n',
    );

    const parsed = await runSpawnedCli({
      cliEntry: valid,
      args: [],
      cwd: tmpDir("run-cli-json-cwd-"),
      json: true,
    });
    expect(parsed.json).toEqual({ ok: true, count: 2 });

    await expect(
      runSpawnedCli({
        cliEntry: invalid,
        args: [],
        cwd: tmpDir("run-cli-bad-json-cwd-"),
        json: true,
      }),
    ).rejects.toMatchObject({ name: "SpawnedCliError", reason: "invalid_json", stdout: "{" });
  });

  it("times out a hanging CLI and kills its process tree", async () => {
    const cliEntry = await fixtureScript(
      "trailtest-run-cli-timeout-",
      'setTimeout(() => process.stdout.write("late"), 30_000);\n',
    );
    const startedAt = Date.now();

    await expect(
      runSpawnedCli({
        cliEntry,
        args: [],
        cwd: tmpDir("run-cli-timeout-cwd-"),
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ name: "SpawnedCliError", reason: "timeout" });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it("rejects with spawn_failed when the child cannot start", async () => {
    const cliEntry = await fixtureScript("trailtest-run-cli-spawn-", "process.exit(0);\n");

    await expect(
      runSpawnedCli({
        cliEntry,
        args: [],
        cwd: join(tmpDir("run-cli-missing-cwd-"), "missing"),
      }),
    ).rejects.toMatchObject({ name: "SpawnedCliError", reason: "spawn_failed" });
    await expect(
      runSpawnedCli({
        cliEntry,
        args: [],
        cwd: join(tmpDir("run-cli-missing-cwd-"), "missing"),
      }),
    ).rejects.toBeInstanceOf(SpawnedCliError);
  });

  it("bounds captured output for chatty children", async () => {
    const cliEntry = await fixtureScript(
      "trailtest-run-cli-output-",
      'process.stdout.write("x".repeat(400_000));\n',
    );

    const result = await runSpawnedCli({
      cliEntry,
      args: [],
      cwd: tmpDir("run-cli-output-cwd-"),
    });

    expect(result.code).toBe(0);
    expect(result.stdout.length).toBeLessThan(250_000);
    expect(result.stdout).toContain("[truncated]");
  });
});
