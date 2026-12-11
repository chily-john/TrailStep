/**
 * The policy-content pin: every silencing surface in the registry, written out
 * as a literal table.
 *
 * A scorecard number can fall by editing policy instead of code: a thirteenth
 * coverage deferral, a narrower `include`, a rewritten `sourceOutOfScope`
 * reason, a re-labelled docGroup, a demoted rule, a widened budget. Each edit
 * arrives as a small, plausible literal, so this file makes every one of them
 * a failing test whose diff a reviewer can read.
 *
 * The expected values below are literals, never derived from the object under
 * test: reading the registry back into its own expectation would pin nothing.
 * The existing pins stay (`report.test.ts` pins ids, layers, gates, edges and
 * the analyzed set; `manifest.test.ts` pins the rule table and the conventions)
 * — this file owns the per-tree *bodies* and the shared silencing surfaces, so
 * do not delete an old assertion to avoid the duplication.
 */

import { describe, expect, it } from "vitest";
import { type ArchConventions, manifest, type RuleId, type RuleSeverity } from "../manifest.js";
import type { ArchTree, LanguageAdapter, TreeExclude, TreeGate } from "./trees.js";

/** One tree's body as the registry declares it, with absent lists made explicit. */
interface PinnedTreeBody {
  readonly id: string;
  readonly layer: string;
  readonly root: string;
  readonly tsconfig: string | undefined;
  readonly gate: TreeGate;
  readonly include: readonly string[];
  readonly exclude: readonly TreeExclude[];
  readonly adapters: readonly LanguageAdapter[];
  readonly dispatchers: readonly string[];
  readonly typeOnlyFamilies: readonly string[];
  readonly contractFamilyRoots: readonly string[];
}

/**
 * All thirteen tree bodies, in registry order (the scorecard, SARIF and the
 * generated skill all emit in it). `include` widens the analyzed set beyond
 * tsconfig; `exclude` and `dispatchers` are the only other ways a tree can
 * change what is measured or what a cycle is allowed to be. `adapters` is the
 * declared non-TypeScript import surface; it is data the rules never see.
 * Every absent list is written as `[]` because "absent" and "empty" are the
 * same policy.
 */
