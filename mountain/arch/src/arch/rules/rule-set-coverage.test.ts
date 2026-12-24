import type { ArchManifest, RuleSpec } from "@mountain/policy";
import { describe, expect, it } from "vitest";
import { buildFixtureGraph } from "../engine/engine.js";
import {
  BIOME_OWNED_RULE_IDS,
  isPerTreeRuleId,
  isRepoLevelRuleId,
  isStrictRuleId,
  METRIC_RULE_IDS,
  REPO_LEVEL_RULE_IDS,
  REVIEW_RULE_IDS,
  STRICT_RULE_IMPLEMENTATIONS,
} from "./pipeline/pipeline.js";
import { g3CrossGroupMetric } from "./rule-graph/rule-graph.js";
import { evaluatePackageRule, PACKAGE_RULE_FIXTURES } from "./rules.js";
import { FIXTURE_MANIFEST, RULE_FIXTURES, runRuleOnFixture } from "./shared/shared.js";

const manifest = FIXTURE_MANIFEST as ArchManifest;
const specOf = (id: string): RuleSpec =>
  (manifest.rules as Record<string, RuleSpec>)[id] as RuleSpec;

/**
 * The coverage map is explicit: every manifest rule must be one of
 *   - strict: a per-tree implementation and a pass/fail graph fixture pair
 *     (N-3 and N-4 joined this set in PB18);
 *   - repo-level strict: G9, one implementation over the package boundary and
 *     its own pass/fail package fixture;
 *   - metric: a graph metric with its own metric test (G3);
 *   - external-tool-owned: a manifest pointer, never a duplicate (G6);
 *   - review: documented as unimplemented (M-2, M-7, S-3).
 * D5 promoted N-5 to strict and removed T-4, so the report severity now has no
 * per-tree implementation (G3/G6 are the metric and the Biome pointer only).
 * Deleting a rule, its implementation, or its fixture fails this file loudly.
 */
