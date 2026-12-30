import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot } from "./root.js";

interface HygieneScriptModule {
  readonly TRAILSTEP_TOP_LEVEL_ALLOWLIST: readonly string[];
  readonly SCRATCH_SHAPED_FOLDER_NAMES: readonly string[];
  readonly unregisteredTrailstepEntries: (entries: readonly string[]) => string[];
  readonly assertTrailstepRegistry: (root: string) => void;
  readonly isScratchShapedFolderName: (name: string) => boolean;
  readonly discoveredSourceRoots: (root: string) => readonly string[];
  readonly findScratchShapedSourceFolders: (
    root: string,
    sourceRoots: readonly string[],
  ) => string[];
}

const repoRoot = findRepoRoot();
const script = (await import(
  pathToFileURL(join(repoRoot, "scripts", "check-local-artifact-ignore.ts")).href
)) as HygieneScriptModule;

const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    void rm(root, { recursive: true, force: true });
  }
});

async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-hygiene-"));
  createdRoots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
  }
  return root;
}

const ROOT_PACKAGE = `${JSON.stringify({ name: "fixture-root", private: true })}\n`;
const WORKSPACE = 'packages: ["engine/*"]\n';

function packageJson(name: string): string {
  return `${JSON.stringify({ name, version: "0.0.0" })}\n`;
}

describe("top-level .trailstep registry hygiene", () => {
  it("accepts every registered entry and rejects unregistered or legacy entries", () => {
    const allowed = script.TRAILSTEP_TOP_LEVEL_ALLOWLIST;
    // Independent literal pin: adding or removing a registered top-level entry
    // is a deliberate edit to both the allowlist and this expectation.
    const expectedEntries = [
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
    ];
    expect(new Set(allowed).size).toBe(allowed.length);
    expect([...allowed].sort()).toEqual([...expectedEntries].sort());
    expect(script.unregisteredTrailstepEntries(expectedEntries)).toEqual([]);

    for (const legacy of ["arch", "work-orders", "inputs", "scratch", "unexpected"]) {
      expect(script.unregisteredTrailstepEntries([...allowed, legacy])).toEqual([legacy]);
    }

    expect(
      script.unregisteredTrailstepEntries(["config.json", "mcp", "arch", "work-orders"]),
    ).toEqual(["arch", "work-orders"]);
  });

  it("allows registered fixture entries, ignores nested contents, and fails unregistered fixtures", async () => {
    const root = await project({
      ".trailstep/.gitignore": "*\n!.gitignore\n!config.json",
      ".trailstep/config.json": "{}\n",
      ".trailstep/config-local.json": "{}\n",
      ".trailstep/runs/run-a/events.jsonl": "{}\n",
      ".trailstep/tmp/reclaimed/2026-12-23-arch/keep.txt": "x\n",
      ".trailstep/sessions/session-a/session.json": "{}\n",
      ".trailstep/worktrees/run-a/task/file.txt": "x\n",
      ".trailstep/mcp/instructions.md": "keep\n",
      ".trailstep/.storage-lifecycle.json": "{}\n",
      ".trailstep/.storage-lifecycle.lock": "{}\n",
    });

    expect(() => script.assertTrailstepRegistry(root)).not.toThrow();

    const withArch = await project({
      ".trailstep/config.json": "{}\n",
      ".trailstep/arch/architecture-scorecard.json": "{}\n",
      ".trailstep/work-orders/old.md": "legacy\n",
    });
    expect(() => script.assertTrailstepRegistry(withArch)).toThrow(
      /Unregistered top-level \.trailstep entries: arch, work-orders/u,
    );
  });

  it("passes the real checkout's .trailstep top-level entries", () => {
    expect(() => script.assertTrailstepRegistry(repoRoot)).not.toThrow();
  });
});

describe("scratch-shaped source folder hygiene", () => {
  it("rejects every scratch-shaped folder name case-insensitively and allows ordinary folders", () => {
    expect(script.SCRATCH_SHAPED_FOLDER_NAMES).toHaveLength(6);
    for (const name of ["tmp", "TMP", "Temp", "scratch", "ScratchPad", "WORK-ORDERS", "inputs"]) {
      expect(script.isScratchShapedFolderName(name), name).toBe(true);
    }
    for (const name of [
      "template",
      "temporary",
      "input",
      "workflows",
      "scratchpad-notes",
      "cache",
    ]) {
      expect(script.isScratchShapedFolderName(name), name).toBe(false);
    }
  });

  it("flags scratch folders under discovered workspace source roots and ignores non-source trees", async () => {
    const root = await project({
      "package.json": ROOT_PACKAGE,
      "pnpm-workspace.yaml": WORKSPACE,
      "engine/a/package.json": packageJson("@fixture/a"),
      "engine/a/src/feature/ok.ts": "export const ok = 1;\n",
      "engine/a/src/tmp/file.txt": "x\n",
      "engine/a/src/TEMP/file.txt": "x\n",
      "engine/a/src/scratch/file.txt": "x\n",
      "engine/a/src/ScratchPad/file.txt": "x\n",
      "engine/a/src/work-orders/file.txt": "x\n",
      "engine/a/src/feature/INPUTS/file.txt": "x\n",
      "engine/a/test/scratch/file.txt": "outside source\n",
      "engine/a/dist/tmp/file.txt": "outside source\n",
    });

    const sourceRoots = script.discoveredSourceRoots(root);
    expect(sourceRoots).toEqual(["engine/a/src"]);
    expect(script.findScratchShapedSourceFolders(root, sourceRoots)).toEqual([
      "engine/a/src/ScratchPad",
      "engine/a/src/TEMP",
      "engine/a/src/feature/INPUTS",
      "engine/a/src/scratch",
      "engine/a/src/tmp",
      "engine/a/src/work-orders",
    ]);
  });

  it("discovers and scans a root src/ in a single-package repository", async () => {
    const root = await project({
      "package.json": ROOT_PACKAGE,
      "src/ordinary/ok.ts": "export const ok = 1;\n",
      "src/TMP/file.txt": "x\n",
      "src/inputs/file.txt": "x\n",
    });

    expect(script.discoveredSourceRoots(root)).toEqual(["src"]);
    expect(script.findScratchShapedSourceFolders(root, ["src"])).toEqual(["src/TMP", "src/inputs"]);
  });

  it("passes the real checkout's source trees (no scratch-shaped folders)", () => {
    const sourceRoots = script.discoveredSourceRoots(repoRoot);
    expect(sourceRoots).toContain("engine/core/src");
    expect(script.findScratchShapedSourceFolders(repoRoot, sourceRoots)).toEqual([]);
  });
});
