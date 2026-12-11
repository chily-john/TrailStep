import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";
import { buildInitialCoverage, coverageKey } from "../../shared/coverage.js";
import { buildFallbackInventory, discoverProjectRoots } from "./discover.js";

async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-create-flows-discover-"));
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
  }
  return root;
}

function packageJson(name: string, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ name, version: "0.0.0", ...extra }, null, 2)}\n`;
}

describe("generic project discovery", () => {
  it("reads packages/* and factory/* from pnpm-workspace.yaml", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "factory/*"\n',
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
      "factory/beta/package.json": packageJson("@fixture/beta"),
    });

    expect(discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual([
      "packages/alpha",
      "factory/beta",
    ]);
  });

  it("reads npm workspaces declared as an array or an object", async () => {
    for (const workspaces of [["packages/*"], { packages: ["packages/*"] }]) {
      const root = await project({
        "package.json": packageJson("fixture-root", { workspaces }),
        "packages/alpha/package.json": packageJson("@fixture/alpha"),
      });

      expect(discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual([
        "packages/alpha",
      ]);
    }
  });

  it("treats a single package repository as the root package", async () => {
    const root = await project({ "package.json": packageJson("fixture-solo") });

    expect(discoverProjectRoots(root)).toMatchObject({
      packages: [{ name: "fixture-solo", path: "." }],
      sourceRoots: [],
    });
  });

  it("falls back to top-level source roots in a non-package repository", async () => {
    const root = await project({
      "src/index.ts": "export const value = 1;\n",
      "services/api/main.go": "package main\n",
    });

    expect(discoverProjectRoots(root)).toMatchObject({
      packages: [],
      sourceRoots: ["services/api", "src"],
    });
  });

  it("falls back to the root package when no workspace file exists", async () => {
    const root = await project({ "package.json": packageJson("fixture-no-workspace") });

    expect(discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual(["."]);
  });

  it("supports a nested exact workspace path", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/outer/nested"\n',
      "packages/outer/nested/package.json": packageJson("@fixture/nested"),
    });

    expect(discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual([
      "packages/outer/nested",
    ]);
  });

  it("marks an unavailable manifest and covers every discovered root", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "factory/*"\n',
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
      "factory/beta/package.json": packageJson("@fixture/beta"),
    });

    const inventory = buildFallbackInventory(root);
    expect(inventory.manifest).toMatchObject({ available: false, ranks: [] });
    expect(inventory.analyzedRoots).toEqual([]);

    const cells = buildInitialCoverage(inventory, { inventoryRef: "package.json" });
    const keys = new Set(cells.map(coverageKey));
    for (const pkg of inventory.packages) {
      expect(keys.has(`package/${pkg.name}`)).toBe(true);
    }
    expect(keys.has("root/src")).toBe(false);
    expect(keys.has("source/manifest")).toBe(true);

    const manifestCell = cells.find((cell) => coverageKey(cell) === "source/manifest");
    expect(manifestCell).toMatchObject({ status: "unchecked", reason: "source-unavailable" });

    const packageCell = cells.find((cell) => coverageKey(cell) === "source/package manifests");
    expect(packageCell).toMatchObject({ status: "covered" });
  });

  it("derives knip wiring from a real script signal, not the comment text", async () => {
    const wired = await project({
      "knip.jsonc": "{\n  // Knip is wired nowhere.\n}\n",
      "package.json": packageJson("fixture", { scripts: { knip: "knip --production" } }),
    });
    expect(buildFallbackInventory(wired).wiring.knip).toMatchObject({
      present: true,
      wired: true,
    });

    const installedOnly = await project({
      "knip.jsonc": "{\n  // Knip is installed but not wired.\n}\n",
      "package.json": packageJson("fixture", { devDependencies: { knip: "^6.0.0" } }),
    });
    expect(buildFallbackInventory(installedOnly).wiring.knip).toMatchObject({
      present: true,
      wired: false,
      installed: true,
    });

    const unwired = await project({
      "knip.jsonc": "{\n  // Knip is wired nowhere.\n}\n",
      "package.json": packageJson("fixture"),
    });
    expect(buildFallbackInventory(unwired).wiring.knip).toMatchObject({
      present: true,
      wired: false,
    });
  });

  it("reports an unsupported deep workspace glob as an unchecked root cell", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/**"\n',
      "package.json": packageJson("fixture-root"),
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
    });

    const inventory = buildFallbackInventory(root);
    expect(inventory.packages.map((pkg) => pkg.path)).toEqual(["."]);
    expect(inventory.unavailableRoots).toContainEqual(
      expect.objectContaining({ path: "packages/**" }),
    );

    const cells = buildInitialCoverage(inventory, { inventoryRef: "package.json" });
    const globCell = cells.find((entry) => coverageKey(entry) === "root/packages/**");
    expect(globCell).toMatchObject({ status: "unchecked" });
    expect(globCell?.reason).toContain("source-unavailable");
  });

  it("reports malformed and missing workspace member manifests instead of dropping them", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "factory/*"\n',
      "factory/arch/package.json": packageJson("@fixture/arch"),
      "factory/broken/package.json": "{ not json\n",
      "factory/docs/README.md": "docs\n",
    });

    const inventory = buildFallbackInventory(root);
    expect(inventory.packages.map((pkg) => pkg.path)).toEqual(["factory/arch"]);
    expect(inventory.unavailableRoots).toContainEqual({
      path: "factory/broken",
      reason: expect.stringContaining("could not be parsed"),
    });
    expect(inventory.unavailableRoots).toContainEqual({
      path: "factory/docs",
      reason: expect.stringContaining("no package.json"),
    });

    const cells = buildInitialCoverage(inventory, { inventoryRef: "package.json" });
    const brokenCell = cells.find((entry) => coverageKey(entry) === "root/factory/broken");
    expect(brokenCell).toMatchObject({ status: "unchecked" });
    expect(brokenCell?.reason).toContain("source-unavailable");
    expect(cells.find((entry) => coverageKey(entry) === "root/factory/docs")).toMatchObject({
      status: "unchecked",
    });
  });

  it("discovers a sibling source root beside a root package", async () => {
    const root = await project({
      "package.json": packageJson("fixture-root"),
      "src/index.ts": "export const value = 1;\n",
      "services/api/main.go": "package main\n",
    });

    const inventory = buildFallbackInventory(root);
    expect(inventory.packages.map((pkg) => pkg.path)).toEqual(["."]);
    expect(inventory.sourceRoots).toEqual(["services/api"]);

    const cells = buildInitialCoverage(inventory, { inventoryRef: "package.json" });
    expect(cells.find((entry) => coverageKey(entry) === "root/services/api")).toMatchObject({
      status: "unchecked",
    });
  });

  it("adds a root cell for every non-package source root", async () => {
    const root = await project({
      "src/index.ts": "export const value = 1;\n",
      "app/main.ts": "export const app = 1;\n",
    });

    const inventory = buildFallbackInventory(root);
    expect(inventory.sourceRoots).toEqual(["app", "src"]);

    const cells = buildInitialCoverage(inventory, { inventoryRef: "package.json" });
    for (const sourceRoot of inventory.sourceRoots ?? []) {
      const cell = cells.find((entry) => coverageKey(entry) === `root/${sourceRoot}`);
      expect(cell).toMatchObject({ status: "unchecked" });
    }
  });
});
