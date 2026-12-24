import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type ArchRegistry, loadArchRegistry, manifestProblems } from "./index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function minimalProject(overrides: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "arch-policy-shape-"));
  roots.push(root);
  mkdirSync(join(root, ".mountain"), { recursive: true });
  writeFileSync(
    join(root, ".mountain", "arch.manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      trees: [{ id: "site", root: "." }],
      ...overrides,
    }),
    "utf8",
  );
  writeFileSync(join(root, "tsconfig.json"), "{}\n", "utf8");
  return root;
}

function collectProblems(root: string): {
  readonly loaded: ArchRegistry;
  readonly error: unknown;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
} {
  const loaded = loadArchRegistry(root);
  try {
    return { loaded, error: undefined, problems: manifestProblems(loaded, root) };
  } catch (error) {
    return { loaded, error, problems: [] };
  }
}

function expectFieldProblem(root: string, path: string): void {
  const { error, problems } = collectProblems(root);
  expect(error).toBeUndefined();
  expect(
    problems.some(
      (problem) => problem.code === "manifest-field-invalid" && problem.message.includes(path),
    ),
    `expected manifest-field-invalid for ${path}, received ${JSON.stringify(problems)}`,
  ).toBe(true);
}

describe("declared null fields are not masked by minimal-profile defaults", () => {
  const topLevelFields = [
    "ranks",
    "unrankedGroups",
    "dispatchers",
    "typeOnlyFamilies",
    "contractFamilyRoots",
    "docUri",
    "conventions",
    "rules",
    "ruleOrder",
    "concepts",
    "facts",
    "ruleHomes",
    "budgets",
    "exemptions",
    "testQuality",
    "demotionProtocol",
    "demotions",
    "treeLayers",
    "coverageExemptions",
    "sourceOutOfScope",
    "placementCounters",
    "packageModel",
  ] as const;

  it("preserves and rejects declared null optional top-level fields", () => {
    for (const field of topLevelFields) {
      const root = minimalProject({ [field]: null });
      const loaded = loadArchRegistry(root) as unknown as Record<string, unknown>;
      expect(loaded[field], field).toBeNull();
      expectFieldProblem(root, `"${field}"`);
    }
  });

  const treeFields = [
    "root",
    "layer",
    "include",
    "exclude",
    "adapters",
    "dispatchers",
    "gate",
    "ranks",
    "unrankedGroups",
    "typeOnlyFamilies",
    "contractFamilyRoots",
    "conventions",
    "tsconfig",
    "sourceExtensions",
    "concepts",
    "facts",
    "ruleHomes",
    "folderLexicon",
    "docUri",
  ] as const;

  it("preserves and rejects declared null optional tree fields", () => {
    for (const field of treeFields) {
      const root = minimalProject({
        trees: [{ id: "site", root: ".", [field]: null }],
      });
      const loaded = loadArchRegistry(root);
      const tree = loaded.trees[0] as unknown as Record<string, unknown>;
      expect(tree[field], field).toBeNull();
      expectFieldProblem(root, `"trees[0].${field}"`);
    }
  });
});

describe("malformed declared shapes fail closed with structured manifest problems", () => {
  const malformed: readonly {
    readonly name: string;
    readonly overrides: Record<string, unknown>;
    readonly path: string;
  }[] = [
    { name: "rules null", overrides: { rules: null }, path: '"rules"' },
    { name: "rules string", overrides: { rules: "nope" }, path: '"rules"' },
    { name: "rules array", overrides: { rules: [], ruleOrder: [] }, path: '"rules"' },
    {
      name: "rules entry null",
      overrides: { rules: { G1: null }, ruleOrder: ["G1"] },
      path: '"rules.G1"',
    },
    {
      name: "rules entry string",
      overrides: { rules: { G1: "nope" }, ruleOrder: ["G1"] },
      path: '"rules.G1"',
    },
    { name: "conventions string", overrides: { conventions: "nope" }, path: '"conventions"' },
    {
      name: "partial conventions",
      overrides: { conventions: { internalFolder: "internal" } },
      path: '"conventions.publicSurfaceFolder"',
    },
    { name: "ranks string", overrides: { ranks: "nope" }, path: '"ranks"' },
    { name: "trees object", overrides: { trees: {} }, path: '"trees"' },
    { name: "trees null element", overrides: { trees: [null] }, path: '"trees[0]"' },
    {
      name: "tree ranks string",
      overrides: { trees: [{ id: "site", root: ".", ranks: "nope" }] },
      path: '"trees[0].ranks"',
    },
    {
      name: "tree conventions string",
      overrides: { trees: [{ id: "site", root: ".", conventions: "nope" }] },
      path: '"trees[0].conventions"',
    },
    {
      name: "partial budgets",
      overrides: { budgets: {} },
      path: '"budgets.folderWidth"',
    },
    {
      name: "partial testQuality",
      overrides: { testQuality: { reviewedOn: "2026-12-20" } },
      path: '"testQuality.declarations"',
    },
    {
      name: "partial demotionProtocol",
      overrides: { demotionProtocol: { minimumNoiseCount: 10 } },
      path: '"demotionProtocol.requiresReviewedCommit"',
    },
    {
      name: "partial placementCounters",
      overrides: { placementCounters: {} },
      path: '"placementCounters.exportsDenominator"',
    },
    { name: "packageModel string", overrides: { packageModel: "nope" }, path: '"packageModel"' },
    {
      name: "packageModel packages string",
      overrides: { packageModel: { packages: "nope" } },
      path: '"packageModel.packages"',
    },
    {
      name: "packageModel null entry",
      overrides: { packageModel: { packages: [null] } },
      path: '"packageModel.packages[0]"',
    },
    {
      name: "packageModel unknown key",
      overrides: { packageModel: { packages: [], extra: true } },
      path: '"packageModel"',
    },
  ];

  it.each(malformed)("rejects $name without a raw TypeError", ({ name, overrides, path }) => {
    const root = minimalProject(overrides);
    const { error, problems } = collectProblems(root);
    expect(error, `${name}: unexpected raw error ${String(error)}`).toBeUndefined();
    expect(
      problems.some(
        (problem) => problem.code === "manifest-field-invalid" && problem.message.includes(path),
      ),
      `${name}: expected manifest-field-invalid for ${path}, received ${JSON.stringify(problems)}`,
    ).toBe(true);
  });

  it("accepts an explicit empty rules object with an empty ruleOrder", () => {
    const root = minimalProject({ rules: {}, ruleOrder: [] });
    const { error, problems } = collectProblems(root);
    expect(error).toBeUndefined();
    expect(problems).toEqual([]);
  });
});

