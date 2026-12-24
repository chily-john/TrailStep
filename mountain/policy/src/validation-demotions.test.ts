import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ArchRegistry,
  type ArchTree,
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  manifestProblems,
  type RuleSpec,
  validateRuleModules,
} from "./index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(): { root: string; registry: ArchRegistry } {
  const root = mkdtempSync(join(tmpdir(), "arch-policy-validation-"));
  roots.push(root);
  mkdirSync(join(root, "packages/app/src/core"), { recursive: true });
  writeFileSync(join(root, "packages/app/tsconfig.json"), "{}\n", "utf8");
  const ranks = [
    {
      rank: 0,
      docGroups: ["core"],
      forbiddenPeers: [],
      groups: [{ name: "core", root: "packages/app/src/core", targetGroup: "core" }],
    },
  ] as const;
  const tree: ArchTree = {
    id: "app",
    layer: "app",
    root: "packages/app",
    tsconfig: "packages/app/tsconfig.json",
    gate: "block",
    ranks,
    unrankedGroups: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: DEFAULT_TREE_CONVENTIONS,
    facts: [],
    ruleHomes: [],
  };
  const rules = {
    G1: DEFAULT_RULE_PACK.G1,
    G2: DEFAULT_RULE_PACK.G2,
  };
  const registry: ArchRegistry = {
    schemaVersion: 1,
    treeLayers: ["app"],
    trees: [tree],
    ranks,
    unrankedGroups: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    docUri: "fixture://architecture",
    conventions: DEFAULT_TREE_CONVENTIONS,
    rules,
    ruleOrder: ["G1", "G2"],
    concepts: [],
    facts: [],
    ruleHomes: [],
    budgets: DEFAULT_BUDGETS,
    exemptions: [],
    testQuality: { reviewedOn: "2026-12-20", declarations: [] },
    demotionProtocol: { ...DEFAULT_DEMOTION_PROTOCOL, reviewedOn: "2026-12-20" },
    demotions: [],
    coverageExemptions: [],
    sourceOutOfScope: [],
    placementCounters: { exportsDenominator: "fixture exports", omitted: [] },
  };
  return { root, registry };
}

function baseDemotion() {
  return {
    rule: "G1",
    scope: { include: ["packages/app/**"] },
    from: "strict" as const,
    to: "report" as const,
    noiseCount: 10,
    reason: "reviewed measured noise",
    reviewedCommit: "abc1234",
    expiresAt: "2027-01-31",
  };
}

