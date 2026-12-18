import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot } from "../../repo/repo.js";
import { type ArchRegistry, manifest, treeManifest } from "../manifest.js";
import { buildRuleGraph } from "../rules/rules.js";
import type { ArchTree, LanguageAdapter } from "../trees/trees.js";
import {
  matchesAnyGlob,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeSourceExtensions,
  treeTsconfigPath,
} from "../trees/trees.js";
import {
  analyzedTreeFiles,
  coverageProblems,
  discoverWorkspacePackages,
  enumeratedTreeFiles,
} from "./coverage.js";

const REPO_ROOT = findRepoRoot();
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
    ...manifest.trees[0],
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
  options: Partial<Pick<ArchRegistry, "coverageExemptions" | "sourceOutOfScope">> = {},
): ArchRegistry {
  return {
    ...manifest,
    trees,
    coverageExemptions: options.coverageExemptions ?? [],
    sourceOutOfScope: options.sourceOutOfScope ?? [],
  };
}

const SVELTE_COMPONENT: LanguageAdapter = {
  id: "svelte",
  extension: ".svelte",
  role: "component",
  parser: "script-block",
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

  it("discovers a package under a new top-level workspace root instead of escaping the gate", () => {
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

    const problems = coverageProblems(registry([tree("packages/a")]), root);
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

  it("fails closed on an unlisted workspace package", () => {
    const root = tempRepo();
    coveredPackage(root);
    writePackage(root, "packages/unlisted");

    const problems = coverageProblems(registry([tree("packages/a")]), root);
    expect(problems).toContainEqual(
      expect.objectContaining({
        code: "package-unlisted",
        message: expect.stringContaining('"packages/unlisted"'),
      }),
    );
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
        code: "component-file-uncovered",
        message: expect.stringContaining('"packages/a/src/Orphan.svelte"'),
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
    expect(matchesAnyGlob(["*.config.ts"], "packages/core/vitest.config.ts")).toBe(false);
    expect(
      matchesAnyGlob(["packages/dashboard/**/*.svelte"], "packages/dashboard/src/App.svelte"),
    ).toBe(true);
  });

  it("pins the retired deferral set: every workspace package is a tree", () => {
    // S3 retires the eleven S0 deferrals by declaring their trees. The pin is
    // the empty set, deliberately: the exemption mechanism stays available (and
    // is exercised by the fixture tests above), but no real package is exempt.
    expect(manifest.coverageExemptions).toEqual([]);

    const packages = discoverWorkspacePackages(REPO_ROOT);
    expect(packages).toContain("factory/arch");
    const treeRoots = new Set(manifest.trees.map((tree) => tree.root));
    for (const packageRoot of packages) {
      expect(treeRoots.has(packageRoot), packageRoot).toBe(true);
    }
  });

  it("covers the real tree and agrees with the graph's analyzed file set", () => {
    expect(coverageProblems(manifest, REPO_ROOT)).toEqual([]);

    for (const registered of manifest.trees) {
      const graph = buildRuleGraph({
        projectRoot: REPO_ROOT,
        tsconfig: treeTsconfigPath(REPO_ROOT, registered),
        manifest: treeManifest(manifest, registered),
        include: treeIncludeGlobs(registered),
        exclude: treeExcludeGlobs(registered),
        sourceExtensions: treeSourceExtensions(registered),
      });
      expect(
        graph.files.map((file) => file.path),
        registered.id,
      ).toEqual(analyzedTreeFiles(registered, REPO_ROOT));
    }
  }, 60_000);
});
