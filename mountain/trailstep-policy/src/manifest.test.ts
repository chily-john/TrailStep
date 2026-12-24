import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findRepoRoot } from "@mountain/arch";
import { assertManifestValid, manifestProblems, treeBodyProblems } from "@mountain/policy";
import { describe, expect, expectTypeOf, it } from "vitest";
import { manifest, type RankGroup, type RankLevel, type RuleId } from "./manifest.js";

const REPO_ROOT = findRepoRoot();

/** Rev 4 decision 1 — the normative strict set, exactly. PD1 promotes V-6b, PB18 N-3/N-4. */
const STRICT_RULES = [
  "G1",
  "G2",
  "G4",
  "G5",
  "G8",
  "G9",
  "S-5",
  "S-6",
  "S-9",
  "V-4",
  "V-6",
  "V-6b",
  "N-1",
  "N-3",
  "N-4",
  "N-5",
  "M-6",
  "T-1",
  "T-2",
  "T-3",
  "R-package-exports",
  "R-package-tsconfig",
  "R-preinstall-scripts",
  "R-turbo-cache-inputs",
  "R-lint-entrypoint",
] as const satisfies readonly RuleId[];

/**
 * G3 is the metric-only rule and G6 a Biome pointer; neither has checker code.
 * W8-B promoted T-3 to strict; D5 promoted N-5 and removed T-4.
 */
const REPORT_RULES = ["G3", "G6"] as const satisfies readonly RuleId[];

/** Judgment rules stay review-only until their false-positive rate is measured. */
const REVIEW_RULES = ["M-2", "M-7", "S-3"] as const satisfies readonly RuleId[];

function rulesWithSeverity(severity: "strict" | "report" | "review"): RuleId[] {
  return manifest.ruleOrder.filter((ruleId) => manifest.rules[ruleId]?.severity === severity);
}

function sorted(ids: readonly string[]): string[] {
  return [...ids].sort();
}