describe("scoped rule specs and demotions", () => {
  it("validates every tree id uniformly and rejects a seeded tree violation", () => {
    const { root, registry } = fixtureRoot();
    expect(manifestProblems(registry, root)).toEqual([]);
    const empty = { ...registry, trees: [] } as ArchRegistry;
    expect(manifestProblems(empty, root).map((problem) => problem.code)).toContain("trees-empty");
    const broken = {
      ...registry,
      trees: registry.trees.map((tree) => ({
        ...tree,
        ranks: [{ rank: -1, docGroups: ["core"], forbiddenPeers: [], groups: [] }],
      })),
    } as ArchRegistry;
    const codes = manifestProblems(broken, root).map((problem) => problem.code);
    expect(codes).toContain("rank-invalid");
  });

  it("rejects a missing or unsupported manifest schemaVersion fail-closed", () => {
    const { root, registry } = fixtureRoot();
    expect(
      manifestProblems({ ...registry, schemaVersion: 2 as never }, root).map((p) => p.code),
    ).toContain("manifest-version-unsupported");
    expect(
      manifestProblems({ ...registry, schemaVersion: undefined as never }, root).map((p) => p.code),
    ).toContain("manifest-version-missing");
  });

  it("accepts consumer-declared rule-home names and vocabulary, rejecting malformed entries", () => {
    const { root, registry } = fixtureRoot();
    const tree = registry.trees[0];
    if (tree === undefined) throw new Error("fixture registry must declare a tree");
    const home = { rule: "custom-rule", home: "packages/app/src/core/owner/owner.ts" };
    const withRuleHomes = (ruleHomes: readonly unknown[], vocabulary?: unknown): ArchRegistry =>
      ({
        ...registry,
        ...(vocabulary === undefined ? {} : { ruleHomeVocabulary: vocabulary }),
        trees: [{ ...tree, ruleHomes }],
      }) as unknown as ArchRegistry;

    expect(manifestProblems(withRuleHomes([home]), root)).toEqual([]);
    expect(manifestProblems(withRuleHomes([home], ["custom-rule"]), root)).toEqual([]);
    expect(
      manifestProblems(withRuleHomes([home], ["other-rule"]), root).map((p) => p.code),
    ).toContain("rule-home-rule-invalid");
    expect(
      manifestProblems(withRuleHomes([{ rule: "Bad_Rule", home: home.home }]), root).map(
        (p) => p.code,
      ),
    ).toContain("rule-home-rule-invalid");
    expect(
      manifestProblems(withRuleHomes([{ rule: "custom-rule", home: "/absolute.ts" }]), root).map(
        (p) => p.code,
      ),
    ).toContain("rule-home-path-invalid");
    expect(
      manifestProblems(withRuleHomes([home], ["Bad_Rule"]), root).map((p) => p.code),
    ).toContain("rule-home-vocabulary-invalid");
    expect(
      manifestProblems(
        withRuleHomes([
          { ...home, symbols: ["resolveCustomPath", "defaultCustomRoot"], allowOutsideTree: true },
        ]),
        root,
      ),
    ).toEqual([]);
    expect(
      manifestProblems(withRuleHomes([{ ...home, symbols: "not-an-array" }]), root).map(
        (p) => p.code,
      ),
    ).toContain("rule-home-symbols-invalid");
    expect(
      manifestProblems(withRuleHomes([{ ...home, symbols: ["not-an-identifier"] }]), root).map(
        (p) => p.code,
      ),
    ).toContain("rule-home-symbols-invalid");
    expect(
      manifestProblems(withRuleHomes([{ ...home, symbols: ["dup", "dup"] }]), root).map(
        (p) => p.code,
      ),
    ).toContain("rule-home-symbol-duplicate");
    expect(
      manifestProblems(withRuleHomes([{ ...home, allowOutsideTree: "yes" }]), root).map(
        (p) => p.code,
      ),
    ).toContain("rule-home-allow-outside-tree-invalid");
  });

  it("validates ruleModules through one shared policy helper", () => {
    const { root, registry } = fixtureRoot();
    const codes = (ruleModules: unknown) =>
      manifestProblems({ ...registry, ruleModules } as unknown as ArchRegistry, root).map(
        (problem) => problem.code,
      );
    expect(validateRuleModules(undefined)).toEqual({ specifiers: [], problems: [] });
    expect(validateRuleModules([" rules.mjs ", "tools/rules.mjs"])).toEqual({
      specifiers: ["rules.mjs", "tools/rules.mjs"],
      problems: [],
    });
    expect(codes(["rules.mjs"])).toEqual([]);
    expect(codes("rules.mjs")).toContain("rule-modules-invalid");
    for (const bad of ["", 42, "/absolute.mjs", "win\\rules.mjs", "../escape.mjs"]) {
      expect(codes([bad]), String(bad)).toContain("rule-module-path-invalid");
    }
    expect(codes(["rules.mjs", "rules.mjs"])).toContain("rule-module-duplicate");
  });

  it("accepts a declared non-biome file-size owner/tool and rejects malformed values", () => {
    const { root, registry } = fixtureRoot();
    const withFileLines = (fileLines: unknown): ArchRegistry =>
      ({
        ...registry,
        budgets: { ...registry.budgets, fileLines },
      }) as ArchRegistry;

    expect(
      manifestProblems(withFileLines({ limit: 500, owner: "eslint", rule: "max-lines" }), root),
    ).toEqual([]);
    expect(
      manifestProblems(
        withFileLines({ limit: 600, owner: "oxlint", rule: "eslint/max-lines" }),
        root,
      ),
    ).toEqual([]);

    const codes = (fileLines: unknown) =>
      manifestProblems(withFileLines(fileLines), root).map((problem) => problem.code);

    expect(codes({ limit: 600, owner: "", rule: "max-lines" })).toContain("budget-invalid");
    expect(codes({ limit: 600, owner: "eslint", rule: "  " })).toContain("budget-invalid");
    expect(codes({ limit: 0, owner: "eslint", rule: "max-lines" })).toContain("budget-invalid");
    expect(codes({ limit: 600, owner: 42, rule: "max-lines" })).toContain("manifest-field-invalid");
    expect(codes({ limit: 600, owner: "eslint", rule: null })).toContain("manifest-field-invalid");
    expect(codes({ limit: 600, owner: "eslint", biomeRule: "max-lines" })).toContain(
      "manifest-field-invalid",
    );
  });

  it("accepts a scoped demotion with a future expiry", () => {
    const { root, registry } = fixtureRoot();
    expect(manifestProblems({ ...registry, demotions: [baseDemotion()] }, root)).toEqual([]);
  });

  it("rejects expired, incomplete, duplicate and below-threshold demotions", () => {
    const { root, registry } = fixtureRoot();
    const codes = (demotions: ArchRegistry["demotions"], known?: readonly string[]) =>
      manifestProblems({ ...registry, demotions }, root, known).map((problem) => problem.code);

    expect(codes([{ ...baseDemotion(), expiresAt: "2026-12-19" }])).toContain("demotion-expired");
    expect(codes([{ ...baseDemotion(), expiresAt: "not-a-date" }])).toContain(
      "demotion-expiry-invalid",
    );
    expect(codes([{ ...baseDemotion(), scope: undefined } as never])).toContain(
      "demotion-scope-missing",
    );
    expect(codes([{ ...baseDemotion(), expiresAt: undefined } as never])).toContain(
      "demotion-expiry-missing",
    );
    expect(codes([baseDemotion(), baseDemotion()])).toContain("demotion-duplicate");
    expect(codes([{ ...baseDemotion(), noiseCount: 1 }])).toContain(
      "demotion-noise-below-threshold",
    );
    expect(codes([{ ...baseDemotion(), rule: "GX" }], ["G1", "G2"])).toContain(
      "demotion-unknown-rule",
    );
  });

  it("validates centralized rule scope and rejects unknown rule fields", () => {
    const { root, registry } = fixtureRoot();
    const scoped = {
      ...registry,
      rules: {
        ...registry.rules,
        G1: {
          ...(registry.rules.G1 as RuleSpec),
          scope: { include: ["packages/app/**"], exclude: ["**/skip/**"] },
        },
      },
    };
    expect(manifestProblems(scoped, root)).toEqual([]);

    const badGlob = {
      ...registry,
      rules: {
        ...registry.rules,
        G1: { ...(registry.rules.G1 as RuleSpec), scope: { include: ["/absolute/**"] } },
      },
    };
    expect(manifestProblems(badGlob, root).map((p) => p.code)).toContain("rule-scope-glob-invalid");

    const withScope = (scope: { include?: string[]; exclude?: string[] }): ArchRegistry => ({
      ...registry,
      rules: {
        ...registry.rules,
        G1: { ...(registry.rules.G1 as RuleSpec), scope },
      },
    });
    // A dotted folder name such as `a..b` is not `..` traversal.
    expect(
      manifestProblems(withScope({ include: ["packages/a..b/**"], exclude: ["**/a..b/**"] }), root),
    ).toEqual([]);
    for (const field of ["include", "exclude"] as const) {
      for (const glob of ["../x", "a/../b", "..", "..\\x"]) {
        expect(
          manifestProblems(withScope({ [field]: [glob] }), root).map((p) => p.code),
          `${field} ${glob}`,
        ).toContain("rule-scope-glob-invalid");
      }
    }

    const disabled = {
      ...registry,
      rules: {
        ...registry.rules,
        G1: { ...(registry.rules.G1 as RuleSpec), disabled: true } as never,
      },
    };
    expect(manifestProblems(disabled, root).map((p) => p.code)).toContain("rule-field-unknown");
  });

  it("validates tree include and exclude globs segment-wise and rejects traversal or backslash forms", () => {
    const { root, registry } = fixtureRoot();
    const withTree = (patch: Partial<ArchTree>): ArchRegistry => ({
      ...registry,
      trees: [{ ...(registry.trees[0] as ArchTree), ...patch }],
    });
    expect(manifestProblems(withTree({ include: ["src/a..b/**"] }), root)).toEqual([]);
    expect(
      manifestProblems(withTree({ exclude: [{ glob: "src/a..b/**", reason: "fixture" }] }), root),
    ).toEqual([]);
    for (const field of ["include", "exclude"] as const) {
      for (const glob of ["../x", "a/../b", "..", "..\\x"]) {
        const patched =
          field === "include"
            ? withTree({ include: [glob] })
            : withTree({ exclude: [{ glob, reason: "fixture" }] });
        const invalid = manifestProblems(patched, root).filter(
          (problem) =>
            problem.code === "tree-glob-invalid" && problem.message.includes(`${field} glob`),
        );
        expect(invalid.length, `${field} ${glob}`).toBeGreaterThan(0);
      }
    }
  });

  it("validates adapter include globs segment-wise and rejects traversal or backslash forms", () => {
    const { root, registry } = fixtureRoot();
    const withInclude = (glob: string): ArchRegistry => ({
      ...registry,
      trees: [
        {
          ...(registry.trees[0] as ArchTree),
          adapters: [{ id: "view", extension: ".view", role: "path-only", include: [glob] }],
        },
      ],
    });
    expect(manifestProblems(withInclude("src/a..b/**"), root)).toEqual([]);
    for (const glob of ["../x", "a/../b", "..", "..\\x"]) {
      expect(
        manifestProblems(withInclude(glob), root).map((p) => p.code),
        glob,
      ).toContain("tree-adapter-glob-invalid");
    }
  });

  it("rejects manifest rules unknown to the registry", () => {
    const { root, registry } = fixtureRoot();
    expect(manifestProblems(registry, root, ["G1"]).map((p) => p.code)).toContain("rule-unknown");
    expect(manifestProblems(registry, root, ["G1", "G2"])).toEqual([]);
  });
});
