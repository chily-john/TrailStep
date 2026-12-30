import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tmpDir, tmpProject, withEnv } from "../src/test-support/isolated.js";

describe("CLI isolated test helpers", () => {
  it("tmpDir creates unique directories, tmpProject links workspace packages, and withEnv restores environment", async () => {
    const first = tmpDir("trailtest-cli-isolated-");
    const second = tmpDir("trailtest-cli-isolated-");
    expect(first).not.toBe(second);
    expect(existsSync(first)).toBe(true);

    const project = tmpProject("trailtest-cli-project-");
    expect(existsSync(join(project, "node_modules", "@trailstep", "core"))).toBe(true);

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
});
