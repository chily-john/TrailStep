import { findRepoRoot } from "@mountain/arch";
import {
  type ArchTree,
  type LanguageAdapter,
  manifestProblems,
  treeAdapters,
  treeComponentExtensions,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeLayerProblems,
  treeSourceExtensions,
  treeTsconfigPath,
} from "@mountain/policy";
import { describe, expect, it } from "vitest";
import { type ArchRegistry, manifest, type RankGroup, treeManifest } from "./manifest.js";
import {
  CORE_TREE,
  CREATE_FLOWS_TREE,
  FACTORY_ARCH_TREE,
  TREE_LAYERS,
} from "./trailstep-manifest.js";

const REPO_ROOT = findRepoRoot();

function withTreeNodeDispatchers(id: string, dispatchers: readonly string[]): ArchRegistry {
  return {
    ...manifest,
    trees: manifest.trees.map((tree) => (tree.id === id ? { ...tree, dispatchers } : tree)),
  };
}

function withTreeNodeAdapters(id: string, adapters: readonly LanguageAdapter[]): ArchRegistry {
  return {
    ...manifest,
    trees: manifest.trees.map((tree) => (tree.id === id ? { ...tree, adapters } : tree)),
  };
}

const MARKDOWN_RAW: LanguageAdapter = {
  id: "markdown-raw",
  extension: ".md",
  query: "?raw",
  role: "asset",
};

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
    expect(policy.dispatchers).toEqual([]);
    expect(policy.docUri).toBe(manifest.docUri);

    // No registry surface leaks into the object a rule receives.
    expect(Object.hasOwn(policy, "trees")).toBe(false);
    expect(Object.hasOwn(policy, "coverageExemptions")).toBe(false);
    expect(Object.hasOwn(policy, "sourceOutOfScope")).toBe(false);
    expect(Object.hasOwn(policy, "gate")).toBe(false);
    expect(Object.hasOwn(policy, "include")).toBe(false);
    // Adapters are resolution data, not rule input: `treeManifest()` must not
    // copy them, or a rule could branch on a declared non-TS surface.
    expect(Object.hasOwn(policy, "adapters")).toBe(false);
    // Tree layers are repo configuration: a per-tree rule must not read them.
    expect(Object.hasOwn(policy, "treeLayers")).toBe(false);
  });

  it("keeps the core tree's merged manifest equal to the historical top-level values", () => {
    const policy = treeManifest(manifest, CORE_TREE);

    // Identity, not deep equality: the top-level compatibility surface and the
    // registry entry are the same objects, so they cannot drift.
    expect(policy.ranks).toEqual(manifest.ranks);
    expect(policy.unrankedGroups).toEqual(manifest.unrankedGroups);
    expect(policy.typeOnlyFamilies).toEqual(manifest.typeOnlyFamilies);
    expect(policy.contractFamilyRoots).toEqual(manifest.contractFamilyRoots);
    expect(policy.conventions).toEqual(manifest.conventions);
    expect(policy.dispatchers).toEqual(manifest.dispatchers ?? []);
    expect(policy.docUri).toBe(manifest.docUri);
  });

  it("gives every generated package tree an explicit dispatcher list", () => {
    const generated = manifest.trees.filter((tree) => !["core", "arch", "cli"].includes(tree.id));
    expect(generated.length).toBeGreaterThan(0);
    for (const tree of generated) {
      const declared = (tree as { readonly dispatchers?: readonly string[] }).dispatchers;
      expect(declared, tree.id).toBeDefined();
      if (tree.id === "flows") {
        // A6 declares the story dispatcher and PF5 the planning-checkpoint
        // dispatcher; report.test.ts pins both by content.
        expect(declared).toEqual([
          "mountain/flows/src/feature-implementation/steps/story/story-router",
          "mountain/flows/src/feature-implementation/steps/strategy/planning-checkpoint",
        ]);
        continue;
      }
      expect(declared, tree.id).toEqual([]);
    }
  });

  it("accepts a dispatcher folder inside its own tree", () => {
    const valid = withTreeNodeDispatchers("arch", ["mountain/arch/src"]);
    expect(manifestProblems(valid, REPO_ROOT)).toEqual([]);
  });

  it("rejects malformed, outside-tree, missing and duplicate dispatchers", () => {
    const codes = (dispatchers: readonly string[]): readonly string[] =>
      manifestProblems(withTreeNodeDispatchers("arch", dispatchers), REPO_ROOT).map(
        (problem) => problem.code,
      );

    expect(codes([""])).toContain("dispatcher-invalid");
    expect(codes(["/mountain/arch/src"])).toContain("dispatcher-invalid");
    expect(codes(["mountain/arch/src/../core"])).toContain("dispatcher-invalid");
    expect(codes(["engine/core/src"])).toContain("dispatcher-root-missing");
    expect(codes(["mountain/arch/src/does-not-exist"])).toContain("dispatcher-root-missing");
    expect(codes(["mountain/arch/src", "mountain/arch/src"])).toContain("dispatcher-duplicate");
  });

  it("declares the create-flows markdown asset adapter", () => {
    expect(CREATE_FLOWS_TREE.adapters).toEqual([
      { id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" },
    ]);
    expect(treeAdapters(CREATE_FLOWS_TREE)).toEqual([MARKDOWN_RAW]);
    expect(treeAdapters(CORE_TREE)).toEqual([]);
  });

  it("declares the dashboard svelte component adapter and no `.svelte` scope record", () => {
    const dashboard = manifest.trees.find((tree) => tree.id === "dashboard");
    expect(treeAdapters(dashboard as ArchTree)).toEqual([
      { id: "svelte", extension: ".svelte", role: "component", parser: "script-block" },
    ]);
    // Every other generated tree stays TS-only; create-flows keeps its asset.
    expect(
      manifest.trees
        .filter((tree) => tree.id !== "dashboard")
        .flatMap((tree) => treeAdapters(tree).map((adapter) => adapter.extension)),
    ).toEqual([".md"]);
    // The adapter is the resolution mechanism; the old scope record is gone.
    expect(manifest.sourceOutOfScope.some((entry) => entry.path.includes(".svelte"))).toBe(false);
    expect(treeComponentExtensions(manifest.trees)).toEqual([".svelte"]);
  });

  it("fails closed on malformed adapter declarations", () => {
    const codes = (adapters: readonly LanguageAdapter[]): readonly string[] =>
      manifestProblems(withTreeNodeAdapters("arch", adapters), REPO_ROOT).map(
        (problem) => problem.code,
      );

    expect(codes([MARKDOWN_RAW])).toEqual([]);
    expect(codes([{ ...MARKDOWN_RAW, id: "Markdown_Raw" }])).toContain("tree-adapter-id-invalid");
    expect(codes([MARKDOWN_RAW, { ...MARKDOWN_RAW, query: "?url" }])).toContain(
      "tree-adapter-id-duplicate",
    );
    expect(codes([{ ...MARKDOWN_RAW, extension: "md" }])).toContain(
      "tree-adapter-extension-invalid",
    );
    expect(codes([{ ...MARKDOWN_RAW, extension: ".MD" }])).toContain(
      "tree-adapter-extension-invalid",
    );
    expect(codes([{ ...MARKDOWN_RAW, extension: ".ts" }])).toContain(
      "tree-adapter-extension-overlap",
    );
    expect(codes([{ ...MARKDOWN_RAW, query: "raw" }])).toContain("tree-adapter-query-invalid");
    expect(codes([{ ...MARKDOWN_RAW, query: "?a/b" }])).toContain("tree-adapter-query-invalid");
    expect(
      codes([
        MARKDOWN_RAW,
        { id: "markdown-raw-copy", extension: ".md", query: "?raw", role: "asset" },
      ]),
    ).toContain("tree-adapter-overlap");
    expect(codes([{ ...MARKDOWN_RAW, role: "bogus" } as unknown as LanguageAdapter])).toContain(
      "tree-adapter-role-invalid",
    );
    expect(codes([{ id: "svelte", extension: ".svelte", role: "component" }])).toContain(
      "tree-adapter-parser-missing",
    );
    expect(
      codes([
        {
          id: "svelte",
          extension: ".svelte",
          role: "component",
          parser: "unknown" as never,
        },
      ]),
    ).toContain("tree-adapter-parser-unknown");
    expect(codes([{ ...MARKDOWN_RAW, parser: "script-block" }])).toContain(
      "tree-adapter-parser-forbidden",
    );
    expect(codes([{ ...MARKDOWN_RAW, include: [] }])).toContain("tree-adapter-glob-empty");
    expect(codes([{ ...MARKDOWN_RAW, include: [""] }])).toContain("tree-adapter-glob-empty");
    expect(codes([{ ...MARKDOWN_RAW, include: ["../escape/**"] }])).toContain(
      "tree-adapter-glob-invalid",
    );
    expect(codes([{ ...MARKDOWN_RAW, include: ["**"] }])).toContain("tree-adapter-glob-vacuous");
    expect(codes([{ ...MARKDOWN_RAW, include: ["src/**"] }])).toEqual([]);
    // Path-only declarations are valid inventory data; query and parser are
    // forbidden on them because they neither resolve imports nor parse code.
    const pathOnly: LanguageAdapter = {
      id: "python",
      extension: ".py",
      role: "path-only",
    };
    expect(codes([pathOnly])).toEqual([]);
    expect(codes([{ ...pathOnly, query: "?raw" }])).toContain("tree-adapter-query-forbidden");
    expect(codes([{ ...pathOnly, parser: "script-block" }])).toContain(
      "tree-adapter-parser-forbidden",
    );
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
      root: "engine/provider-pi/src/provider-pi",
      targetGroup: "provider-pi",
    } satisfies RankGroup;
    expect(group.name).toBe("provider-pi");

    // Runtime evidence: the arch tree declares a non-core group and the
    // validator accepts it against the real tree.
    expect(FACTORY_ARCH_TREE.unrankedGroups[0]?.name).toBe("src");
    expect(manifestProblems(manifest, REPO_ROOT)).toEqual([]);
  });

  it("rejects a non-core group name that is not kebab-case", () => {
    const broken = {
      ...manifest,
      trees: manifest.trees.map((tree) =>
        tree.id === "arch"
          ? {
              ...tree,
              unrankedGroups: tree.unrankedGroups.map((group, index) =>
                index === 0 ? { ...group, name: "Factory_Arch" } : group,
              ),
            }
          : tree,
      ),
    } as ArchRegistry;
    const codes = manifestProblems(broken, REPO_ROOT).map((problem) => problem.code);
    expect(codes).toContain("group-name-invalid");
  });

  it("declares the project layer ladder as data and names one layer per tree", () => {
    expect(TREE_LAYERS).toEqual([
      "checker-policy",
      "checker",
      "runtime",
      "surfaces",
      "transport",
      "products",
      "trailleap",
      "mountain",
      "policy",
      "legacy",
    ]);
    expect(manifest.treeLayers).toBe(TREE_LAYERS);
    for (const tree of manifest.trees) {
      expect(manifest.treeLayers, tree.id).toContain(tree.layer);
    }
    expect(treeLayerProblems(manifest)).toEqual([]);
    // The config drives the relation, not a hardcoded index: the same trees
    // reordered are still valid data.
    expect(treeLayerProblems({ ...manifest, treeLayers: [...TREE_LAYERS].reverse() })).toEqual([]);
  });

  it("fails closed on an empty, duplicate, malformed or unknown layer", () => {
    expect(
      treeLayerProblems({ ...manifest, treeLayers: [] }).map((problem) => problem.code),
    ).toEqual(expect.arrayContaining(["tree-layers-empty", "tree-layer-unknown"]));
    expect(
      treeLayerProblems({ ...manifest, treeLayers: [...TREE_LAYERS, "runtime"] }).map(
        (problem) => problem.code,
      ),
    ).toContain("tree-layer-duplicate");
    expect(
      treeLayerProblems({ ...manifest, treeLayers: [...TREE_LAYERS, "Not_Kebab"] }).map(
        (problem) => problem.code,
      ),
    ).toContain("tree-layer-name-invalid");
    expect(
      treeLayerProblems({
        ...manifest,
        trees: manifest.trees.map((tree) =>
          tree.id === "core" ? { ...tree, layer: "does-not-exist" } : tree,
        ),
      }).map((problem) => problem.code),
    ).toContain("tree-layer-unknown");
  });

  it("rejects an empty tree registry", () => {
    const codes = manifestProblems({ ...manifest, trees: [] }, REPO_ROOT).map(
      (problem) => problem.code,
    );
    expect(codes).toContain("trees-empty");
    expect(codes).not.toContain("tree-core-missing");
  });

  it("resolves the default tsconfig, include/exclude globs and source extensions", () => {
    expect(treeTsconfigPath("/repo", CORE_TREE)).toBe("/repo/engine/core/tsconfig.json");
    expect(treeTsconfigPath("/repo", { ...CORE_TREE, tsconfig: "tsconfig.core.json" })).toBe(
      "/repo/tsconfig.core.json",
    );
    expect(treeIncludeGlobs(CORE_TREE)).toEqual(["engine/core/test/**/*.ts"]);
    expect(treeExcludeGlobs(CORE_TREE)).toEqual([]);
    expect(treeSourceExtensions(CORE_TREE)).toEqual([".ts", ".tsx", ".mts", ".cts"]);
    expect(treeSourceExtensions({ ...CORE_TREE, sourceExtensions: [".ts"] })).toEqual([".ts"]);
  });
});
