import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { tmpDir, tmpProject, withEnv } from "../src/test-support/isolated.js";

const cliRoot = resolve(import.meta.dirname, "..");

describe("CLI isolated test helpers", () => {
  it("tmpDir creates unique directories, tmpProject links workspace packages, and withEnv restores environment", async () => {
    const first = tmpDir("trailtest-cli-isolated-");
    const second = tmpDir("trailtest-cli-isolated-");
    expect(first).not.toBe(second);
    expect(existsSync(first)).toBe(true);

    const project = tmpProject("trailtest-cli-project-");
    const scope = join(project, "node_modules", "@trailstep");
    expect(lstatSync(scope).isDirectory()).toBe(true);
    expect(lstatSync(scope).isSymbolicLink()).toBe(false);
    expect(readdirSync(scope).sort()).toEqual(["core", "mcp"]);
    expect(existsSync(join(scope, "core"))).toBe(true);

    const key = "TRAILSTEP_TEST_CLI_ISOLATED_ENV";
    await withEnv({ [key]: "before" }, async () => {
      await withEnv({ [key]: "during" }, async () => {
        expect(process.env[key]).toBe("during");
      });
      expect(process.env[key]).toBe("before");
      await expect(
        withEnv({ [key]: "rejected" }, async () => {
          throw new Error("failure");
        }),
      ).rejects.toThrow("failure");
      expect(process.env[key]).toBe("before");
    });
    expect(process.env[key]).toBeUndefined();
  });

  it("removes tmpProject dirs and setup HOME after a Vitest worker finishes", () => {
    const markerDir = mkdtempSync(join(tmpdir(), "trailtest-cli-cleanup-marker-"));
    const markerPath = join(markerDir, "paths.json");
    const env: NodeJS.ProcessEnv = { ...process.env, CLI_CLEANUP_PROBE_MARKER: markerPath };
    delete env.VITEST;
    try {
      execFileSync(
        process.execPath,
        [join(cliRoot, "scripts", "vitest-run.mjs"), "test/fixtures/cleanup-probe.test.ts"],
        { cwd: cliRoot, env, stdio: "pipe", timeout: 30_000 },
      );
      const created = JSON.parse(readFileSync(markerPath, "utf8")) as {
        readonly home: string;
        readonly project: string;
      };
      expect(created.home).toContain("trailstep-vitest-home-");
      expect(created.project).toContain("trailtest-cli-vitest-probe-");
      expect(existsSync(created.home)).toBe(false);
      expect(existsSync(created.project)).toBe(false);
    } finally {
      rmSync(markerDir, { recursive: true, force: true });
    }
  });
});
