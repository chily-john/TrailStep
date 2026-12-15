/**
 * The core tree's policy body, the checker's neutral tree, and the shared
 * conventions every other tree reuses.
 *
 * This is the historical blocking baseline: its rank table, unranked groups and
 * families are the values the pre-registry manifest declared. `factory-arch` is
 * neutral and reuses the same conventions.
 */

import { CONCEPT_ROSTER, FACTORY_ARCH_CONCEPT_ROSTER, FOLDER_LEXICON } from "./concept-roster.js";
import type { ArchConventions, ArchTree, RankLayer, UnrankedGroup } from "./tree-types.js";

/** The core tree's conventions; every other tree reuses them. */
export const CORE_CONVENTIONS = {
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
  // N-3: compare exported object types across modules only when each has at
  // least three members, and call a pair a duplicate at 70% overlap.
  conceptOverlap: { threshold: 0.7, minimumMembers: 3 },
} as const satisfies ArchConventions;

/**
 * The core tree's rank table (unchanged values).
 *
 * G2's layer order is the flattened `docGroups`: every import must point to a
 * group that appears earlier in it. Rank 0 is ordered `json, contracts`, so
 * `contracts → json` is downward and `json → contracts` is upward — the
 * one-way rule is owned by the order, with no peer-import exception. Folders
 * that share a `targetGroup` share a layer.
 */
const CORE_RANKS = [
  {
    rank: 0,
    docGroups: ["json", "contracts"],
    forbiddenPeers: [],
    groups: [
      {
        name: "json",
        root: "packages/core/src/json",
        targetGroup: "json",
      },
      {
        name: "contracts",
        root: "packages/core/src/contracts",
        targetGroup: "contracts",
      },
    ],
  },
  {
    rank: 1,
    docGroups: ["authoring"],
    forbiddenPeers: [],
    groups: [
      {
        name: "authoring",
        root: "packages/core/src/internal/authoring",
        targetGroup: "authoring",
      },
    ],
  },
  {
    rank: 2,
    docGroups: ["providers", "run-store"],
    // §8.1: rank 2 "May import 0–1" — the two groups of the band are closed
    // to each other. `run-store → providers` is ordered downward by
    // `docGroups`, so the layer list alone would let it pass; this pair is
    // what makes the band exclusion real.
    forbiddenPeers: [{ from: "providers", to: "run-store" }],
    groups: [
      {
        name: "manifests",
        root: "packages/core/src/internal/providers/manifests",
        targetGroup: "providers",
      },
      {
        name: "targeting",
        root: "packages/core/src/internal/providers/targeting",
        targetGroup: "providers",
      },
      {
        name: "cli-runtime",
        root: "packages/core/src/internal/providers/cli-runtime",
        targetGroup: "providers",
      },
      {
        name: "mcp-config",
        root: "packages/core/src/internal/providers/mcp-config",
        targetGroup: "providers",
      },
      {
        name: "run-store",
        root: "packages/core/src/internal/run-store",
        targetGroup: "run-store",
      },
    ],
  },
  {
    rank: 3,
    docGroups: ["execution", "evidence"],
    // §8.1: rank 3 "May import 0–2" and `execution ↮ evidence` — "never, in
    // either direction". `execution → evidence` is caught by the layer order;
    // the reverse edge is ordered downward, so the pair is the load-bearing
    // half.
    forbiddenPeers: [{ from: "execution", to: "evidence" }],
    groups: [
      {
        name: "execution",
        root: "packages/core/src/internal/execution",
        targetGroup: "execution",
      },
      {
        name: "evidence",
        root: "packages/core/src/internal/evidence",
        targetGroup: "evidence",
      },
    ],
  },
] as const satisfies readonly RankLayer[];

/** §8.1: `deprecations` has no rank; a leaf policy artifact that imports rank 0. */
const CORE_UNRANKED_GROUPS = [
  {
    name: "deprecations",
    root: "packages/core/src/deprecations",
    targetGroup: "deprecations",
    allowedImportRanks: [0],
  },
] as const satisfies readonly UnrankedGroup[];

/**
 * Owner folders whose public front door is `<folder>.types.ts` (V-6/N-2).
 * The front-door filename is derived from the folder name, never listed here.
 */
