import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import type { DiscoveredProjectRoots } from "./repo.js";
import { findRepoRoot } from "./root.js";

interface DocVocabulary {
  readonly ruleFamilies: readonly {
    readonly prefix: string;
    readonly from: number;
    readonly to: number;
  }[];
  readonly ruleIds: readonly string[];
  readonly expectedCounts: Readonly<Record<string, number>>;
  readonly anchors: {
    readonly doc: readonly string[];
    readonly discovery: readonly string[];
  };
}

interface ScriptModule {
  readonly DOC_VOCABULARY: DocVocabulary;
  readonly buildInventory: (root: string) => Promise<{
    readonly schemaVersion: 1;
    readonly facts?: readonly {
      readonly name: string;
      readonly artifact: string;
      readonly writers: readonly string[];
      readonly readers: readonly string[];
    }[];
    readonly ruleHomes?: readonly { readonly rule: string; readonly home: string }[];
    readonly durableArtifacts: readonly { readonly name: string; readonly source: string }[];
    readonly analyzedRoots: readonly string[];
  }>;
  readonly discoverProjectRoots: (root: string) => DiscoveredProjectRoots;
  readonly readWiring: (root: string) => {
    readonly knip: {
      readonly present: boolean;
      readonly path: string;
      readonly wired: boolean;
      readonly installed?: boolean;
    };
  };
}

const repoRoot = findRepoRoot();
const script = (await import(
  pathToFileURL(join(repoRoot, "scripts", "arch-inventory.ts")).href
)) as ScriptModule;

const DOC_FIXTURE_PATH = join(
  repoRoot,
  "factory",
  "arch",
  "src",
  "repo",
  "doc-vocabulary.fixture.json",
);

const DOC_UPDATE_MESSAGE =
  "The canonical doc vocabulary changed. Update mountains/arch/src/repo/doc-vocabulary.fixture.json and DOC_VOCABULARY in scripts/arch-inventory.ts together, then re-run this test.";

function readFixture(): DocVocabulary {
  return JSON.parse(readFileSync(DOC_FIXTURE_PATH, "utf8")) as DocVocabulary;
}

async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-arch-inventory-"));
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

function expandFamilies(vocabulary: DocVocabulary): string[] {
  return vocabulary.ruleFamilies.flatMap((family) => {
    const ids: string[] = [];
    for (let value = family.from; value <= family.to; value += 1) {
      ids.push(`${family.prefix}-${value}`);
    }
    return ids;
  });
}

describe("arch inventory doc vocabulary", () => {
  it("matches the committed doc vocabulary fixture", () => {
    expect(script.DOC_VOCABULARY, DOC_UPDATE_MESSAGE).toEqual(readFixture());
  });

  it("pins the expected per-family counts and the eight G rules", () => {
    const vocabulary = script.DOC_VOCABULARY;
    const expanded = expandFamilies(vocabulary);

    expect(expanded, DOC_UPDATE_MESSAGE).toEqual([...vocabulary.ruleIds]);
    expect(new Set(expanded).size, DOC_UPDATE_MESSAGE).toBe(expanded.length);
    expect(vocabulary.ruleIds.filter((id) => id.startsWith("G-")).length, DOC_UPDATE_MESSAGE).toBe(
      8,
    );

    const families = vocabulary.ruleFamilies.map((family) => family.prefix).sort();
    expect(families, DOC_UPDATE_MESSAGE).toEqual([
      "C",
      "D",
      "G",
      "M",
      "N",
      "P",
      "S",
      "T",
      "V",
      "X",
    ]);

    for (const family of vocabulary.ruleFamilies) {
      const count = vocabulary.ruleIds.filter((id) => id.startsWith(`${family.prefix}-`)).length;
      expect(count, `${DOC_UPDATE_MESSAGE} Family ${family.prefix}.`).toBe(
        vocabulary.expectedCounts[family.prefix],
      );
    }

    const counts = Object.entries(vocabulary.expectedCounts)
      .filter(([key]) => key !== "total")
      .reduce((total, [, value]) => total + value, 0);
    expect(counts, DOC_UPDATE_MESSAGE).toBe(vocabulary.expectedCounts.total);
    expect(vocabulary.ruleIds.length, DOC_UPDATE_MESSAGE).toBe(vocabulary.expectedCounts.total);
  });

  it("pins the anchors discovery must account for", () => {
    const vocabulary = script.DOC_VOCABULARY;

    expect(vocabulary.anchors.doc, DOC_UPDATE_MESSAGE).toEqual([
      "§1.2",
      "§2.2",
      "§8.1",
      "§9",
      "§11.2 C-4",
      "§13",
    ]);
    expect(vocabulary.anchors.discovery, DOC_UPDATE_MESSAGE).toEqual(vocabulary.anchors.doc);
  });
});