describe("language adapter declaration validation", () => {
  it("accepts path-only declarations and rejects malformed or null adapter entries", () => {
    const root = minimalProject({
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [{ id: "python", extension: ".py", role: "path-only" }],
        },
      ],
    });
    expect(manifestProblems(loadArchRegistry(root), root)).toEqual([]);

    const cases: readonly {
      readonly label: string;
      readonly adapters: readonly unknown[];
      readonly code: string;
      readonly contains: string;
    }[] = [
      {
        label: "null entry",
        adapters: [null],
        code: "manifest-field-invalid",
        contains: '"trees[0].adapters[0]"',
      },
      {
        label: "path-only query",
        adapters: [{ id: "python", extension: ".py", role: "path-only", query: "?raw" }],
        code: "tree-adapter-query-forbidden",
        contains: 'adapter "python"',
      },
      {
        label: "path-only parser",
        adapters: [{ id: "python", extension: ".py", role: "path-only", parser: "script-block" }],
        code: "tree-adapter-parser-forbidden",
        contains: 'adapter "python"',
      },
      {
        label: "unknown role",
        adapters: [{ id: "python", extension: ".py", role: "shared" }],
        code: "tree-adapter-role-invalid",
        contains: 'role "shared"',
      },
      {
        label: "unknown adapter field",
        adapters: [
          {
            id: "python",
            extension: ".py",
            role: "path-only",
            bogus: 1,
            unknown: "x",
          },
        ],
        code: "manifest-field-invalid",
        contains: '"trees[0].adapters[0]"',
      },
      {
        label: "conflicting extension roles",
        adapters: [
          { id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" },
          { id: "markdown", extension: ".md", role: "path-only" },
        ],
        code: "tree-adapter-extension-role-conflict",
        contains: 'extension ".md"',
      },
    ];
    for (const entry of cases) {
      const fixture = minimalProject({
        trees: [{ id: "site", root: ".", adapters: entry.adapters }],
      });
      const problems = manifestProblems(loadArchRegistry(fixture), fixture);
      expect(
        problems.some(
          (problem) => problem.code === entry.code && problem.message.includes(entry.contains),
        ),
        `${entry.label}: received ${JSON.stringify(problems)}`,
      ).toBe(true);
    }
  });

  it("validates component parser kinds against the supplied adapter registry vocabulary", () => {
    const root = minimalProject({
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [{ id: "view", extension: ".view", role: "component", parser: "custom-view" }],
        },
      ],
    });
    const loaded = loadArchRegistry(root);
    expect(manifestProblems(loaded, root).map((problem) => problem.code)).toContain(
      "tree-adapter-parser-unknown",
    );
    expect(
      manifestProblems(loaded, root, undefined, { componentParsers: ["custom-view"] }),
    ).toEqual([]);
  });

  it("allows an omitted tsconfig on a path-only tree but rejects explicit missing or TS-only", () => {
    const pathOnlyRoot = minimalProject({
      trees: [
        {
          id: "site",
          root: ".",
          adapters: [{ id: "python", extension: ".py", role: "path-only" }],
        },
      ],
    });
    rmSync(join(pathOnlyRoot, "tsconfig.json"));
    expect(manifestProblems(loadArchRegistry(pathOnlyRoot), pathOnlyRoot)).toEqual([]);

    const explicitRoot = minimalProject({
      trees: [
        {
          id: "site",
          root: ".",
          tsconfig: "service/missing.json",
          adapters: [{ id: "python", extension: ".py", role: "path-only" }],
        },
      ],
    });
    rmSync(join(explicitRoot, "tsconfig.json"));
    expect(
      manifestProblems(loadArchRegistry(explicitRoot), explicitRoot).map((problem) => problem.code),
    ).toContain("tree-tsconfig-missing");

    const tsRoot = minimalProject();
    rmSync(join(tsRoot, "tsconfig.json"));
    expect(
      manifestProblems(loadArchRegistry(tsRoot), tsRoot).map((problem) => problem.code),
    ).toContain("tree-tsconfig-missing");
  });

  it("fails non-ENOENT path errors with structured manifest problems, not raw exceptions", () => {
    const root = minimalProject({
      trees: [
        {
          id: "site",
          root: ".",
          tsconfig: "blocker/tsconfig.json",
        },
      ],
    });
    writeFileSync(join(root, "blocker"), "not a directory\n", "utf8");
    let problems: readonly { readonly code: string; readonly message: string }[] = [];
    expect(() => {
      problems = manifestProblems(loadArchRegistry(root), root);
    }).not.toThrow();
    expect(problems.map((problem) => problem.code)).toContain("tree-tsconfig-missing");
  });
});
