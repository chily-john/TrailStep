import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import {
  type ArchRegistry,
  type ArchTree,
  type LanguageAdapter,
  matchesAnyGlob,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeManifest,
  treeSourceExtensions,
  treeTsconfigPath,
} from "@mountain/policy";
import { afterEach, describe, expect, it } from "vitest";
import { buildRuleGraph } from "../rules/rules.js";
import { FIXTURE_MANIFEST } from "../rules/shared/shared.js";
import { analyzedTreeFiles, coverageProblems, enumeratedTreeFiles } from "./coverage.js";

const BASE_TREE: ArchTree = {
  id: "base",
  layer: "base",
  root: "packages/base",
  tsconfig: "packages/base/tsconfig.json",
  include: [],
  gate: "report",
  ranks: [],
  unrankedGroups: [],
  typeOnlyFamilies: [],
  contractFamilyRoots: [],
  conventions: FIXTURE_MANIFEST.conventions,
};
const manifest: ArchRegistry = {
  ...FIXTURE_MANIFEST,
  treeLayers: ["base"],
  trees: [BASE_TREE],
  coverageExemptions: [],
  coverageDeferralSlices: ["S3"],
  sourceOutOfScope: [],
  placementCounters: { exportsDenominator: "fixture", omitted: [] },
};
const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function tempRepo(): string {
  const root = mkdtempSync(path.join(tmpdir(), "arch-coverage-"));
  tempRoots.push(root);
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    'packages:\n  - "packages/*"\n  - "factory/*"\n',
    "utf8",
  );
  return root;
}

function writeFile(root: string, relativePath: string, content = ""): void {
  const absolute = path.join(root, relativePath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, "utf8");
}

function writePackage(root: string, relativePath: string): void {
  writeFile(root, path.join(relativePath, "package.json"), "{}\n");
}