describe("arch inventory workspace discovery", () => {
  it("reads packages/* and factory/* from pnpm-workspace.yaml", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "factory/*"\n',
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
      "factory/beta/package.json": packageJson("@fixture/beta", { private: true }),
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.map((pkg) => pkg.path)).toEqual(["packages/alpha", "factory/beta"]);
    expect(roots.packages.find((pkg) => pkg.path === "factory/beta")).toMatchObject({
      name: "@fixture/beta",
      private: true,
    });
    expect(roots.sourceRoots).toEqual([]);
  });

  it("reads a flow-style pnpm-workspace.yaml packages list", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages: ["packages/*", "tools/*"]\n',
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
      "tools/beta/package.json": packageJson("@fixture/beta"),
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.map((pkg) => pkg.path)).toEqual(["packages/alpha", "tools/beta"]);
    expect(roots.unavailableRoots).toEqual([]);
  });

  it("reports a conditional root exports object as the single '.' surface", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages: ["packages/*"]\n',
      "packages/conditional/package.json": packageJson("@fixture/conditional", {
        exports: {
          import: "./dist/index.js",
          types: "./dist/index.d.ts",
        },
      }),
      "packages/subpaths/package.json": packageJson("@fixture/subpaths", {
        exports: {
          ".": { import: "./dist/index.js", types: "./dist/index.d.ts" },
          "./package.json": "./package.json",
        },
      }),
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.find((pkg) => pkg.name === "@fixture/conditional")?.exports).toEqual([
      ".",
    ]);
    expect(roots.packages.find((pkg) => pkg.name === "@fixture/subpaths")?.exports).toEqual([
      ".",
      "./package.json",
    ]);
  });

  it("reads npm workspaces declared as an array", async () => {
    const root = await project({
      "package.json": packageJson("fixture-root", { workspaces: ["packages/*"] }),
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
    });

    expect(script.discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual([
      "packages/alpha",
    ]);
  });

  it("reads npm workspaces declared as an object", async () => {
    const root = await project({
      "package.json": packageJson("fixture-root", { workspaces: { packages: ["packages/*"] } }),
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
    });

    expect(script.discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual([
      "packages/alpha",
    ]);
  });

  it("treats a single package repository as the root package", async () => {
    const root = await project({ "package.json": packageJson("fixture-solo") });

    expect(script.discoverProjectRoots(root)).toMatchObject({
      packages: [{ name: "fixture-solo", path: "." }],
      sourceRoots: [],
    });
  });

  it("falls back to top-level source roots in a non-package repository", async () => {
    const root = await project({
      "src/index.ts": "export const value = 1;\n",
      "services/api/main.go": "package main\n",
    });

    expect(script.discoverProjectRoots(root)).toMatchObject({
      packages: [],
      sourceRoots: ["services/api", "src"],
    });
  });

  it("falls back to the root package when no workspace file exists", async () => {
    const root = await project({ "package.json": packageJson("fixture-no-workspace") });

    expect(script.discoverProjectRoots(root).packages.map((pkg) => pkg.path)).toEqual(["."]);
  });

  it("supports a nested exact workspace path and de-duplicates glob matches", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "packages/outer/nested"\n',
      "packages/outer/package.json": packageJson("@fixture/outer"),
      "packages/outer/nested/package.json": packageJson("@fixture/nested"),
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.map((pkg) => pkg.path).sort()).toEqual([
      "packages/outer",
      "packages/outer/nested",
    ]);
    expect(new Set(roots.packages.map((pkg) => pkg.path)).size).toBe(roots.packages.length);
  });

  it("reports an unsupported deep workspace glob instead of expanding it to zero", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/**"\n',
      "package.json": packageJson("fixture-root"),
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
    });

    const roots = script.discoverProjectRoots(root);
    // The deep glob is not guessed at; the root package is still disclosed.
    expect(roots.packages.map((pkg) => pkg.path)).toEqual(["."]);
    expect(roots.unavailableRoots).toContainEqual(expect.objectContaining({ path: "packages/**" }));
    expect(roots.unavailableRoots[0]?.reason).toContain("source-unavailable");
  });

  it("reports a malformed workspace member manifest instead of dropping it", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/broken/package.json": "{ not json\n",
      "packages/good/package.json": packageJson("@fixture/good"),
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.map((pkg) => pkg.path)).toEqual(["packages/good"]);
    expect(roots.unavailableRoots).toContainEqual({
      path: "packages/broken",
      reason: expect.stringContaining(
        "source-unavailable: packages/broken/package.json could not be parsed",
      ),
    });
  });

  it("reports a workspace member without a package manifest instead of dropping it", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "factory/*"\n',
      "mountains/arch/package.json": packageJson("@fixture/arch"),
      "factory/docs/README.md": "docs\n",
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.map((pkg) => pkg.path)).toEqual(["mountains/arch"]);
    expect(roots.unavailableRoots).toContainEqual({
      path: "factory/docs",
      reason: expect.stringContaining("no package.json"),
    });
  });

  it("discovers a sibling source root beside a root package", async () => {
    const root = await project({
      "package.json": packageJson("fixture-root"),
      "src/index.ts": "export const value = 1;\n",
      "services/api/main.go": "package main\n",
    });

    const roots = script.discoverProjectRoots(root);
    expect(roots.packages.map((pkg) => pkg.path)).toEqual(["."]);
    // `src` belongs to the root package; `services/api` is a sibling tree.
    expect(roots.sourceRoots).toEqual(["services/api"]);
  });

  it("covers every discovered root exactly once", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "factory/*"\n',
      "packages/alpha/package.json": packageJson("@fixture/alpha"),
      "factory/beta/package.json": packageJson("@fixture/beta"),
    });

    const roots = script.discoverProjectRoots(root);
    const all = [...roots.packages.map((pkg) => pkg.path), ...roots.sourceRoots];
    expect([...all].sort((left, right) => left.localeCompare(right))).toEqual(
      [...new Set(all)].sort((left, right) => left.localeCompare(right)),
    );
  });
});

describe("arch inventory knip wiring", () => {
  it("derives wired from a knip script in the root package.json", async () => {
    const root = await project({
      "knip.jsonc": "{\n  // wired nowhere\n}\n",
      "package.json": packageJson("fixture", { scripts: { knip: "knip --production" } }),
    });

    expect(script.readWiring(root).knip).toMatchObject({ present: true, wired: true });
  });

  it("records a knip devDependency as installed telemetry, not as wiring", async () => {
    const root = await project({
      "knip.jsonc": "{}\n",
      "package.json": packageJson("fixture", { devDependencies: { knip: "^6.0.0" } }),
    });

    expect(script.readWiring(root).knip).toMatchObject({
      present: true,
      wired: false,
      installed: true,
    });
  });

  it("derives wired from a knip CI step", async () => {
    const root = await project({
      "knip.jsonc": "{}\n",
      "package.json": packageJson("fixture"),
      ".github/workflows/ci.yml": "jobs:\n  verify:\n    steps:\n      - run: pnpm exec knip\n",
    });

    expect(script.readWiring(root).knip.wired).toBe(true);
  });

  it("stays unwired for a bare config and ignores the 'wired nowhere' comment", async () => {
    const root = await project({
      "knip.jsonc": "{\n  // Knip is wired nowhere.\n}\n",
      "package.json": packageJson("fixture"),
    });

    expect(script.readWiring(root).knip).toMatchObject({ present: true, wired: false });
  });
});

describe("arch inventory declared facts", () => {
  it("emits the manifest facts and rule homes with schemaVersion 1", async () => {
    const inventory = await script.buildInventory(repoRoot);
    expect(inventory.schemaVersion).toBe(1);
    expect(inventory.facts?.map((fact) => fact.name)).toContain("run events");
    const events = inventory.facts?.find((fact) => fact.artifact === "events.jsonl");
    expect(events?.writers).toEqual([
      "engine/core/src/internal/run-store/artifacts/event-log.ts",
    ]);
    expect(events?.readers.length).toBeGreaterThan(0);
    expect(inventory.ruleHomes?.map((home) => home.rule)).toEqual([
      "path-resolution",
      "config-write",
      "terminal-state",
      "attempt-accounting",
      "schema-version",
      "run-identity",
    ]);
    expect(inventory.durableArtifacts.map((artifact) => artifact.name)).toContain("events.jsonl");
  });

  it("emits an explicit fallback artifact entry when the manifest declares no facts", async () => {
    const root = await project({
      "pnpm-workspace.yaml": 'packages:\n  - "factory/*"\n',
      "mountains/arch/package.json": packageJson("@trailstep/factory-arch", { private: true }),
      "mountains/arch/src/arch/manifest.ts":
        'export const manifest = { ranks: [], unrankedGroups: [], typeOnlyFamilies: [], ruleOrder: [], rules: {}, docUri: "fixture", budgets: {} };\n',
    });
    const inventory = await script.buildInventory(root);
    expect(inventory.schemaVersion).toBe(1);
    expect(inventory.facts).toEqual([]);
    expect(inventory.ruleHomes).toEqual([]);
    expect(inventory.durableArtifacts).toEqual([
      { name: "durable artifacts undeclared", source: "fallback" },
    ]);
  });
});