describe("the architecture manifest", () => {
  it("declares the supported manifest schemaVersion", () => {
    expect(manifest.schemaVersion).toBe(1);
  });

  it("declares the package model for every package tree root", () => {
    expect(manifest.packageModel?.packages).toEqual(manifest.trees.map((tree) => tree.root));
  });

  it("validates against the current repository tree", () => {
    expect(manifestProblems(manifest, REPO_ROOT)).toEqual([]);
    expect(() => assertManifestValid(manifest, REPO_ROOT)).not.toThrow();
  });

  it("encodes the §8.1 rank order and the normative group names", () => {
    expect(manifest.ranks.map((layer) => layer.rank)).toEqual([0, 1, 2, 3]);
    expect(manifest.ranks.map((layer) => [...layer.docGroups])).toEqual([
      ["json", "contracts"],
      ["authoring"],
      ["providers", "run-store"],
      ["execution", "evidence"],
    ]);
    expect(sorted(manifest.ranks.flatMap((layer) => layer.docGroups))).toEqual(
      sorted(["authoring", "contracts", "evidence", "execution", "json", "providers", "run-store"]),
    );

    // `deprecations` is unranked: a leaf that may import rank 0 (§8.1).
    expect(manifest.unrankedGroups).toHaveLength(1);
    expect(manifest.unrankedGroups[0]?.targetGroup).toBe("deprecations");
    expect(manifest.unrankedGroups[0]?.allowedImportRanks).toEqual([0]);
  });

  it("keeps RankLevel open: a fifth folder rank is a number, not a union error", () => {
    // Compile-time proof: the closed `0 | 1 | 2 | 3` union is gone.
    const fifth: RankLevel = 4;
    expect(fifth).toBe(4);

    // Runtime proof: a project ladder with five ranks validates; the fixture
    // supplies a real folder root for each rank.
    const root = mkdtempSync(join(tmpdir(), "trailstep-five-ranks-"));
    try {
      const ranks = Array.from({ length: 5 }, (_, rank) => {
        const name = `layer-${rank}`;
        mkdirSync(join(root, "src", name), { recursive: true });
        return {
          rank,
          docGroups: [name],
          forbiddenPeers: [],
          groups: [{ name, root: `src/${name}`, targetGroup: name }],
        };
      });
      expect(
        treeBodyProblems(
          { ranks, unrankedGroups: [], typeOnlyFamilies: [], contractFamilyRoots: [] },
          root,
          "",
        ),
      ).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("records the §8.1 same-rank exclusions as manifest data", () => {
    // Rank 0 is the sanctioned peer edge (`contracts → json` one-way); rank 1
    // has one group. Ranks 2 and 3 are closed bands: "May import 0–1" /
    // "May import 0–2", and `execution ↮ evidence` is "never, in either
    // direction".
    expect(manifest.ranks.map((layer) => layer.forbiddenPeers)).toEqual([
      [],
      [],
      [{ from: "providers", to: "run-store" }],
      [{ from: "execution", to: "evidence" }],
    ]);
  });

  it("keeps rank 0 one-way in the ordered layer list", () => {
    const layerOrder: readonly string[] = manifest.ranks.flatMap((layer) => layer.docGroups);
    const rankZero = manifest.ranks.at(0);
    expect(rankZero).toBeDefined();
    if (rankZero === undefined) return;

    // Parent §13.2's `layers` list: `json` is the lower layer, so the one-way
    // rule follows from the order with no peer-import exception.
    expect(layerOrder).toEqual([
      "json",
      "contracts",
      "authoring",
      "providers",
      "run-store",
      "execution",
      "evidence",
    ]);
    expect(rankZero.docGroups).toEqual(["json", "contracts"]);
    expect(rankZero.groups.map((group) => group.name)).toEqual(["json", "contracts"]);

    // G2 semantics: an import may only point to a group earlier in the list.
    const layerOf = (group: string): number => layerOrder.indexOf(group);
    const isUpwardImport = (from: string, to: string): boolean => layerOf(to) > layerOf(from);

    expect(isUpwardImport("contracts", "json")).toBe(false);
    expect(isUpwardImport("json", "contracts")).toBe(true);

    // G2 itself carries the layer-order rule for `arch:explain`.
    expect(manifest.rules.G2.notes).toContain("json → contracts");
  });

  it("declares only real current group folders, each named by its root", () => {
    const groups: readonly Pick<RankGroup, "name" | "root" | "targetGroup">[] = [
      ...manifest.ranks.flatMap((layer): readonly RankGroup[] => layer.groups),
      ...manifest.unrankedGroups,
    ];

    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(group.root.startsWith("engine/core/src/")).toBe(true);
      expect(group.root.endsWith(`/${group.name}`)).toBe(true);
    }

    // `evidence` is a real rank-3 group: its shipped folder is a declared root,
    // so the execution ↔ evidence exclusion is measured on the real tree.
    expect(manifest.ranks.flatMap((layer) => layer.docGroups)).toContain("evidence");
    const evidenceGroup = manifest.ranks
      .flatMap((layer): readonly RankGroup[] => layer.groups)
      .find((group) => group.targetGroup === "evidence");
    expect(evidenceGroup).toMatchObject({
      name: "evidence",
      root: "engine/core/src/internal/evidence",
    });
  });

  it("declares only genuinely type-only `<folder>.types.ts` families", () => {
    // F1b materialized every declared contract family; W6 has no pending target
    // left, so the pending list stays empty and every family is materialized.
    expect(manifest.typeOnlyFamilies).toEqual([
      "engine/core/src/contracts/agents",
      "engine/core/src/contracts/events",
      "engine/core/src/contracts/process",
      "engine/core/src/contracts/run-context",
      "engine/core/src/contracts/run-state",
      "engine/core/src/contracts/shapes",
    ]);

    // `dispatch-provenance` exports the runtime const
    // DISPATCH_PROVENANCE_SCHEMA_VERSION, so V-6 names its front door
    // `<folder>.ts`; declaring it type-only would whitelist the wrong suffix.
    expect(manifest.typeOnlyFamilies).not.toContain(
      "engine/core/src/contracts/dispatch-provenance",
    );

    // `evidence` is a value door (`evidence.ts`), never a `.types.ts` family.
    expect(manifest.typeOnlyFamilies).not.toContain("engine/core/src/contracts/evidence");

    expect(manifest.contractFamilyRoots).toEqual([]);
    for (const family of manifest.contractFamilyRoots) {
      expect(manifest.typeOnlyFamilies).not.toContain(family);
    }
  });

  it("encodes the rev-4 severity sets", () => {
    expect(sorted(rulesWithSeverity("strict"))).toEqual(sorted(STRICT_RULES));
    expect(sorted(rulesWithSeverity("report"))).toEqual(sorted(REPORT_RULES));
    expect(sorted(rulesWithSeverity("review"))).toEqual(sorted(REVIEW_RULES));
    expect(sorted(manifest.ruleOrder)).toEqual(
      sorted([...STRICT_RULES, ...REPORT_RULES, ...REVIEW_RULES]),
    );
  });

  it("has no G7 (knip owns dead exports) and no duplicate rule IDs", () => {
    expect(sorted(manifest.ruleOrder)).not.toContain("G7");
    expect(sorted(manifest.ruleOrder)).not.toContain("T-4");
    expect(Object.hasOwn(manifest.rules, "T-4")).toBe(false);
    expect(new Set(manifest.ruleOrder).size).toBe(manifest.ruleOrder.length);
    expectTypeOf<Extract<RuleId, "G7">>().toEqualTypeOf<never>();
    expectTypeOf<Extract<RuleId, "T-4">>().toEqualTypeOf<never>();
    expectTypeOf<keyof typeof manifest.rules>().toEqualTypeOf<RuleId>();
  });

  it("points G6 at its Biome owner instead of duplicating it", () => {
    const g6 = manifest.rules.G6;

    expect(g6.severity).toBe("report");
    expect(g6.owner).toBe("biome");
    expect(g6.notes).toContain("style/noExcessiveLinesPerFile");
    expect(g6.fix).toContain("600");
  });

  it("gives every rule a severity, a doc anchor, and a one-line fix recipe", () => {
    for (const ruleId of manifest.ruleOrder) {
      const rule = manifest.rules[ruleId];
      if (rule === undefined) throw new Error(`missing rule ${ruleId}`);

      expect(rule.anchor.trim(), `${ruleId} anchor`).not.toBe("");
      expect(rule.fix.trim(), `${ruleId} fix`).not.toBe("");
      expect(rule.fix.includes("\n"), `${ruleId} fix must be one line`).toBe(false);
    }

    for (const ruleId of STRICT_RULES) {
      expect(manifest.rules[ruleId]?.severity).toBe("strict");
    }
  });

  it("records the two-class folder budget and the external-tool-owned file cap", () => {
    expect(manifest.budgets).toEqual({
      folderWidth: { owner: { gate: 8 }, bandRoot: { gate: 12 } },
      fileLines: {
        limit: 600,
        owner: "biome",
        rule: "style/noExcessiveLinesPerFile",
      },
    });
  });

  it("records the rule vocabulary and the normative doc URI as data", () => {
    expect(manifest.docUri).toContain("codebase-architecture.md");
    expect(manifest.conventions).toEqual({
      internalFolder: "internal",
      publicSurfaceFolder: "api",
      crossCuttingTestFolder: "test",
      testSuffix: ".test.ts",
      typeOnlySuffix: ".types.ts",
      schemaSuffix: ".schema.ts",
      fixtureFolderNames: ["fixtures", "__fixtures__"],
      bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
      reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
      repeatedPrefixThreshold: 3,
      ncaCandidateDepth: 2,
      packageRootBucket: "(root)",
      conceptOverlap: { threshold: 0.7, minimumMembers: 3 },
    });
  });

  it("starts with an empty demotion log and the protocol recorded", () => {
    expect(manifest.demotions).toEqual([]);
    expect(manifest.demotionProtocol.minimumNoiseCount).toBeGreaterThanOrEqual(1);
    expect(manifest.demotionProtocol.requiresReviewedCommit).toBe(true);
    expect(manifest.demotionProtocol.requiresScorecardTelemetry).toBe(true);
  });

  it("is frozen at runtime and under a second to validate", () => {
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.ruleOrder)).toBe(true);
    expect(Object.isFrozen(manifest.rules)).toBe(true);
    expect(Object.isFrozen(manifest.ranks)).toBe(true);
    expect(Object.isFrozen(manifest.ranks[0]?.groups)).toBe(true);
    expect(Object.isFrozen(manifest.budgets.folderWidth)).toBe(true);

    const startedAt = performance.now();
    expect(manifestProblems(manifest, REPO_ROOT)).toEqual([]);
    // Unavoidable CPU-time regression guard: manifest validation measured
    // ~3 ms on this tree; the 1 s bound catches accidental repeated filesystem
    // crawls without penalizing a cold parallel runner.
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});
