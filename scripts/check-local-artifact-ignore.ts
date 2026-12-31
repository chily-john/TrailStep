import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { ArchInventoryApi } from "./arch-inventory.js";

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;

/**
 * The complete registered top-level `.trailstep/` surface. Anything else at that
 * level (legacy `arch/`, `work-orders/`, `inputs/`, or a new artifact without a
 * registration) is a hygiene failure and is reclaimed by the storage sweep.
 */
export const TRAILSTEP_TOP_LEVEL_ALLOWLIST = [
  ".gitignore",
  "config.json",
  "config-local.json",
  "runs",
  "tmp",
  "sessions",
  "worktrees",
  "mcp",
  ".storage-lifecycle.json",
  ".storage-lifecycle.lock",
] as const;

/** Folder names that must never appear inside any discovered source tree under `src/`. */
export const SCRATCH_SHAPED_FOLDER_NAMES = [
  "tmp",
  "temp",
  "scratch",
  "scratchpad",
  "work-orders",
  "inputs",
] as const;

const ALLOWED_TRAILSTEP_ENTRIES = new Set<string>(TRAILSTEP_TOP_LEVEL_ALLOWLIST);
const SCRATCH_SHAPED_NAMES = new Set<string>(
  SCRATCH_SHAPED_FOLDER_NAMES.map((name) => name.toLowerCase()),
);
const SKIPPED_SOURCE_DIRECTORIES = new Set(["node_modules", "dist", ".turbo", ".git", "coverage"]);

