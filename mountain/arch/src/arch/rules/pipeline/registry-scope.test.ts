import { describe, expect, it } from "vitest";
import {
  type ArchManifest,
  activeDemotions,
  createDiagnostic,
  createRuleRegistry,
  manifestReviewedOn,
  type RepoRuleModule,
  type RuleModule,
  runRepoRules,
  runRules,
  type TreeRuleModule,
} from "../../../index.js";
import { buildFixtureGraph } from "../../engine/engine.js";
import { FIXTURE_MANIFEST, RULE_FIXTURES } from "../shared/shared.js";
import { createRepoRuleContext } from "./rule-registry.js";

function g8OnlyManifest(overrides: Partial<ArchManifest> = {}): ArchManifest {
  return {
    ...FIXTURE_MANIFEST,
    ruleOrder: ["G8"],
    rules: { G8: FIXTURE_MANIFEST.rules.G8 },
    ...overrides,
  };
}

function g8Diagnostics(manifest: ArchManifest) {
  const fixture = buildFixtureGraph({ files: RULE_FIXTURES.G8.fail.files }, FIXTURE_MANIFEST);
  try {
    return runRules(fixture.graph, manifest);
  } finally {
    fixture.cleanup();
  }
}

describe("central rule scope", () => {
  it("applies include/exclude path globs outside the individual rules", () => {
    expect(
      g8Diagnostics(
        g8OnlyManifest({
          rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { include: ["src/authoring/**"] } } },
        }),
      ).map((d) => d.rule),
    ).toEqual(["G8"]);
    expect(
      g8Diagnostics(
        g8OnlyManifest({
          rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { include: ["src/contracts/**"] } } },
        }),
      ),
    ).toEqual([]);
    expect(
      g8Diagnostics(
        g8OnlyManifest({
          rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { exclude: ["src/authoring/**"] } } },
        }),
      ),
    ).toEqual([]);
  });

  it("applies group and rank scope filters from the graph", () => {
    const byGroup = g8OnlyManifest({
      rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { groups: ["authoring"] } } },
    });
    const excludingGroup = g8OnlyManifest({
      rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { groups: ["json"] } } },
    });
    const byRank = g8OnlyManifest({
      rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { ranks: [1] } } },
    });
    const otherRank = g8OnlyManifest({
      rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { ranks: [0] } } },
    });
    expect(g8Diagnostics(byGroup)).toHaveLength(1);
    expect(g8Diagnostics(excludingGroup)).toEqual([]);
    expect(g8Diagnostics(byRank)).toHaveLength(1);
    expect(g8Diagnostics(otherRank)).toEqual([]);
  });
});

describe("scope demotions", () => {
  const baseDemotion = {
    rule: "G8",
    from: "strict" as const,
    to: "report" as const,
    noiseCount: 10,
    reason: "measured fixture noise",
    reviewedCommit: "abc1234",
    expiresAt: "2027-01-31",
  };

  it("lowers matching diagnostics centrally and leaves other scopes strict", () => {
    const matching = g8OnlyManifest({
      rules: { G8: { ...FIXTURE_MANIFEST.rules.G8, scope: { include: ["src/**"] } } },
      demotions: [{ ...baseDemotion, scope: { include: ["src/authoring/**"] } }],
    });
    const [diagnostic] = g8Diagnostics(matching);
    expect(diagnostic?.severity).toBe("report");
    expect(diagnostic?.set).toBe("report");

    const nonMatching = g8OnlyManifest({
      demotions: [{ ...baseDemotion, scope: { exclude: ["src/authoring/**"] } }],
    });
    const [strict] = g8Diagnostics(nonMatching);
    expect(strict?.severity).toBe("strict");
    expect(strict?.set).toBe("hard");
  });

  it("ignores expired demotions and exposes active ones", () => {
    const manifest = g8OnlyManifest({
      demotions: [
        { ...baseDemotion, scope: { include: ["src/authoring/**"] }, expiresAt: "2026-01-01" },
      ],
    });
    const [diagnostic] = g8Diagnostics(manifest);
    expect(diagnostic?.severity).toBe("strict");
    expect(activeDemotions(manifest)).toEqual([]);
    expect(manifestReviewedOn(manifest)).toBe("2026-12-14");
  });
});

describe("open rule registry", () => {
  it("allows a consumer module to add a rule and override a built-in", () => {
    const extra: TreeRuleModule = {
      id: "G8",
      appliesTo: "per-tree",
      run: (_graph, manifest) => [
        createDiagnostic(manifest, "G8", {
          file: "src/authoring/consumer.ts",
          target: "override",
          message: "consumer override",
        }),
      ],
    };
    const registry = createRuleRegistry([extra]);
    const manifest = g8OnlyManifest();
    const fixture = buildFixtureGraph({ files: RULE_FIXTURES.G8.fail.files }, FIXTURE_MANIFEST);
    try {
      const [diagnostic] = runRules(fixture.graph, manifest, undefined, registry);
      expect(diagnostic?.message).toBe("consumer override");
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects duplicate rule ids in the extra list", () => {
    const module: RuleModule = { id: "X", appliesTo: "declarative" };
    expect(() => createRuleRegistry([module, module])).toThrow(/duplicate rule id/);
  });

  it("runs a consumer-added repo-level rule through runRepoRules", () => {
    const custom: RepoRuleModule = {
      id: "R-custom",
      appliesTo: "repo-level",
      run: (manifest) => [
        createDiagnostic(manifest, "R-custom", {
          file: "package.json",
          target: "fixture",
          message: "custom repo rule ran",
        }),
      ],
    };
    const manifest: ArchManifest = {
      ...FIXTURE_MANIFEST,
      ruleOrder: ["R-custom"],
      rules: {
        "R-custom": { severity: "strict", anchor: "R-custom | custom", fix: "Fix custom." },
      },
    };
    const registry = createRuleRegistry([custom]);
    const diagnostics = runRepoRules(
      manifest,
      createRepoRuleContext({ ...manifest, trees: [], treeLayers: [] } as never, "."),
      registry,
    );
    expect(diagnostics.map((d) => d.rule)).toEqual(["R-custom"]);
  });
});