function writeSymlink(root: string, relativePath: string, target: string): void {
  const absolute = path.join(root, relativePath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  symlinkSync(target, absolute);
}

function writeTsconfig(root: string, packageRoot: string, include: readonly string[]): void {
  writeFile(
    root,
    path.join(packageRoot, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { noEmit: true }, include }, null, 2)}\n`,
  );
}

/** A minimal tree: identity plus the fields coverage reads. */
function tree(packageRoot: string, id = "a"): ArchTree {
  return {
    ...BASE_TREE,
    id,
    root: packageRoot,
    tsconfig: path.posix.join(packageRoot, "tsconfig.json"),
    include: [],
    gate: "report",
    ranks: [],
    unrankedGroups: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  };
}

function registry(
  trees: readonly ArchTree[],
  options: Partial<
    Pick<ArchRegistry, "coverageExemptions" | "sourceOutOfScope" | "packageModel">
  > = {},
): ArchRegistry {
  return {
    ...manifest,
    trees,
    coverageExemptions: options.coverageExemptions ?? [],
    sourceOutOfScope: options.sourceOutOfScope ?? [],
    ...(options.packageModel === undefined ? {} : { packageModel: options.packageModel }),
  };
}

const SVELTE_COMPONENT: LanguageAdapter = {
  id: "svelte",
  extension: ".svelte",
  role: "component",
  parser: "script-block",
};

const PATH_ONLY_PYTHON: LanguageAdapter = {
  id: "python",
  extension: ".py",
  role: "path-only",
};

function coveredPackage(root: string, relativePath = "packages/a"): void {
  writePackage(root, relativePath);
  writeTsconfig(root, relativePath, ["src/**/*.ts"]);
  writeFile(root, path.join(relativePath, "src", "a.ts"), "export const a = 1;\n");
}

describe("coverage guard", () => {
  it("fails closed on invalid tree layer configuration in every mode", () => {
    const root = tempRepo();
    writePackage(root, "packages/a");
    writeTsconfig(root, "packages/a", ["src/**/*.ts"]);
    writeFile(root, "packages/a/src/index.ts", "export const a = 1;\n");
    const base = registry([tree("packages/a")]);

    const empty: ArchRegistry = { ...base, treeLayers: [] };
    const duplicate: ArchRegistry = { ...base, treeLayers: ["runtime", "runtime"] };
    const unknown: ArchRegistry = {
      ...base,
      trees: base.trees.map((entry) => ({ ...entry, layer: "does-not-exist" })),
    };

    expect(coverageProblems(empty, root).map((problem) => problem.code)).toContain(
      "tree-layers-empty",
    );
    expect(coverageProblems(duplicate, root).map((problem) => problem.code)).toContain(
      "tree-layer-duplicate",
    );
    expect(coverageProblems(unknown, root).map((problem) => problem.code)).toContain(
      "tree-layer-unknown",
    );
  });

  it("accepts a package that is a tree with an analyzed source file", () => {
    const root = tempRepo();
    coveredPackage(root);
    expect(coverageProblems(registry([tree("packages/a")]), root)).toEqual([]);
  });

  it("ignores workspace files for generic coverage and flags declared unlisted packages", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFileSync(
      join(root, "pnpm-workspace.yaml"),
      'packages: ["packages/*", "tools/*"]\n',
      "utf8",
    );
    writePackage(root, "tools/new-package");
    writeTsconfig(root, "tools/new-package", ["src/**/*.ts"]);
    writeFile(root, "tools/new-package/src/index.ts", "export const fresh = 1;\n");

    // pnpm-workspace/package.json discovery must not feed generic coverage:
    // without a declared package model, only tree roots are checked.
    expect(coverageProblems(registry([tree("packages/a")]), root)).toEqual([]);

    const problems = coverageProblems(
      registry([tree("packages/a")], {
        packageModel: { packages: ["packages/a", "tools/new-package"] },
      }),
      root,
    );
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "package-unlisted",
        message: expect.stringContaining('"tools/new-package"'),
      }),
    );
  });

  it("ignores generated coverage only at the tree root, never a nested source folder", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/coverage/generated.js", "generated output\n");
    writeFile(root, "packages/a/coverage-tmp/generated.js", "generated output\n");
    writeFile(root, "packages/a/src/coverage/helper.ts", "export const helper = 1;\n");
    writeTsconfig(root, "packages/a", ["src/a.ts"]);
    const base = tree("packages/a");

    expect(enumeratedTreeFiles(base, root)).toContain("packages/a/src/coverage/helper.ts");
    expect(enumeratedTreeFiles(base, root)).not.toContain("packages/a/coverage/generated.js");
    expect(enumeratedTreeFiles(base, root)).not.toContain("packages/a/coverage-tmp/generated.js");
    expect(coverageProblems(registry([base]), root)).toContainEqual(
      expect.objectContaining({
        code: "source-file-uncovered",
        message: expect.stringContaining('"packages/a/src/coverage/helper.ts"'),
      }),
    );
    expect(
      coverageProblems(
        registry([{ ...base, include: ["src/coverage/**/*.ts"], exclude: [] } as ArchTree]),
        root,
      ),
    ).toEqual([]);
  });

  it("fails closed on a declared package without a matching tree, even with an exemption", () => {
    const root = tempRepo();
    coveredPackage(root);
    writePackage(root, "packages/unlisted");

    // The same on-disk workspace package is invisible without a package model;
    // declaring it in the model is what makes the gate fail closed.
    expect(coverageProblems(registry([tree("packages/a")]), root)).toEqual([]);

    const problems = coverageProblems(
      registry([tree("packages/a")], {
        packageModel: { packages: ["packages/a", "packages/unlisted"] },
      }),
      root,
    );
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "package-unlisted",
        message: expect.stringContaining('"packages/unlisted"'),
      }),
    );
    expect(problems.find((problem) => problem.code === "package-unlisted")?.message).toContain(
      'declare a tree with root "packages/unlisted"',
    );
    expect(problems.find((problem) => problem.code === "package-unlisted")?.message).not.toContain(
      "exemption",
    );

    const exempted = coverageProblems(
      registry([tree("packages/a")], {
        packageModel: { packages: ["packages/a", "packages/unlisted"] },
        coverageExemptions: [
          { root: "packages/unlisted", reason: "deferred fixture", deferredTo: "S3" },
        ],
      }),
      root,
    );
    expect(exempted.map((problem) => problem.code)).toContain("package-unlisted");
  });

  it("accepts an imported component and fails an unimported one", () => {
    const imported = tempRepo();
    coveredPackage(imported);
    writeFile(
      imported,
      "packages/a/src/main.ts",
      'import App from "./App.svelte";\nexport const app = App;\n',
    );
    writeFile(imported, "packages/a/src/App.svelte", "<template-only />\n");
    const componentTree: ArchTree = {
      ...tree("packages/a"),
      adapters: [SVELTE_COMPONENT],
    };

    expect(coverageProblems(registry([componentTree]), imported)).toEqual([]);

    const orphaned = tempRepo();
    coveredPackage(orphaned);
    writeFile(
      orphaned,
      "packages/a/src/main.ts",
      'import App from "./App.svelte";\nexport const app = App;\n',
    );
    writeFile(orphaned, "packages/a/src/App.svelte", "<template-only />\n");
    writeFile(orphaned, "packages/a/src/Orphan.svelte", "<template-only />\n");

    const problems = coverageProblems(registry([componentTree]), orphaned);
    expect(problems).toEqual([
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/Orphan.svelte"'),
      }),
      expect.objectContaining({
        code: "component-file-uncovered",
        message: expect.stringContaining('"packages/a/src/Orphan.svelte"'),
      }),
    ]);
  });

  it("clears a declared web component adapter only through verified component coverage", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(
      root,
      "packages/a/src/main.ts",
      'import View from "./View.vue";\nexport const view = View;\n',
    );
    writeFile(
      root,
      "packages/a/src/View.vue",
      '<script lang="ts">\nconst view = 1;\n</script>\n<template><div /></template>\n',
    );
    const componentTree: ArchTree = {
      ...tree("packages/a"),
      adapters: [{ id: "vue", extension: ".vue", role: "component", parser: "script-block" }],
    };

    expect(coverageProblems(registry([componentTree]), root)).toEqual([]);

    // The declaration alone cannot clear the source lane when its parser kind
    // is not registered in the registry used to validate coverage.
    const unregisteredTree: ArchTree = {
      ...componentTree,
      adapters: [{ id: "vue", extension: ".vue", role: "component", parser: "custom-vue" }],
    };
    expect(coverageProblems(registry([unregisteredTree]), root)).toContainEqual(
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/View.vue"'),
      }),
    );

    // An unimported component is not a graph node, so the component lane and
    // the unclassified-source lane both keep it closed.
    writeFile(root, "packages/a/src/Other.vue", "<template><div /></template>\n");
    const orphanProblems = coverageProblems(registry([componentTree]), root);
    expect(orphanProblems).toEqual([
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/Other.vue"'),
      }),
      expect.objectContaining({
        code: "component-file-uncovered",
        message: expect.stringContaining('"packages/a/src/Other.vue"'),
      }),
    ]);
  });

  it("still accepts an imported component when an unrelated one is excluded with a reason", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(
      root,
      "packages/a/src/main.ts",
      'import App from "./App.svelte";\nexport const app = App;\n',
    );
    writeFile(root, "packages/a/src/App.svelte", "<template-only />\n");
    writeFile(root, "packages/a/src/orphan/Orphan.svelte", "<template-only />\n");
    const componentTree: ArchTree = {
      ...tree("packages/a"),
      adapters: [SVELTE_COMPONENT],
      exclude: [{ glob: "src/orphan/**", reason: "fixture components live outside the app graph" }],
    };

    expect(coverageProblems(registry([componentTree]), root)).toEqual([]);
  });

  it("accepts a recorded exemption and rejects a missing reason", () => {
    const root = tempRepo();
    coveredPackage(root);
    writePackage(root, "packages/deferred");

    const accepted = registry([tree("packages/a")], {
      coverageExemptions: [{ root: "packages/deferred", reason: "S3 rollout", deferredTo: "S3" }],
    });
    expect(coverageProblems(accepted, root)).toEqual([]);

    const missingReason = registry([tree("packages/a")], {
      coverageExemptions: [{ root: "packages/deferred", reason: "  ", deferredTo: "S3" }],
    });
    expect(coverageProblems(missingReason, root).map((problem) => problem.code)).toContain(
      "coverage-exemption-reason-missing",
    );
  });

  it("requires a known rollout slice on every coverage exemption", () => {
    const root = tempRepo();
    coveredPackage(root);
    writePackage(root, "packages/deferred");

    const missing = registry([tree("packages/a")], {
      coverageExemptions: [
        { root: "packages/deferred", reason: "deferred", deferredTo: "" as never },
      ],
    });
    expect(coverageProblems(missing, root).map((problem) => problem.code)).toContain(
      "coverage-exemption-deferred-to-missing",
    );

    const unknown = registry([tree("packages/a")], {
      coverageExemptions: [
        { root: "packages/deferred", reason: "deferred", deferredTo: "S9" as never },
      ],
    });
    expect(coverageProblems(unknown, root).map((problem) => problem.code)).toContain(
      "coverage-exemption-deferred-to-unknown",
    );
  });

  it("rejects a tree exclusion without a reason or with a vacuous glob", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/test/flow.test.ts", "export const flow = 1;\n");
    const base = tree("packages/a");

    const blankReason = {
      ...base,
      exclude: [{ glob: "test/**", reason: "  " }],
    };
    expect(
      coverageProblems(registry([blankReason]), root).map((problem) => problem.code),
    ).toContain("tree-exclude-reason-missing");

    for (const glob of ["**", "**/*", "*"]) {
      const vacuous = { ...base, exclude: [{ glob, reason: "everything" }] };
      expect(
        coverageProblems(registry([vacuous]), root).map((problem) => problem.code),
        glob,
      ).toContain("tree-exclude-vacuous");
    }

    const escaping = { ...base, exclude: [{ glob: "../outside/**", reason: "escape" }] };
    expect(coverageProblems(registry([escaping]), root).map((problem) => problem.code)).toContain(
      "tree-glob-invalid",
    );
  });

  it("excludes tsconfig-derived files from both analysis and coverage", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/src/generated/schema.ts", "export const schema = 1;\n");
    const excluded: ArchTree = {
      ...tree("packages/a"),
      exclude: [{ glob: "src/generated/**", reason: "generated source is not hand-authored" }],
    };
    const registryWithExclusion = registry([excluded]);

    expect(analyzedTreeFiles(excluded, root)).toEqual(["packages/a/src/a.ts"]);
    expect(coverageProblems(registryWithExclusion, root)).toEqual([]);

    const graph = buildRuleGraph({
      projectRoot: root,
      tsconfig: treeTsconfigPath(root, excluded),
      manifest: treeManifest(registryWithExclusion, excluded),
      include: treeIncludeGlobs(excluded),
      exclude: treeExcludeGlobs(excluded),
      sourceExtensions: treeSourceExtensions(excluded),
    });
    expect(graph.files.map((file) => file.path)).toEqual(["packages/a/src/a.ts"]);
  });

  it("fails a source file outside the analyzed set and clears it three ways", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/test/flow.test.ts", "export const flow = 1;\n");
    const base = tree("packages/a");

    const problems = coverageProblems(registry([base]), root);
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "source-file-uncovered",
        message: expect.stringContaining('"packages/a/test/flow.test.ts"'),
      }),
    );
    expect(analyzedTreeFiles(base, root)).toEqual(["packages/a/src/a.ts"]);

    // 1) include brings it into the analyzed set (D4's mechanism).
    const included = { ...base, include: ["test/**/*.ts"] };
    expect(coverageProblems(registry([included]), root)).toEqual([]);
    expect(analyzedTreeFiles(included, root)).toEqual([
      "packages/a/src/a.ts",
      "packages/a/test/flow.test.ts",
    ]);

    // 2) a tree exclude records the deliberate omission.
    expect(
      coverageProblems(
        registry([{ ...base, exclude: [{ glob: "test/**", reason: "flat test folder" }] }]),
        root,
      ),
    ).toEqual([]);

    // 3) a repo-level sourceOutOfScope record with a reason.
    expect(
      coverageProblems(
        registry([base], {
          sourceOutOfScope: [{ path: "packages/a/test/**", reason: "cross-cutting fixtures" }],
        }),
        root,
      ),
    ).toEqual([]);
  });

  it("rejects a sourceOutOfScope glob that eclipses a tree root", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/generated/schema.ts", "export const schema = 1;\n");
    const base = tree("packages/a");

    // The S1 review's probe: `packages/a/**` cleared every uncovered file in
    // the tree, so the static guard must reject the entry itself.
    const problems = coverageProblems(
      registry([base], {
        sourceOutOfScope: [{ path: "packages/a/**", reason: "probe: any prose" }],
      }),
      root,
    );
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "source-out-of-scope-vacuous",
        message: expect.stringContaining('tree root "packages/a"'),
      }),
    );
    // The rejected entry cannot clear: the uncovered file is still reported.
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "source-file-uncovered",
        message: expect.stringContaining('"packages/a/generated/schema.ts"'),
      }),
    );

    // A narrow subtree record remains the legal clearing path.
    expect(
      coverageProblems(
        registry([base], {
          sourceOutOfScope: [{ path: "packages/a/generated/**", reason: "generated schema" }],
        }),
        root,
      ),
    ).toEqual([]);
  });

  it("fails a missing tree root and a missing source adapter", () => {
    const root = tempRepo();
    coveredPackage(root);

    const missingRoot = coverageProblems(registry([tree("packages/absent")]), root);
    expect(missingRoot.map((problem) => problem.code)).toContain("tree-root-missing");

    const rootWithoutTsconfig = tempRepo();
    writePackage(rootWithoutTsconfig, "packages/a");
    const problems = coverageProblems(registry([tree("packages/a")]), rootWithoutTsconfig);
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "tree-tsconfig-missing",
        message: expect.stringContaining('no source adapter configured for tree "a"'),
      }),
    );
  });

  it("rejects overlapping and duplicate tree roots", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/nested/src/n.ts", "export const n = 1;\n");
    writeTsconfig(root, "packages/a/nested", ["src/**/*.ts"]);

    const overlap = coverageProblems(
      registry([tree("packages/a", "a"), tree("packages/a/nested", "nested")]),
      root,
    );
    expect(overlap.map((problem) => problem.code)).toContain("tree-root-overlap");

    const duplicate = coverageProblems(
      registry([tree("packages/a", "one"), tree("packages/a", "two")]),
      root,
    );
    expect(duplicate.map((problem) => problem.code)).toContain("tree-root-duplicate");
  });

  it("fails when the tsconfig analyzes a file outside the tree root", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/neighbor/src/neighbor.ts", "export const neighbor = 1;\n");
    writeTsconfig(root, "packages/a", ["src/**/*.ts", "../neighbor/src/**/*.ts"]);
    const base = tree("packages/a");

    expect(analyzedTreeFiles(base, root)).toContain("packages/neighbor/src/neighbor.ts");
    expect(coverageProblems(registry([base]), root)).toContainEqual(
      expect.objectContaining({
        code: "source-file-outside-tree-root",
        message: expect.stringContaining('"packages/neighbor/src/neighbor.ts"'),
      }),
    );
  });

  it("enumerates symlinked entries like the graph and terminates on symlink cycles", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/b/src/b.ts", "export const b = 1;\n");
    writeSymlink(root, "packages/a/linked", "../b/src");
    // A link back to an ancestor must terminate rather than recurse forever.
    writeSymlink(root, "packages/a/src/loop", "..");
    const base = tree("packages/a");

    expect(enumeratedTreeFiles(base, root)).toEqual([
      "packages/a/linked/b.ts",
      "packages/a/src/a.ts",
    ]);
    expect(coverageProblems(registry([base]), root)).toContainEqual(
      expect.objectContaining({
        code: "source-file-uncovered",
        message: expect.stringContaining('"packages/a/linked/b.ts"'),
      }),
    );

    // The documented clearing path works for the symlinked folder too.
    expect(coverageProblems(registry([{ ...base, include: ["linked/**/*.ts"] }]), root)).toEqual(
      [],
    );
  });

  it("fails loudly on a symlink it cannot resolve instead of skipping it", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeSymlink(root, "packages/a/src/broken.ts", "./missing.ts");

    expect(() => coverageProblems(registry([tree("packages/a")]), root)).toThrow(/broken symlink/);
  });

  it("keeps glob matching inside path segments", () => {
    expect(matchesAnyGlob(["scripts/**"], "scripts/check.ts")).toBe(true);
    expect(matchesAnyGlob(["scripts/**"], "packages/scripts/check.ts")).toBe(false);
    expect(matchesAnyGlob(["*.config.ts"], "vitest.config.ts")).toBe(true);
    expect(matchesAnyGlob(["*.config.ts"], "packages/app/vitest.config.ts")).toBe(false);
    expect(
      matchesAnyGlob(["packages/dashboard/**/*.svelte"], "packages/dashboard/src/App.svelte"),
    ).toBe(true);
  });

  it("inventories path-only files as covered source and fails unclassified source-like files closed", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/src/tool.py", 'import missing\nprint("x")\n');
    const base = tree("packages/a");
    const withPathOnly: ArchTree = { ...base, adapters: [PATH_ONLY_PYTHON] };

    const unclassified = coverageProblems(registry([base]), root);
    expect(unclassified).toContainEqual(
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/tool.py"'),
      }),
    );
    expect(coverageProblems(registry([withPathOnly]), root)).toEqual([]);
    expect(
      coverageProblems(
        registry([base], {
          sourceOutOfScope: [{ path: "packages/a/src/tool.py", reason: "generated fixture" }],
        }),
        root,
      ),
    ).toEqual([]);
    expect(
      coverageProblems(
        registry([
          {
            ...base,
            exclude: [{ glob: "src/tool.py", reason: "generated fixture source" }],
          },
        ]),
        root,
      ),
    ).toEqual([]);

    writeFile(root, "packages/a/src/kernel.rs", "fn main() {}\n");
    expect(coverageProblems(registry([withPathOnly]), root)).toContainEqual(
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/kernel.rs"'),
      }),
    );
    writeFile(root, "packages/a/src/tool.md", "# notes\n");
    expect(
      coverageProblems(registry([withPathOnly]), root).map((problem) => problem.message),
    ).not.toContain(expect.stringContaining("tool.md"));

    const manifest = registry([withPathOnly]);
    const graph = buildRuleGraph({
      projectRoot: root,
      tsconfig: treeTsconfigPath(root, withPathOnly),
      manifest: treeManifest(manifest, withPathOnly),
      include: treeIncludeGlobs(withPathOnly),
      exclude: treeExcludeGlobs(withPathOnly),
      sourceExtensions: treeSourceExtensions(withPathOnly),
      adapters: [PATH_ONLY_PYTHON],
      treeRoot: withPathOnly.root,
    });
    expect(graph.files.map((file) => file.path)).toEqual([
      "packages/a/src/a.ts",
      "packages/a/src/tool.py",
    ]);
    expect(graph.edges).toEqual([]);
    expect(graph.resolutionErrors).toEqual([]);
    expect(graph.recordedImports).toEqual([]);
  });

  it("fails closed on unclassified web source unless a path-only adapter classifies it", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/src/App.jsx", "export const App = () => null;\n");
    writeFile(root, "packages/a/src/View.vue", "<template><div /></template>\n");
    writeFile(root, "packages/a/src/Page.astro", "---\nconst page = 1;\n---\n");
    writeFile(root, "packages/a/src/Doc.mdx", "# doc\n");
    const base = tree("packages/a");

    const problems = coverageProblems(registry([base]), root);
    for (const file of ["App.jsx", "View.vue", "Page.astro", "Doc.mdx"]) {
      expect(problems).toContainEqual(
        expect.objectContaining({
          code: "source-file-unclassified",
          message: expect.stringContaining(`"packages/a/src/${file}"`),
        }),
      );
    }

    const classified: ArchTree = {
      ...base,
      adapters: [
        { id: "jsx", extension: ".jsx", role: "path-only" },
        { id: "vue", extension: ".vue", role: "path-only" },
        { id: "astro", extension: ".astro", role: "path-only" },
        { id: "mdx", extension: ".mdx", role: "path-only" },
      ],
    };
    expect(coverageProblems(registry([classified]), root)).toEqual([]);
  });

  it("does not let asset or component adapters clear unclassified source coverage", () => {
    const root = tempRepo();
    coveredPackage(root);
    writeFile(root, "packages/a/src/tool.py", 'import missing\nprint("x")\n');
    const base = tree("packages/a");

    const assetTree: ArchTree = {
      ...base,
      adapters: [{ id: "pyasset", extension: ".py", role: "asset" }],
    };
    expect(coverageProblems(registry([assetTree]), root)).toContainEqual(
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/tool.py"'),
      }),
    );

    const componentTree: ArchTree = {
      ...base,
      adapters: [
        { id: "pycomponent", extension: ".py", role: "component", parser: "script-block" },
      ],
    };
    const componentProblems = coverageProblems(registry([componentTree]), root);
    expect(componentProblems).toContainEqual(
      expect.objectContaining({
        code: "source-file-unclassified",
        message: expect.stringContaining('"packages/a/src/tool.py"'),
      }),
    );
    // Component coverage remains its own separate failure surface.
    expect(componentProblems).toContainEqual(
      expect.objectContaining({
        code: "component-file-uncovered",
        message: expect.stringContaining('"packages/a/src/tool.py"'),
      }),
    );
  });

  it("rejects an explicitly declared missing tsconfig on a path-only tree", () => {
    const root = tempRepo();
    writeFile(root, "service/tool.py", "print('x')\n");
    const pathOnlyTree: ArchTree = {
      ...tree("service", "service"),
      tsconfig: "service/missing.json",
      adapters: [PATH_ONLY_PYTHON],
    };
    expect(coverageProblems(registry([pathOnlyTree]), root)).toContainEqual(
      expect.objectContaining({
        code: "tree-tsconfig-missing",
        message: expect.stringContaining('"service/missing.json"'),
      }),
    );
  });

  it("runs a path-only tree without a tsconfig and inventories its files", () => {
    const root = tempRepo();
    writeFile(root, "service/tool.py", "import missing\n");
    const { tsconfig: _omitted, ...pathOnlyBase } = tree("service", "service");
    const pathOnlyTree: ArchTree = {
      ...pathOnlyBase,
      adapters: [PATH_ONLY_PYTHON],
    };
    const manifest = registry([pathOnlyTree]);
    expect(coverageProblems(manifest, root)).toEqual([]);

    const graph = buildRuleGraph({
      projectRoot: root,
      manifest: treeManifest(manifest, pathOnlyTree),
      adapters: [PATH_ONLY_PYTHON],
      treeRoot: pathOnlyTree.root,
    });
    expect(graph.files.map((file) => file.path)).toEqual(["service/tool.py"]);
    expect(graph.stats).toEqual({
      files: 1,
      edges: 0,
      valueEdges: 0,
      typeEdges: 0,
      recordedImports: 0,
      resolutionErrors: 0,
    });
    expect(graph.recordedImports).toEqual([]);
    expect(graph.resolutionErrors).toEqual([]);
  });
});