const PINNED_TREES = [
  {
    id: "core",
    layer: "runtime",
    root: "packages/core",
    tsconfig: "packages/core/tsconfig.json",
    gate: "block",
    adapters: [],
    include: ["test/**/*.ts"],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [
      "packages/core/src/contracts/agents",
      "packages/core/src/contracts/events",
      "packages/core/src/contracts/process",
      "packages/core/src/contracts/run-context",
      "packages/core/src/contracts/shapes",
    ],
    contractFamilyRoots: [],
  },
  {
    id: "factory-arch",
    layer: "tooling",
    root: "factory/arch",
    tsconfig: "factory/arch/tsconfig.json",
    gate: "block",
    adapters: [],
    include: ["src/**/*.ts"],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "authoring",
    layer: "surfaces",
    root: "packages/authoring",
    tsconfig: "packages/authoring/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "cli",
    layer: "products",
    root: "packages/cli",
    tsconfig: "packages/cli/tsconfig.json",
    gate: "block",
    adapters: [],
    include: ["test/**/*.ts"],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "create-flows",
    layer: "products",
    root: "packages/create-flows",
    tsconfig: "packages/create-flows/tsconfig.json",
    gate: "report",
    adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
    include: [],
    exclude: [],
    dispatchers: [
      "packages/create-flows/src/feature-implementation/steps/story/story-router",
      "packages/create-flows/src/feature-implementation/steps/strategy/planning-checkpoint",
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "dashboard",
    layer: "products",
    root: "packages/dashboard",
    tsconfig: "packages/dashboard/tsconfig.json",
    gate: "report",
    // PF9 S2: the SFCs are a declared component surface, not a
    // sourceOutOfScope record. The adapter is the resolution mechanism.
    adapters: [{ id: "svelte", extension: ".svelte", role: "component", parser: "script-block" }],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "mcp",
    layer: "transport",
    root: "packages/mcp",
    tsconfig: "packages/mcp/tsconfig.json",
    gate: "block",
    adapters: [],
    include: ["test/**/*.ts"],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "provider-claude",
    layer: "surfaces",
    root: "packages/provider-claude",
    tsconfig: "packages/provider-claude/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "provider-codex",
    layer: "surfaces",
    root: "packages/provider-codex",
    tsconfig: "packages/provider-codex/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "provider-gemini",
    layer: "surfaces",
    root: "packages/provider-gemini",
    tsconfig: "packages/provider-gemini/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "provider-pi",
    layer: "surfaces",
    root: "packages/provider-pi",
    tsconfig: "packages/provider-pi/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "sub-agents",
    layer: "products",
    root: "packages/sub-agents",
    tsconfig: "packages/sub-agents/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
  {
    id: "trailtest",
    layer: "surfaces",
    root: "packages/trailtest",
    tsconfig: "packages/trailtest/tsconfig.json",
    gate: "block",
    adapters: [],
    include: [],
    exclude: [],
    dispatchers: [],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
  },
] as const satisfies readonly PinnedTreeBody[];

/** The effective body `treeManifest()` sees: an absent optional list is empty. */
function effectiveBody(tree: ArchTree): PinnedTreeBody {
  return {
    id: tree.id,
    layer: tree.layer,
    root: tree.root,
    tsconfig: tree.tsconfig,
    gate: tree.gate,
    include: tree.include ?? [],
    exclude: tree.exclude ?? [],
    adapters: tree.adapters ?? [],
    dispatchers: tree.dispatchers ?? [],
    typeOnlyFamilies: tree.typeOnlyFamilies,
    contractFamilyRoots: tree.contractFamilyRoots,
  };
}

/**
 * Every non-source surface the checker records instead of silently skipping,
 * reason strings included: widening a path and softening a reason are both
 * scope changes, and only the full content makes either visible in review.
 * `manifest-validation.test.ts` pins the paths; this table pins the content.
 */
const PINNED_SOURCE_OUT_OF_SCOPE = [
  {
    path: "scripts/**",
    reason:
      "Pre-install entry points run before `pnpm install`; `node:` imports only, not package source.",
  },
  {
    path: "vitest.config.ts",
    reason: "Root test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "packages/core/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "packages/authoring/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "packages/cli/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "packages/create-flows/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "packages/provider-pi/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "packages/sub-agents/vitest.config.ts",
    reason: "Package test-runner config; toolchain, not analyzed source.",
  },
  {
    path: "factory/arch/launch.mjs",
    reason:
      "Node launcher shim for the committed TS loader; a `.mjs` script, outside the source extensions.",
  },
  {
    path: "factory/arch/typescript-loader.mjs",
    reason: "Node module-resolution hook; a `.mjs` script, outside the source extensions.",
  },
] as const;

/** The two folder classes and the Biome-owned file cap, verbatim from §8. */
const PINNED_BUDGETS = {
  folderWidth: { owner: { gate: 8 }, bandRoot: { gate: 12 } },
  fileLines: {
    limit: 600,
    owner: "biome",
    biomeRule: "style/noExcessiveLinesPerFile",
  },
} as const;

/**
 * The rule table's order and every severity: 15 strict, 2 report (G3, G6) and
 * 3 review (S-3, M-2, M-7). G7 is deliberately absent (knip owns dead exports),
 * so it cannot appear here — `Record<RuleId, RuleSeverity>` would reject it.
 */
const PINNED_RULE_SEVERITY = {
  G1: "strict",
  G2: "strict",
  G3: "report",
  G4: "strict",
  G5: "strict",
  G6: "report",
  G8: "strict",
  G9: "strict",
  "S-3": "review",
  "S-5": "strict",
  "S-6": "strict",
  "S-9": "strict",
  "V-4": "strict",
  "V-6": "strict",
  "N-1": "strict",
  "M-2": "review",
  "M-6": "strict",
  "M-7": "review",
  "T-1": "strict",
  "T-2": "strict",
} as const satisfies Readonly<Record<RuleId, RuleSeverity>>;

/** Demotion is the only shaving mechanism; the floor and both preconditions. */
const PINNED_DEMOTION_PROTOCOL = {
  minimumNoiseCount: 10,
  requiresReviewedCommit: true,
  requiresScorecardTelemetry: true,
} as const;

/** The vocabulary the rule layer reads; every field is policy, not a rule detail. */
const PINNED_CONVENTIONS = {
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
} as const satisfies ArchConventions;

describe("policy content pin", () => {
  it("pins every tree body in registry order", () => {
    const measured = manifest.trees.map(effectiveBody);
    expect(measured.map((tree) => tree.id)).toEqual(PINNED_TREES.map((tree) => tree.id));
    for (const [index, pinned] of PINNED_TREES.entries()) {
      // The message names the tree, so a gate/include edit fails as
      // `tree "dashboard"` rather than as an anonymous array diff.
      expect(measured[index], `tree "${pinned.id}" body`).toEqual(pinned);
    }
  });

  it("pins the coverage exemptions", () => {
    // Deliberately empty: every workspace package is a tree today. The deferral
    // mechanism and its S3-only validation stay (a fixture test still exercises
    // them), but a new package without a tree must fail the coverage guard; an
    // exemption added here would be that silence, so this pin makes it visible.
    expect(manifest.coverageExemptions).toEqual([]);
    // The per-rule path exemption list is the other "documented exception"
    // mechanism, and it is empty at green for the same reason.
    expect(manifest.exemptions).toEqual([]);
  });

  it("pins every sourceOutOfScope entry, reasons included", () => {
    expect(manifest.sourceOutOfScope.map((entry) => entry.path)).toEqual(
      PINNED_SOURCE_OUT_OF_SCOPE.map((entry) => entry.path),
    );
    for (const [index, pinned] of PINNED_SOURCE_OUT_OF_SCOPE.entries()) {
      expect(manifest.sourceOutOfScope[index], `sourceOutOfScope "${pinned.path}"`).toEqual(pinned);
    }
  });

  it("pins the folder and file budgets", () => {
    expect(manifest.budgets).toEqual(PINNED_BUDGETS);
  });

  it("pins the rule order and every rule's severity", () => {
    expect(manifest.ruleOrder).toEqual(Object.keys(PINNED_RULE_SEVERITY));
    const measured = Object.fromEntries(
      manifest.ruleOrder.map((ruleId) => [ruleId, manifest.rules[ruleId].severity]),
    );
    expect(measured).toEqual(PINNED_RULE_SEVERITY);
    expect(Object.hasOwn(manifest.rules, "G7")).toBe(false);
  });

  it("pins the demotion log and the demotion protocol", () => {
    expect(manifest.demotions).toEqual([]);
    expect(manifest.demotionProtocol).toEqual(PINNED_DEMOTION_PROTOCOL);
  });

  it("pins the conventions the rules read", () => {
    expect(manifest.conventions).toEqual(PINNED_CONVENTIONS);
  });
});
