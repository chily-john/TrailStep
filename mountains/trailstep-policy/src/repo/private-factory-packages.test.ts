import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findRepoRoot, workspacePackageDirectories } from "./root.js";

const repoRoot = findRepoRoot();

function privatePolicyPackages(): string[] {
  return workspacePackageDirectories(repoRoot).filter((directory) => {
    const manifest = JSON.parse(
      readFileSync(join(repoRoot, directory, "package.json"), "utf8"),
    ) as { name?: string };
    return manifest.name === "@mountains/trailstep-policy";
  });
}

describe("TrailStep policy pack", () => {
  it("stays private", () => {
    const directories = privatePolicyPackages();
    expect(directories.length).toBeGreaterThan(0);
    for (const directory of directories) {
      const manifest = JSON.parse(
        readFileSync(join(repoRoot, directory, "package.json"), "utf8"),
      ) as { private?: boolean };
      expect(manifest.private, `${directory}/package.json must stay private`).toBe(true);
    }
  });
});
