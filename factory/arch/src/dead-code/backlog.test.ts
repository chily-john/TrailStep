import { describe, expect, it } from "vitest";
import type { AllowlistEntry, AllowlistProblem, AllowlistSurface } from "./allowlist.js";
import { buildBacklog } from "./backlog.js";
import { evaluateDeadCode } from "./gate.js";
import type { KnipConfigReview } from "./knip-config.js";
import type { DeadCodeFinding, OtherFinding } from "./knip-report.js";
import type { ClassificationSurface } from "./public-surface/public-surface.js";

const TODAY = "2026-12-11";
const TREES: readonly { readonly id: string; readonly root: string }[] = [
  { id: "core", root: "packages/core" },
  { id: "factory-arch", root: "factory/arch" },
];

function finding(
  file: string,
  symbol: string,
  kind: DeadCodeFinding["kind"] = "export",
  surface: ClassificationSurface = "internal",
) {
  return { file, symbol, kind, surface } as const;
}

function entry(
  file: string,
  symbol: string,
  expires = "2027-01-10",
  surface: AllowlistSurface = "internal",
): AllowlistEntry {
  return { file, symbol, surface, finding: "OI-003", reason: "waiting", expires };
}

const REVIEW: KnipConfigReview = {
  configPath: "knip.jsonc",
  entries: [],
  migrate: [],
  unreviewed: [],
  missing: [],
};

function backlogOf(options: {
  findings: readonly (DeadCodeFinding & { readonly surface?: ClassificationSurface })[];
  allowlist?: readonly AllowlistEntry[];
  trees?: readonly { readonly id: string; readonly root: string }[];
  other?: readonly OtherFinding[];
  problems?: readonly AllowlistProblem[];
  surface?: {
    readonly packages: readonly string[];
    readonly problems: readonly string[];
    readonly testRoots: number;
    readonly testProblems: readonly string[];
  };
}) {
  const evaluation = evaluateDeadCode(
    options.findings,
    options.allowlist ?? [],
    TODAY,
    options.other ?? [],
  );

  return buildBacklog({
    allowlistPath: "dead-code.allowlist.json",
    allowlistEntryCount: options.allowlist?.length ?? 0,
    trees: options.trees ?? TREES,
    evaluation,
    surface: options.surface ?? {
      packages: [],
      problems: [],
      testRoots: 0,
      testProblems: [],
    },
    allowlistProblems: options.problems ?? [],
    knipConfig: REVIEW,
  });
}

