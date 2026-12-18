import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ArchInventoryApi } from "./arch-inventory.js";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

function readText(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function readJson(path: string): { files?: string[] } {
  return JSON.parse(readText(path)) as { files?: string[] };
}

function assertGitignorePattern(pattern: string): void {
  const gitignore = readText(".gitignore");
  assert.match(
    gitignore,
    new RegExp(`^${escapeRegExp(pattern)}$`, "mu"),
    `.gitignore must include a ${pattern} ignore pattern`,
  );
}

function assertIgnored(path: string): void {
  const result = execFileSync("git", ["check-ignore", path], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  assert.equal(result, path, `${path} must be ignored by git`);
}

function assertNotIgnored(path: string): void {
  try {
    execFileSync("git", ["check-ignore", path], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    const status = (error as { status?: number }).status;
    assert.equal(status, 1, `${path} check-ignore should exit 1 when not ignored`);
    return;
  }

  assert.fail(`${path} must remain trackable and not be ignored by git`);
}

function assertNoTrackedLocalArtifacts(): void {
  const allowedTrailstepFiles = new Set([".trailstep/.gitignore", ".trailstep/config.json"]);
  const tracked = execFileSync(
    "git",
    ["ls-files", ".trailstep", ".claude", "skills-lock", "skills-lock.json", "agent/skills"],
    { cwd: root, encoding: "utf8" },
  )
    .split(/\r?\n/u)
    .filter((path) => Boolean(path) && !allowedTrailstepFiles.has(path));

  assert.deepEqual(
    tracked,
    [],
    `Local agent/runtime artifacts must not be tracked: ${tracked.join(", ")}`,
  );
}

function assertPackageFilesExcludeLocalArtifacts(): void {
  const discovered = inventoryModule.discoverProjectRoots(root);
  const packageJsonPaths = [
    "package.json",
    ...discovered.packages
      .filter((pkg) => pkg.path !== ".")
      .map((pkg) => `${pkg.path}/package.json`),
  ];

  const localArtifactPatterns = [
    /^\.trailstep(?:\/|$)/u,
    /^\.claude(?:\/|$)/u,
    /^agent\/skills(?:\/|$)/u,
    /^skills-lock(?:\.json)?$/u,
  ];

  for (const packageJsonPath of packageJsonPaths) {
    const manifest = readJson(packageJsonPath);
    for (const fileEntry of manifest.files ?? []) {
      assert.ok(
        localArtifactPatterns.every((pattern) => !pattern.test(fileEntry)),
        `${packageJsonPath} files must not include local artifact path ${fileEntry}`,
      );
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

for (const pattern of [
  ".tmp/",
  ".trailstep/*",
  ".claude/",
  "agent/skills/",
  "skills-lock",
  "skills-lock.json",
]) {
  assertGitignorePattern(pattern);
}

for (const path of [
  ".tmp/example/events.jsonl",
  "packages/dashboard/.tmp/example/.trailstep/runs/run-a/events.jsonl",
  ".trailstep/config-local.json",
  ".trailstep/runs/example/events.jsonl",
  ".claude/settings.json",
  "agent/skills/example/SKILL.md",
  "skills-lock.json",
]) {
  assertIgnored(path);
}

assertNotIgnored(".trailstep/.gitignore");
assertNotIgnored(".trailstep/config.json");
assertNotIgnored("packages/cli/trailstep-skill/SKILL.md");
assertNotIgnored("packages/cli/trailstep-authoring-skill/SKILL.md");
assertNoTrackedLocalArtifacts();
assertPackageFilesExcludeLocalArtifacts();

console.log("Local agent/runtime artifacts are ignored and excluded from tracking.");
