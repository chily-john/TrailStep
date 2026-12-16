/**
 * The create-flows tree's rank ladder, declared dispatcher and registry entry.
 *
 * A5 gave the package front doors; A6 is the data-only slice that declares the
 * one dispatcher and the five-layer ladder. PF9-S1 declares the Markdown
 * `?raw` adapter, so the ten prompt fragments resolve as recorded assets
 * instead of resolution errors; PF12 promotes the tree once that adapter leaves
 * zero resolution errors, so the recorded imports no longer hold the gate back.
 */

import path from "node:path";
import { CREATE_FLOWS_CONCEPT_ROSTER } from "./concept-roster.js";
import { CORE_CONVENTIONS } from "./core-trees.js";
import type { ArchTree, RankLayer } from "./tree-types.js";

/** The create-flows tree's one root prefix. */
const CREATE_FLOWS_SRC = "packages/create-flows/src";

/**
 * The create-flows rank ladder, derived from the measured production group graph.
 *
 * `shared` is rank 0. `story` and `review` share rank 1 (`story-loop`) because
 * they are the one measured same-layer cycle, accepted only through the declared
 * `story-router` dispatcher; giving them separate labels would leave G2 ordering
 * `review → story` upward. `strategy`, `bootstrap` and the three systems sit
 * upward in the measured direction, each above the next. `feature-implementation`
 * is deliberately NOT a group: leaving it a plain folder keeps its parent `src`
 * outside every group, which is what takes the three band containers out of G4's
 * scope. `steps` cannot be a group either — its basename collides with
 * `architecture-charter/steps`, and `prompts`, `shared/story` and `src/index.ts`
 * stay ungrouped because no measured group edge needs them.
 */
const CREATE_FLOWS_LAYERS = [
  [["shared"], [["shared", "shared"]]],
  [
    ["story-loop"],
    [
      ["feature-implementation/steps/story", "story-loop"],
      ["feature-implementation/steps/review", "story-loop"],
    ],
  ],
  [["strategy"], [["feature-implementation/steps/strategy", "strategy"]]],
  [["bootstrap"], [["feature-implementation/steps/bootstrap", "bootstrap"]]],
  [
    ["systems"],
    [
      ["architecture-charter", "systems"],
      ["grill-it-away", "systems"],
      ["take-it-away", "systems"],
    ],
  ],
] as const;

const CREATE_FLOWS_RANKS = CREATE_FLOWS_LAYERS.map(([docGroups, groups], rank) => ({
  rank,
  docGroups,
  forbiddenPeers: [],
  groups: groups.map(([suffix, targetGroup]) => ({
    name: path.posix.basename(suffix),
    root: `${CREATE_FLOWS_SRC}/${suffix}`,
    targetGroup,
  })),
})) satisfies readonly RankLayer[];

/**
 * The create-flows tree: A5's front doors plus A6's declared dispatcher and
 * eight rank groups. PF9-S1 declares the Markdown `?raw` adapter, so the ten
 * prompt fragments are recorded assets rather than resolution errors; PF12
 * promotes the tree to the blocking gate on that zero-resolution-error report.
 */
export const CREATE_FLOWS_TREE = {
  id: "create-flows",
  layer: "products",
  root: "packages/create-flows",
  tsconfig: "packages/create-flows/tsconfig.json",
  // Test-only fixtures now live in the cross-cutting test/ folder; the include
  // glob is what brings them into the analyzed set.
  include: ["test/**/*.ts"],
  gate: "block",
  ranks: CREATE_FLOWS_RANKS,
  // The ten prompt fragments are imported with Vite's `?raw` query. They are
  // leaf data, not source files: the adapter records them and never parses or
  // edges them, so no rule sees a `prompts/` folder as graph input.
  adapters: [{ id: "markdown-raw", extension: ".md", query: "?raw", role: "asset" }],
  dispatchers: [
    "packages/create-flows/src/feature-implementation/steps/story/story-router",
    // PF5 rerouted the failed strategy-review retry through
    // `planning-checkpoint/route-failed-review.ts`, so the five-folder
    // `strategy` loop is mediated by this second dispatcher instead of
    // bypassing the checkpoint via a direct review → planner edge.
    "packages/create-flows/src/feature-implementation/steps/strategy/planning-checkpoint",
  ],
  unrankedGroups: [],
  typeOnlyFamilies: [],
  contractFamilyRoots: [],
  // The N-3 roster declares the proposal stages and the strategy step inputs
  // that share member names but not value types; the reasons live in
  // `concept-roster.ts`.
  concepts: CREATE_FLOWS_CONCEPT_ROSTER,
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;