describe("dead-code backlog", () => {
  it("groups unallowlisted findings by tree in registry order, with the root bucket last", () => {
    const backlog = backlogOf({
      findings: [
        finding("scripts/arch-inventory.ts", "readWiring"),
        finding("packages/core/src/a.ts", "alpha"),
        finding("factory/arch/src/repo/repo.ts", "findRepoRoot"),
        finding("packages/core/src/b.ts", "beta", "type"),
      ],
      allowlist: [entry("packages/core/src/a.ts", "alpha")],
    });

    expect(backlog.counts).toEqual({
      findings: 4,
      files: 4,
      allowed: 1,
      unallowlisted: 3,
      expired: 0,
      stale: 0,
      allowlistEntries: 1,
      otherFindings: 0,
      otherAllowed: 0,
      otherUnallowlisted: 0,
    });
    expect(backlog.byKind).toEqual({ export: 3, type: 1 });
    expect(backlog.trees.map(({ id, root, count }) => ({ id, root, count }))).toEqual([
      { id: "core", root: "packages/core", count: 1 },
      { id: "factory-arch", root: "factory/arch", count: 1 },
      { id: "(repo root)", root: ".", count: 1 },
    ]);
    expect(backlog.trees[0]?.findings.map((item) => item.symbol)).toEqual(["beta"]);
    expect(backlog.surface.public).toEqual({ findings: 0, allowed: 0, unallowlisted: 0 });
    expect(backlog.surface.test).toEqual({ findings: 0, allowed: 0, unallowlisted: 0 });
    expect(backlog.surface.requiredByRule).toEqual({ findings: 0, allowed: 0, unallowlisted: 0 });
    expect(backlog.surface.internal).toEqual({ findings: 4, allowed: 1, unallowlisted: 3 });
    expect(backlog.declaredPublicSurface).toEqual([]);
    expect(backlog.testOnlyExports).toEqual([]);
  });

  it("reports public surface and internal dead exports as separate lists", () => {
    const backlog = backlogOf({
      findings: [
        finding("packages/core/src/api/authoring.ts", "PublicType", "type", "public"),
        finding("packages/core/src/api/authoring.ts", "publicAllowed", "export", "public"),
        finding("packages/core/src/internal/thing.ts", "internalThing"),
        finding("packages/core/src/internal/thing.ts", "internalAllowed"),
      ],
      allowlist: [
        entry("packages/core/src/api/authoring.ts", "publicAllowed", undefined, "public"),
        entry("packages/core/src/internal/thing.ts", "internalAllowed"),
      ],
      surface: {
        packages: ["@trailstep/core"],
        problems: [],
        testRoots: 0,
        testProblems: [],
      },
    });

    expect(backlog.surface).toEqual({
      packages: ["@trailstep/core"],
      problems: [],
      testRoots: 0,
      testProblems: [],
      public: { findings: 2, allowed: 1, unallowlisted: 1 },
      test: { findings: 0, allowed: 0, unallowlisted: 0 },
      requiredByRule: { findings: 0, allowed: 0, unallowlisted: 0 },
      internal: { findings: 2, allowed: 1, unallowlisted: 1 },
    });
    expect(backlog.declaredPublicSurface.map(({ symbol }) => symbol)).toEqual(["PublicType"]);
    expect(backlog.internalDeadExports.map(({ symbol }) => symbol)).toEqual(["internalThing"]);
    expect(backlog.trees.map(({ id, count }) => ({ id, count }))).toEqual([
      { id: "core", count: 1 },
    ]);
  });

  it("lists the four classes separately and groups only internal dead by tree", () => {
    const backlog = backlogOf({
      findings: [
        finding("packages/core/src/api/authoring.ts", "PublicType", "type", "public"),
        finding("packages/core/src/internal/fixture.ts", "fixtureValue", "export", "test"),
        finding("packages/core/src/internal/owner.ts", "RequiredType", "type", "requiredByRule"),
        finding("packages/core/src/internal/thing.ts", "internalThing"),
      ],
      allowlist: [
        entry("packages/core/src/internal/fixture.ts", "fixtureValue", undefined, "test"),
      ],
      surface: {
        packages: ["@trailstep/core"],
        problems: [],
        testRoots: 1,
        testProblems: ["packages/core/src/internal/fixture.test.ts: cannot resolve"],
      },
    });

    expect(backlog.surface.public).toEqual({ findings: 1, allowed: 0, unallowlisted: 1 });
    expect(backlog.surface.test).toEqual({ findings: 1, allowed: 1, unallowlisted: 0 });
    expect(backlog.surface.requiredByRule).toEqual({
      findings: 1,
      allowed: 0,
      unallowlisted: 1,
    });
    expect(backlog.surface.internal).toEqual({ findings: 1, allowed: 0, unallowlisted: 1 });
    expect(backlog.testOnlyExports).toEqual([]);
    expect(backlog.requiredByRuleExports.map(({ symbol }) => symbol)).toEqual(["RequiredType"]);
    expect(backlog.surface.testRoots).toBe(1);
    expect(backlog.surface.testProblems).toEqual([
      "packages/core/src/internal/fixture.test.ts: cannot resolve",
    ]);
    expect(backlog.trees.map(({ id, count }) => ({ id, count }))).toEqual([
      { id: "core", count: 1 },
    ]);
    expect(backlog.trees[0]?.findings.map(({ symbol }) => symbol)).toEqual(["internalThing"]);
  });

  it("assigns a finding to the deepest declared root", () => {
    const backlog = backlogOf({
      findings: [
        finding("packages/core/src/internal/run-store/a.ts", "nested"),
        finding("packages/core/src/other/b.ts", "outer"),
      ],
      trees: [
        { id: "core", root: "packages/core" },
        { id: "internal", root: "packages/core/src/internal" },
      ],
    });

    expect(backlog.trees.map(({ id, count }) => ({ id, count }))).toEqual([
      { id: "core", count: 1 },
      { id: "internal", count: 1 },
    ]);
    expect(backlog.trees[0]?.findings[0]?.symbol).toBe("outer");
  });

  it("carries the artifacts the fix pass needs: other findings, problems, expiry and staleness", () => {
    const backlog = backlogOf({
      findings: [
        finding("packages/core/src/a.ts", "alpha"),
        finding("packages/core/src/a.ts", "beta"),
      ],
      allowlist: [
        entry("packages/core/src/a.ts", "beta", "2020-01-01"),
        entry("packages/core/src/a.ts", "gone"),
      ],
      other: [
        { kind: "dependency", file: "package.json", symbol: "@trailstep/provider-pi" },
        {
          kind: "file",
          file: "packages/cli/src/fixture.ts",
          symbol: "packages/cli/src/fixture.ts",
        },
      ],
      problems: [{ index: null, message: "allowlist is not valid JSON: unexpected end" }],
    });

    expect(backlog.other.map(({ kind }) => kind)).toEqual(["dependency", "file"]);
    expect(backlog.expiredEntries.map(({ symbol }) => symbol)).toEqual(["beta"]);
    expect(backlog.staleEntries.map(({ symbol }) => symbol)).toEqual(["gone"]);
    expect(backlog.allowlistProblems).toHaveLength(1);
    expect(backlog.counts.expired).toBe(1);
    expect(backlog.counts.stale).toBe(1);
    expect(backlog.trees[0]?.findings.map(({ symbol }) => symbol)).toEqual(["alpha", "beta"]);
  });
});
