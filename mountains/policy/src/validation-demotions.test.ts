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
    id: "core",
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

    const disabled = {
      ...registry,
      rules: {
        ...registry.rules,
        G1: { ...(registry.rules.G1 as RuleSpec), disabled: true } as never,
      },
    };
    expect(manifestProblems(disabled, root).map((p) => p.code)).toContain("rule-field-unknown");
  });

  it("rejects manifest rules unknown to the registry", () => {
    const { root, registry } = fixtureRoot();
    expect(manifestProblems(registry, root, ["G1"]).map((p) => p.code)).toContain("rule-unknown");
    expect(manifestProblems(registry, root, ["G1", "G2"])).toEqual([]);
  });
});