const CORE_TYPE_ONLY_FAMILIES = [
  "packages/core/src/contracts/agents",
  "packages/core/src/contracts/events",
  "packages/core/src/contracts/process",
  "packages/core/src/contracts/run-context",
  "packages/core/src/contracts/run-state",
  "packages/core/src/contracts/shapes",
] as const;

/** W6 has materialized every declared contract family; keep the list empty. */
const CORE_CONTRACT_FAMILY_ROOTS = [] as const;

/**
 * Charter P3-D: TrailStep's first durable-fact table (§4.3). Every entry names
 * its artifact pattern, its declared writer module(s) and the modules that read
 * it. N-5 verifies each declared writer exists in the tree and contains a write
 * primitive, every declared reader exists, and every durable artifact literal
 * in production source matches a declared fact.
 */
const CORE_FACTS = [
  {
    name: "run events",
    artifact: "events.jsonl",
    writers: ["packages/core/src/internal/run-store/artifacts/event-log.ts"],
    readers: [
      "packages/core/src/internal/run-store/artifacts/event-log.ts",
      "packages/core/src/internal/run-store/summaries/run-summaries.ts",
    ],
  },
  {
    name: "branch run state",
    artifact: "branches/<id>.state.json",
    writers: ["packages/core/src/internal/run-store/artifacts/json-store.ts"],
    readers: ["packages/core/src/internal/run-store/artifacts/json-store.ts"],
  },
  {
    name: "run lock",
    artifact: "run.lock",
    writers: ["packages/core/src/internal/run-store/run-lock/run-lock.ts"],
    readers: [
      "packages/core/src/internal/run-store/run-lock/run-lock.ts",
      "packages/core/src/internal/run-store/summaries/classify-run-state.ts",
    ],
  },
  {
    name: "run state",
    artifact: "state.json",
    writers: ["packages/core/src/internal/run-store/artifacts/json-store.ts"],
    readers: ["packages/core/src/internal/run-store/artifacts/json-store.ts"],
  },
  {
    name: "global state",
    artifact: "global-state.json",
    writers: ["packages/core/src/internal/run-store/artifacts/json-store.ts"],
    readers: ["packages/core/src/internal/run-store/artifacts/json-store.ts"],
  },
  {
    name: "step output",
    artifact: "steps/<NNNN>/output.json",
    writers: [
      "packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-output.ts",
      "packages/core/src/internal/execution/sub-prompts/run-sub-prompt.ts",
    ],
    readers: [
      "packages/core/src/internal/execution/agents/step-agent-output/read-working-agent-output.ts",
      "packages/core/src/internal/execution/interactive-session/interactive-session-protocol.ts",
    ],
  },
  {
    name: "prompt record",
    artifact: "steps/<NNNN>/prompt.md",
    writers: [
      "packages/core/src/internal/execution/agents/working-agent/run-working-agent-command.ts",
      "packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-prompts.ts",
      "packages/core/src/internal/execution/agents/agent-process/interactive-agent/run-interactive-agent-command.ts",
      "packages/core/src/internal/execution/agents/agent-process/interactive-agent/launch-interactive-agent-target.ts",
    ],
    readers: [
      "packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-args.ts",
      "packages/core/src/internal/execution/agents/working-agent/targets/custom-provider/build-working-agent-args.ts",
      "packages/core/src/internal/execution/agents/agent-process/interactive-agent/run-interactive-agent-command.ts",
      "packages/core/src/internal/execution/agents/agent-process/interactive-agent/launch-interactive-agent-target.ts",
    ],
  },
  {
    name: "wait answer",
    artifact: "steps/<NNNN>/waits/<id>/answer.json",
    writers: ["packages/core/src/internal/run-store/artifacts/wait-artifacts.ts"],
    readers: [
      "packages/core/src/internal/execution/continuation/run-continuation/wait/phase.ts",
      "packages/core/src/internal/run-store/run-state/wait-answer.ts",
      "packages/core/src/internal/run-store/events/wait-events.ts",
    ],
  },
  {
    name: "step attempts log",
    artifact: "attempts.json",
    writers: ["packages/core/src/internal/execution/agents/working-agent/attempts/attempt-log.ts"],
    readers: ["packages/core/src/internal/execution/agents/working-agent/attempts/attempt-log.ts"],
  },
  {
    name: "step usage record",
    artifact: "usage.json",
    writers: [
      "packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-spawn.ts",
    ],
    readers: [
      "packages/core/src/internal/execution/agents/working-agent/targets/manifest-provider/manifest-working-spawn.ts",
    ],
  },
  {
    name: "interactive session protocol",
    artifact: "interactive.json",
    writers: [
      "packages/core/src/internal/execution/agents/agent-process/interactive-agent/run-interactive-agent-command.ts",
    ],
    readers: [
      "packages/core/src/internal/execution/interactive-session/interactive-session-protocol.ts",
      "packages/core/src/internal/execution/resume/reattach-in-progress-step/reattach-in-progress-step.ts",
    ],
  },
  {
    name: "wait request",
    artifact: "request.json",
    writers: ["packages/core/src/internal/run-store/artifacts/wait-artifacts.ts"],
    readers: [
      "packages/core/src/internal/run-store/artifacts/wait-artifacts.ts",
      "packages/core/src/internal/execution/resume/replay-to-waiting-step/replay-to-waiting-step.ts",
    ],
  },
  {
    name: "cancellation marker",
    artifact: "cancel.json",
    writers: ["packages/core/src/internal/execution/cancellation/cancellation.ts"],
    readers: ["packages/core/src/internal/execution/cancellation/cancellation.ts"],
  },
  {
    name: "storage pin",
    artifact: ".trailstep-pin.json",
    writers: ["packages/core/src/internal/run-store/lifecycle/pin.ts"],
    readers: [
      "packages/core/src/internal/run-store/lifecycle/pin.ts",
      "packages/core/src/internal/run-store/lifecycle/paths.ts",
    ],
  },
  {
    name: "archive manifest",
    artifact: "<runId>.manifest.json",
    writers: ["packages/core/src/internal/run-store/lifecycle/archive.ts"],
    readers: [
      "packages/core/src/internal/evidence/archive/archive.ts",
      "packages/core/src/internal/run-store/summaries/run-summaries.ts",
      "packages/core/src/internal/run-store/lifecycle/paths.ts",
    ],
  },
] as const;

