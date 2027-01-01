import { readFile } from "node:fs/promises";

import type { StorageCleaner } from "@trailstep/authoring";
import { describe, expect, it } from "vitest";
import { worktreesCleaner } from "../index.js";

describe("storage cleaner manifest target", () => {
  it("declares trailstep.cleaners.worktrees pointing at ./dist/index.js#worktreesCleaner", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ) as {
      trailstep?: {
        cleaners?: Record<string, string>;
      };
    };
    const target = packageJson.trailstep?.cleaners?.worktrees;
    expect(typeof target).toBe("string");
    if (typeof target !== "string") {
      throw new Error("trailstep.cleaners.worktrees must be declared.");
    }
    const separator = target.indexOf("#");
    expect(separator).toBeGreaterThan(0);
    expect(target.slice(0, separator)).toBe("./dist/index.js");
    expect(target.slice(separator + 1)).toBe("worktreesCleaner");
  });

  it("exports worktreesCleaner as a cleaner function from the package entry", async () => {
    expect(typeof worktreesCleaner).toBe("function");
    const cleaner: StorageCleaner = worktreesCleaner;
    expect(typeof cleaner).toBe("function");
  });

  it("re-exports worktreesCleaner with a real export statement from src/index.ts", async () => {
    const indexSource = await readFile(new URL("../index.ts", import.meta.url), "utf8");
    expect(indexSource).toContain(
      'export { worktreesCleaner } from "./storage-cleaner/storage-cleaner.js";',
    );
    expect(indexSource).not.toContain("runGit");
    expect(indexSource).not.toContain("GitResult");
  });
});