function readText(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function readJson(root: string, path: string): { files?: string[] } {
  return JSON.parse(readText(root, path)) as { files?: string[] };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function assertGitignorePattern(root: string, pattern: string): void {
  const gitignore = readText(root, ".gitignore");
  assert.match(
    gitignore,
    new RegExp(`^${escapeRegExp(pattern)}$`, "mu"),
    `.gitignore must include a ${pattern} ignore pattern`,
  );
}

function assertIgnored(root: string, path: string): void {
  const result = execFileSync("git", ["check-ignore", path], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  assert.equal(result, path, `${path} must be ignored by git`);
}

function assertNotIgnored(root: string, path: string): void {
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

function assertNoTrackedLocalArtifacts(root: string): void {
  const allowedTrailstepFiles = new Set([".trailstep/.gitignore", ".trailstep/config.json"]);
  const tracked = execFileSync(
    "git",
    [
      "ls-files",
      ".trailstep",
      ".claude",
      "skills-lock",
      "skills-lock.json",
      "agent/skills",
      ".mountain/arch",
      ".mountain/arch-scorecard.json",
      ".mountain/schedules-state.json",
      ".mountain/schedules-state.lock",
      ".mountain/schedules.json.*.tmp",
      ".mountain/schedules-state.json.*.tmp",
      ".mountain/schedules-state.lock.*.tmp",
    ],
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

function assertPackageFilesExcludeLocalArtifacts(root: string): void {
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
    /^\.mountain\/arch(?:\/|$)/u,
    /^\.mountain\/arch-scorecard\.json$/u,
    /^\.mountain\/schedules-state\.json(?:\.|$)/u,
    /^\.mountain\/schedules-state\.lock(?:\.|$)/u,
    /^\.mountain\/schedules\.json\..*\.tmp$/u,
  ];

  for (const packageJsonPath of packageJsonPaths) {
    const manifest = readJson(root, packageJsonPath);
    for (const fileEntry of manifest.files ?? []) {
      assert.ok(
        localArtifactPatterns.every((pattern) => !pattern.test(fileEntry)),
        `${packageJsonPath} files must not include local artifact path ${fileEntry}`,
      );
    }
  }
}

/** Names at the top level of `.trailstep/` that are not in the registry. */
export function unregisteredTrailstepEntries(entries: readonly string[]): string[] {
  return entries.filter((entry) => !ALLOWED_TRAILSTEP_ENTRIES.has(entry)).sort();
}

/** Fails when the real checkout's `.trailstep/` contains an unregistered top-level entry. */
export function assertTrailstepRegistry(root: string): void {
  const trailstepRoot = join(root, ".trailstep");
  const entries = existsSync(trailstepRoot) ? readdirSync(trailstepRoot) : [];
  const unregistered = unregisteredTrailstepEntries(entries);
  assert.deepEqual(
    unregistered,
    [],
    `Unregistered top-level .trailstep entries: ${unregistered.join(", ")}. Registered entries: ${TRAILSTEP_TOP_LEVEL_ALLOWLIST.join(", ")}`,
  );
}

/** Case-insensitive scratch-shaped folder name check. */
export function isScratchShapedFolderName(name: string): boolean {
  return SCRATCH_SHAPED_NAMES.has(name.toLowerCase());
}

/** Source-tree roots discovered from the workspace/root layout, skipping absent trees. */
export function discoveredSourceRoots(root: string): readonly string[] {
  const discovered = inventoryModule.discoverProjectRoots(root);
  const roots = new Set<string>();

  for (const pkg of discovered.packages) {
    const sourceRoot = pkg.path === "." ? "src" : `${pkg.path}/src`;
    if (existsSync(join(root, sourceRoot))) {
      roots.add(sourceRoot);
    }
  }

  for (const sourceRoot of discovered.sourceRoots) {
    const normalized = sourceRoot.replace(/\/+$/u, "");
    if (
      normalized.length > 0 &&
      !normalized.startsWith("/") &&
      !normalized.split("/").includes("..") &&
      existsSync(join(root, normalized))
    ) {
      roots.add(normalized);
    }
  }

  return [...roots].sort();
}

function collectScratchFolders(
  root: string,
  relativeDirectory: string,
  violations: string[],
): void {
  for (const entry of readdirSync(join(root, relativeDirectory), { withFileTypes: true })) {
    if (!entry.isDirectory() || SKIPPED_SOURCE_DIRECTORIES.has(entry.name)) {
      continue;
    }
    const relativePath = `${relativeDirectory}/${entry.name}`;
    if (isScratchShapedFolderName(entry.name)) {
      violations.push(relativePath);
      continue;
    }
    collectScratchFolders(root, relativePath, violations);
  }
}

/** Every scratch-shaped folder inside the given source roots, repo-relative and sorted. */
export function findScratchShapedSourceFolders(
  root: string,
  sourceRoots: readonly string[],
): string[] {
  const violations: string[] = [];
  for (const sourceRoot of [...new Set(sourceRoots)].sort()) {
    const absolute = join(root, sourceRoot);
    if (!existsSync(absolute)) {
      continue;
    }
    let isDirectory = false;
    try {
      isDirectory = lstatSync(absolute).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) {
      continue;
    }
    collectScratchFolders(root, sourceRoot, violations);
  }
  return violations.sort();
}

async function main(): Promise<void> {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();

  for (const pattern of [
    ".tmp/",
    ".trailstep/*",
    ".trailstep/tmp/",
    ".trailstep/.storage-lifecycle.json",
    ".trailstep/.storage-lifecycle.lock",
    ".mountain/arch/",
    ".mountain/arch-scorecard.json",
    ".mountain/schedules-state.json",
    ".mountain/schedules-state.lock",
    ".mountain/schedules.json.*.tmp",
    ".mountain/schedules-state.json.*.tmp",
    ".mountain/schedules-state.lock.*.tmp",
    ".claude/",
    "agent/skills/",
    "skills-lock",
    "skills-lock.json",
  ]) {
    assertGitignorePattern(root, pattern);
  }

  for (const path of [
    ".tmp/example/events.jsonl",
    "engine/dashboard/.tmp/example/.trailstep/runs/run-a/events.jsonl",
    ".trailstep/config-local.json",
    ".trailstep/runs/example/events.jsonl",
    ".trailstep/tmp/example/events.jsonl",
    ".trailstep/.storage-lifecycle.json",
    ".trailstep/.storage-lifecycle.lock",
    ".mountain/arch/architecture-scorecard.json",
    ".mountain/arch/architecture-inventory.json",
    ".mountain/arch/dead-code-backlog.json",
    ".mountain/arch-scorecard.json",
    ".mountain/schedules-state.json",
    ".mountain/schedules-state.lock",
    ".mountain/schedules.json.123.abc.tmp",
    ".mountain/schedules-state.json.123.abc.tmp",
    ".mountain/schedules-state.lock.123.abc.tmp",
    ".claude/settings.json",
    "agent/skills/example/SKILL.md",
    "skills-lock.json",
  ]) {
    assertIgnored(root, path);
  }

  assertNotIgnored(root, ".trailstep/.gitignore");
  assertNotIgnored(root, ".trailstep/config.json");
  assertNotIgnored(root, ".mountain/arch.manifest.json");
  assertNotIgnored(root, ".mountain/README.md");
  assertNotIgnored(root, ".mountain/charter.md");
  assertNotIgnored(root, ".mountain/decisions/ARCH-001.md");
  assertNotIgnored(root, ".mountain/schedules.json");
  assertNotIgnored(root, "engine/cli/trailstep-skill/SKILL.md");
  assertNotIgnored(root, "engine/cli/trailstep-authoring-skill/SKILL.md");
  assertNoTrackedLocalArtifacts(root);
  assertPackageFilesExcludeLocalArtifacts(root);
  assertTrailstepRegistry(root);

  const sourceRoots = discoveredSourceRoots(root);
  const scratchFolders = findScratchShapedSourceFolders(root, sourceRoots);
  assert.deepEqual(
    scratchFolders,
    [],
    `Scratch-shaped folders must not exist inside source trees: ${scratchFolders.join(", ")}`,
  );

  console.log(
    "Local agent/runtime artifacts are ignored, excluded from tracking, and hygiene guards pass.",
  );
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isMainModule()) {
  await main();
}