/** The six cross-cutting rules and their single declared home modules (P3-D). */
const CORE_RULE_HOMES = [
  {
    rule: "path-resolution",
    home: "packages/core/src/internal/run-store/artifacts/paths.ts",
  },
  {
    rule: "config-write",
    home: "packages/cli/src/internal/project/config/transaction.ts",
  },
  {
    rule: "terminal-state",
    home: "packages/core/src/internal/run-store/events/lifecycle-cycle.ts",
  },
  {
    rule: "attempt-accounting",
    home: "packages/core/src/internal/run-store/run-state/attempts.ts",
  },
  {
    rule: "schema-version",
    home: "packages/core/src/contracts/run-state/run-state.types.ts",
  },
  {
    rule: "run-identity",
    home: "packages/core/src/internal/run-store/run-identifier.ts",
  },
] as const;

/**
 * T-3/T-4's expiring per-file allowlist (shared policy, kept with the tree
 * bodies so `manifest.ts` stays under the Biome file-line cap). The eleven
 * entries are the reviewed T-3c no-production-edge exemptions for tests whose
 * subject is repository content, a subprocess, a component or test support;
 * every entry carries OI-016 and the same expiry.
 */
export const TEST_QUALITY_POLICY = {
  reviewedOn: "2026-12-14",
  declarations: [
    {
      path: "factory/arch/src/arch/engine/portability.test.ts",
      check: "test-no-production-call",
      reason:
        "scans engine source files for repository strings; the subject is repository content, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/cli/src/internal/agents/trailstep-skill/trailstep-skill.test.ts",
      check: "test-no-production-call",
      reason:
        "asserts packaged SKILL.md content; the subject is generated documentation, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/cli/src/internal/commands/integrations/mcp/command.test.ts",
      check: "test-no-production-call",
      reason:
        "drives the production CLI main through a subprocess wrapper, so the graph cannot see the runtime edge",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/cli/src/internal/packages/providers/provider-authoring-skill.test.ts",
      check: "test-no-production-call",
      reason:
        "asserts provider skill documentation content; the subject is repository docs, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/cli/src/internal/packages/providers/provider-docs-links.test.ts",
      check: "test-no-production-call",
      reason:
        "asserts README documentation links; the subject is repository docs, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/create-flows/src/architecture-charter/steps/inventory/script.test.ts",
      check: "test-no-production-call",
      reason:
        "executes scripts/arch-inventory.ts as a subprocess; the script is outside the analyzed tree",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/create-flows/src/feature-implementation/shared/story/story-contract.test.ts",
      check: "test-no-production-call",
      reason:
        "asserts prompt markdown content; the subject is prompt text, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/create-flows/src/public-positioning.test.ts",
      check: "test-no-production-call",
      reason:
        "asserts package.json, README and export source text; the subject is package metadata, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/dashboard/src/App.test.ts",
      check: "test-no-production-call",
      reason: "asserts App.svelte source text; the component is not a production TS import edge",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/dashboard/src/server/test-fixtures.test.ts",
      check: "test-no-production-call",
      reason:
        "exercises the dashboard test-fixtures helper; the subject is test support, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
    {
      path: "packages/sub-agents/src/public-positioning.test.ts",
      check: "test-no-production-call",
      reason:
        "asserts package.json, README and export source text; the subject is package metadata, not a production import",
      finding: "OI-016",
      expires: "2027-12-31",
    },
  ],
} as const;

/** The blocking baseline tree; its values are the historical manifests. */
export const CORE_TREE = {
  id: "core",
  layer: "runtime",
  root: "packages/core",
  tsconfig: "packages/core/tsconfig.json",
  // D4: `packages/core/test` is cross-cutting tests in a separate folder (T-2);
  // the include glob is what brings them into coverage.
  include: ["test/**/*.ts"],
  // `vitest.config.ts` is toolchain, not package source; sourceOutOfScope in
  // the registry records it with a reason instead of silently ignoring it.
  // Core is the historical blocking baseline: S1 consumes this gate instead of
  // hard-coding the core verdict in the CLI.
  gate: "block",
  ranks: CORE_RANKS,
  unrankedGroups: CORE_UNRANKED_GROUPS,
  typeOnlyFamilies: CORE_TYPE_ONLY_FAMILIES,
  contractFamilyRoots: CORE_CONTRACT_FAMILY_ROOTS,
  concepts: CONCEPT_ROSTER,
  facts: CORE_FACTS,
  ruleHomes: CORE_RULE_HOMES,
  folderLexicon: FOLDER_LEXICON,
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;

/**
 * The checker's own tree: one unranked group rooted at its `src`, neutral
 * conventions, no families. S2 gave it the same structural guarantees as core
 * (capability folders, owner-named front doors, routed imports), so it is a
 * blocking tree: its strict set must stay at zero.
 */
export const FACTORY_ARCH_TREE = {
  id: "factory-arch",
  layer: "tooling",
  root: "factory/arch",
  tsconfig: "factory/arch/tsconfig.json",
  // The build tsconfig excludes `*.test.ts` so `dist` stays production-only;
  // the analysis tree re-adds them through the S0 include mechanism, so T-1/T-2
  // and the test counts still see every test file.
  include: ["src/**/*.ts"],
  gate: "block",
  ranks: [],
  unrankedGroups: [
    {
      // The validator's root/name rule requires the name to be the root's
      // final segment, so the single group is named for its folder.
      name: "src",
      root: "factory/arch/src",
      targetGroup: "src",
      allowedImportRanks: [],
    },
  ],
  typeOnlyFamilies: [],
  contractFamilyRoots: [],
  // The checker's N-3 roster declares the engine's graph vocabulary and the
  // four `Engine*` mirrors it deliberately keeps apart from tree policy; see
  // `FACTORY_ARCH_CONCEPT_ROSTER` for the layering reason per pair.
  concepts: FACTORY_ARCH_CONCEPT_ROSTER,
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;