describe("rule coverage map", () => {
  it("classifies every manifest rule exactly once", () => {
    const classified = new Set<string>([
      ...Object.keys(STRICT_RULE_IMPLEMENTATIONS),
      ...METRIC_RULE_IDS,
      ...BIOME_OWNED_RULE_IDS,
      ...REVIEW_RULE_IDS,
      ...REPO_LEVEL_RULE_IDS,
    ]);
    expect([...classified].sort()).toEqual([...manifest.ruleOrder].sort());
  });

  it("gives every strict rule an implementation and both fixtures", () => {
    for (const ruleId of manifest.ruleOrder) {
      if (specOf(ruleId).severity !== "strict" || isRepoLevelRuleId(ruleId)) {
        continue;
      }
      expect(isStrictRuleId(ruleId), `${ruleId} implementation`).toBe(true);
      if (!isStrictRuleId(ruleId)) {
        continue;
      }
      const fixture = RULE_FIXTURES[ruleId as keyof typeof RULE_FIXTURES];
      expect(fixture, `${ruleId} fixture pair`).toBeDefined();
      if (fixture === undefined) continue;
      expect(runRuleOnFixture(ruleId, fixture.pass), `${ruleId} must-pass`).toEqual([]);
      const diagnostics = runRuleOnFixture(ruleId, fixture.fail);
      expect(diagnostics.length, `${ruleId} must-fail`).toBeGreaterThan(0);
      for (const diagnostic of diagnostics) {
        expect(diagnostic.rule).toBe(ruleId);
        expect(diagnostic.severity).toBe("strict");
        expect(diagnostic.set).toBe("hard");
        expect(diagnostic.fix).toBe(specOf(ruleId).fix);
        expect(diagnostic.docAnchor).toBe(specOf(ruleId).anchor);
      }
    }
  });

  it("pins the PB18 promotions (N-3, N-4) strict: a regression to report fails here", () => {
    for (const ruleId of ["N-3", "N-4"] as const) {
      expect(specOf(ruleId).severity).toBe("strict");
      expect(isStrictRuleId(ruleId)).toBe(true);
      expect(Object.hasOwn(STRICT_RULE_IMPLEMENTATIONS, ruleId)).toBe(true);
    }
  });

  it("pins the W8-B T-3 and D5 N-5 promotions strict: a regression fails here", () => {
    for (const ruleId of ["T-3", "N-5"] as const) {
      expect(specOf(ruleId).severity).toBe("strict");
      expect(isStrictRuleId(ruleId)).toBe(true);
      expect(Object.hasOwn(STRICT_RULE_IMPLEMENTATIONS, ruleId)).toBe(true);
    }
  });

  it("keeps the report set to the G3 metric and G6 pointer, with no implementation", () => {
    const reportRules = manifest.ruleOrder.filter((ruleId) => specOf(ruleId).severity === "report");
    // D5: N-5 promoted to strict and T-4 removed; G3 metric, G6 pointer remain.
    expect(reportRules).toEqual(["G3", "G6"]);
    for (const ruleId of ["G3", "G6"] as const) {
      expect(isStrictRuleId(ruleId), `${ruleId} implementation`).toBe(false);
      expect(isPerTreeRuleId(ruleId), `${ruleId} per-tree`).toBe(false);
      expect(Object.hasOwn(RULE_FIXTURES, ruleId), `${ruleId} fixture`).toBe(false);
    }
  });

  it("keeps T-4 out of the manifest and its implementation set", () => {
    expect(manifest.ruleOrder).not.toContain("T-4");
    expect(Object.hasOwn(manifest.rules, "T-4")).toBe(false);
    expect(Object.hasOwn(STRICT_RULE_IMPLEMENTATIONS, "T-4")).toBe(false);
    expect(Object.hasOwn(RULE_FIXTURES, "T-4")).toBe(false);
  });

  it("runs G9 once over a package fixture, never as a per-tree implementation", () => {
    expect(specOf("G9").severity).toBe("strict");
    expect(isRepoLevelRuleId("G9")).toBe(true);
    expect(isStrictRuleId("G9")).toBe(false);
    expect(REPO_LEVEL_RULE_IDS).toContain("G9");

    const fixture = PACKAGE_RULE_FIXTURES.G9;
    expect(evaluatePackageRule(manifest, fixture.pass)).toEqual([]);
    const diagnostics = evaluatePackageRule(manifest, fixture.fail);
    expect(diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of diagnostics) {
      expect(diagnostic.rule).toBe("G9");
      expect(diagnostic.severity).toBe("strict");
      expect(diagnostic.set).toBe("hard");
      expect(diagnostic.fix).toBe(specOf("G9").fix);
      expect(diagnostic.docAnchor).toBe(specOf("G9").anchor);
    }
    expect(diagnostics.map((diagnostic) => diagnostic.message.split(":")[0])).toEqual([
      "package-layer-upward",
      "package-layer-upward",
      "package-deep-specifier",
      "package-undeclared-dependency",
    ]);
  });

  it("keeps G3 as a metric: no implementation, no violation list", () => {
    expect(specOf("G3").severity).toBe("report");
    expect(METRIC_RULE_IDS).toContain("G3");
    expect(isStrictRuleId("G3")).toBe(false);

    const fixture = buildFixtureGraph(
      {
        files: {
          "src/json/json.ts": "export const json = 1;\n",
          "src/contracts/contracts.ts":
            'import { json } from "../json/json.js";\nexport const contracts = json;\n',
          "src/authoring/authoring.ts":
            'import { contracts } from "../contracts/contracts.js";\nexport const a = contracts;\n',
        },
      },
      FIXTURE_MANIFEST,
    );
    try {
      const metric = g3CrossGroupMetric(fixture.graph, FIXTURE_MANIFEST);
      expect(metric).toEqual({
        edges: 2,
        pairs: 2,
        downwardPairs: 2,
        upwardPairs: 0,
        sidewaysPairs: 0,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("keeps G6 a manifest pointer to its Biome owner", () => {
    expect(specOf("G6").severity).toBe("report");
    expect(specOf("G6").owner).toBe("biome");
    expect(BIOME_OWNED_RULE_IDS).toContain("G6");
    expect(isStrictRuleId("G6")).toBe(false);
    expect(Object.hasOwn(RULE_FIXTURES, "G6")).toBe(false);
  });

  it("documents the review set as not implemented", () => {
    for (const ruleId of REVIEW_RULE_IDS) {
      expect(specOf(ruleId).severity).toBe("review");
      expect(isStrictRuleId(ruleId)).toBe(false);
      expect(Object.hasOwn(RULE_FIXTURES, ruleId)).toBe(false);
    }
  });

  it("has no implementation outside the manifest's per-tree set", () => {
    for (const ruleId of Object.keys(STRICT_RULE_IMPLEMENTATIONS)) {
      expect(isPerTreeRuleId(ruleId as keyof typeof manifest.rules)).toBe(true);
      expect(specOf(ruleId).severity).not.toBe("review");
    }
    for (const ruleId of REVIEW_RULE_IDS) {
      expect(isPerTreeRuleId(ruleId)).toBe(false);
    }
  });
});
