import { describe, expect, it } from "vitest";
import { findRepoRoot } from "../repo/repo.js";
import { manifest, type RankGroup } from "./manifest.js";
import {
  CORE_TREE,
  FACTORY_ARCH_TREE,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeManifest,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./trees.js";
import { manifestProblems } from "./validation/validation.js";

const REPO_ROOT = findRepoRoot();

describe("tree registry", () => {
  it("merges the shared policy with the tree's own body", () => {
    const policy = treeManifest(manifest, FACTORY_ARCH_TREE);

    // Shared by reference: the rule table, budgets, exemptions and demotion
    // protocol are one object for every tree, so a per-tree fork is impossible.
    expect(policy.rules).toBe(manifest.rules);
    expect(policy.ruleOrder).toBe(manifest.ruleOrder);
    expect(policy.budgets).toBe(manifest.budgets);
    expect(policy.exemptions).toBe(manifest.exemptions);
    expect(policy.demotionProtocol).toBe(manifest.demotionProtocol);
    expect(policy.demotions).toBe(manifest.demotions);

    // The body is the tree's, not core's.
    expect(policy.ranks).toBe(FACTORY_ARCH_TREE.ranks);
    expect(policy.unrankedGroups).toBe(FACTORY_ARCH_TREE.unrankedGroups);
    expect(policy.typeOnlyFamilies).toBe(FACTORY_ARCH_TREE.typeOnlyFamilies);
    expect(policy.contractFamilyRoots).toBe(FACTORY_ARCH_TREE.contractFamilyRoots);
    expect(policy.conventions).toBe(FACTORY_ARCH_TREE.conventions);
    expect(policy.docUri).toBe(manifest.docUri);

    // No registry surface leaks into the object a rule receives.
    expect(Object.hasOwn(policy, "trees")).toBe(false);
    expect(Object.hasOwn(policy, "coverageExemptions")).toBe(false);
    expect(Object.hasOwn(policy, "sourceOutOfScope")).toBe(false);
    expect(Object.hasOwn(policy, "gate")).toBe(false);
    expect(Object.hasOwn(policy, "include")).toBe(false);
  });

  it("keeps the core tree's merged manifest equal to the historical top-level values", () => {
    const policy = treeManifest(manifest, CORE_TREE);

    // Identity, not deep equality: the top-level compatibility surface and the
    // registry entry are the same objects, so they cannot drift.
    expect(policy.ranks).toBe(manifest.ranks);
    expect(policy.unrankedGroups).toBe(manifest.unrankedGroups);
    expect(policy.typeOnlyFamilies).toBe(manifest.typeOnlyFamilies);
    expect(policy.contractFamilyRoots).toBe(manifest.contractFamilyRoots);
    expect(policy.conventions).toBe(manifest.conventions);
    expect(policy.docUri).toBe(manifest.docUri);
  });

  it("honours a tree-level docUri override without touching shared policy", () => {
    const policy = treeManifest(manifest, { ...FACTORY_ARCH_TREE, docUri: "viking://tree-doc" });
    expect(policy.docUri).toBe("viking://tree-doc");
    expect(policy.rules).toBe(manifest.rules);
  });

  it("accepts non-core group names without casts or any", () => {
    // Compile-time evidence: this literal satisfies the manifest's group type
    // with names that never existed in the closed core union. If the vocabulary
    // were still a union, this file would not typecheck.
    const group = {
      name: "provider-pi",
      root: "packages/provider-pi/src/provider-pi",
      targetGroup: "provider-pi",
    } satisfies RankGroup;
    expect(group.name).toBe("provider-pi");

    // Runtime evidence: the factory-arch tree declares a non-core group and the
    // validator accepts it against the real tree.
    expect(FACTORY_ARCH_TREE.unrankedGroups[0]?.name).toBe("src");
    expect(manifestProblems(manifest, REPO_ROOT)).toEqual([]);
  });

  it("rejects a non-core group name that is not kebab-case", () => {
    const broken = {
      ...manifest,
      trees: manifest.trees.map((tree) =>
        tree.id === "factory-arch"
          ? {
              ...tree,
              unrankedGroups: [{ ...tree.unrankedGroups[0], name: "Factory_Arch" }],
            }
          : tree,
      ),
    };
    const codes = manifestProblems(broken, REPO_ROOT).map((problem) => problem.code);
    expect(codes).toContain("group-name-invalid");
  });

  it("rejects an empty tree registry", () => {
    const codes = manifestProblems({ ...manifest, trees: [] }, REPO_ROOT).map(
      (problem) => problem.code,
    );
    expect(codes).toContain("trees-empty");
    expect(codes).toContain("tree-core-missing");
  });

  it("resolves the default tsconfig, include/exclude globs and source extensions", () => {
    expect(treeTsconfigPath("/repo", CORE_TREE)).toBe("/repo/packages/core/tsconfig.json");
    expect(treeTsconfigPath("/repo", { ...CORE_TREE, tsconfig: "tsconfig.core.json" })).toBe(
      "/repo/tsconfig.core.json",
    );
    expect(treeIncludeGlobs(CORE_TREE)).toEqual(["packages/core/test/**/*.ts"]);
    expect(treeExcludeGlobs(CORE_TREE)).toEqual([]);
    expect(treeSourceExtensions(CORE_TREE)).toEqual([".ts", ".tsx", ".mts", ".cts"]);
    expect(treeSourceExtensions({ ...CORE_TREE, sourceExtensions: [".ts"] })).toEqual([".ts"]);
  });
});
