/**
 * The cli tree's measured folder ranks and its registry entry.
 *
 * C5 derived the ladder, C6 re-layered it by removing an edge, and C7 promoted
 * the tree to `block` at measured strict 0; the comments on the tables below
 * carry that history.
 */

import path from "node:path";
import { CLI_CONCEPT_ROSTER } from "./concept-roster.js";
import { CORE_CONVENTIONS } from "./core-trees.js";
import type { ArchTree, RankLayer, UnrankedGroup } from "./tree-types.js";

/** The cli tree's one root prefix: a group is `internal/<suffix>`. */
const CLI_INTERNAL = "packages/cli/src/internal";

/**
 * The cli tree's folder ranks, derived from the measured production group graph.
 *
 * Each layer is a set of groups with no upward edge between them. C5 had to put
 * `packages` and `workflows` in one layer because a provider package imported the
 * workflow registry's scope type, while a workflow package installed through the
 * package installer. C6 removed that edge instead of ranking it: the registry's
 * vocabulary (`WorkflowRegistryScope` and its four siblings) is a leaf type
 * module, so it moved to the rank-0 `workflow-vocabulary` capability that both
 * layers now import. `packages` then sits below `workflows`, and the one edge
 * they keep (`workflows/packages → packages/installer`) points down.
 *
 * `command-contract` is rank 0 because 100+ cross-folder imports used to target
 * `command.types.ts` before it became a folder with a door. `workflow-vocabulary`
 * joins it at rank 0: both are shared shape that every higher layer may name,
 * neither imports the other, and a docGroup appears in exactly one rank. `commands`
 * is one layer so a command band may compose another (the `add` command uses the
 * providers command's helpers); `registry` sits above them because it is the only
 * folder that imports every command.
 *
 * `internal/` has exactly eight children — one per rank-0 capability plus
 * `project`, `packages`, `workflows`, `agents`, `notices` and `commands` — which is
 * its G5 owner-folder gate. The next capability under `internal/` needs a band,
 * not a ninth sibling.
 *
 * The table is `[docGroups, groups]` per rank, each group `[root suffix,
 * targetGroup]`. A layer's index IS its rank, a group's root is
 * `packages/cli/src/internal/<suffix>`, and its name is the suffix's last
 * segment — so the validator's name/root rule holds by construction.
 */
const CLI_LAYERS = [
  [
    ["contract"],
    [
      ["command-contract", "contract"],
      ["workflow-vocabulary", "contract"],
    ],
  ],
  [["project"], [["project", "project"]]],
  [["packages"], [["packages", "packages"]]],
  [["workflows"], [["workflows", "workflows"]]],
  [["agents"], [["agents", "agents"]]],
  [["notices"], [["notices", "notices"]]],
  [
    ["commands"],
    [
      ["commands/run-lifecycle", "commands"],
      ["commands/run-control", "commands"],
      ["commands/workflow-library", "commands"],
      ["commands/project-maintenance", "commands"],
      ["commands/integrations", "commands"],
    ],
  ],
  [["registry"], [["commands/registry", "registry"]]],
] as const;

const CLI_RANKS = CLI_LAYERS.map(([docGroups, groups], rank) => ({
  rank,
  docGroups,
  forbiddenPeers: [],
  groups: groups.map(([suffix, targetGroup]) => ({
    name: path.posix.basename(suffix),
    root: `${CLI_INTERNAL}/${suffix}`,
    targetGroup,
  })),
})) satisfies readonly RankLayer[];

/**
 * The cli tree's unranked leaves: helpers whose direction is one-way and tiny.
 * An unranked group is not unconstrained — its `allowedImportRanks` is the whole
 * of what it may import, and an edge outside that list is a G2 violation.
 */
const CLI_UNRANKED_GROUPS = [
  {
    name: "input",
    root: "packages/cli/src/internal/commands/input",
    targetGroup: "command-contract",
    allowedImportRanks: [] as const,
  },
  {
    name: "observe",
    root: "packages/cli/src/internal/commands/observe",
    targetGroup: "command-contract",
    allowedImportRanks: [0] as const,
  },
  {
    name: "test-support",
    root: "packages/cli/src/test-support",
    targetGroup: "command-contract",
    allowedImportRanks: [] as const,
  },
] as const satisfies readonly UnrankedGroup[];

/**
 * The cli tree: the package-shape migration's last tree. It keeps the neutral
 * conventions and gains the folder ranks C5 derived and C6 re-layered, so G2
 * enforces direction inside the package instead of staying silent on a single
 * unranked group. C7 promotes it to `block` at measured strict 0.
 */
export const CLI_TREE = {
  id: "cli",
  layer: "products",
  root: "packages/cli",
  tsconfig: "packages/cli/tsconfig.json",
  // C6 moved the two cross-cutting tests to `packages/cli/test` (T-2's only
  // correct home for a test with no unit that spans groups), so the analyzed set
  // has to keep them: `vitest` and this tree check them, not `tsc -p
  // tsconfig.json` (whose `include` stays `src/**/*.ts`, exactly like core and
  // mcp). This is the one `include` change in the slice and it WIDENS coverage —
  // the invariant list forbids narrowing or dodging, never adding a file.
  include: ["test/**/*.ts"],
  // C7: strict 0 on all 19 rules, 0 resolution errors, ranked; M-6 seed proof.
  gate: "block",
  ranks: CLI_RANKS,
  unrankedGroups: CLI_UNRANKED_GROUPS,
  typeOnlyFamilies: [],
  contractFamilyRoots: [],
  // The N-3 roster declares the invocation seams whose overlapping shapes are
  // different contracts; the reasons live in `concept-roster.ts`.
  concepts: CLI_CONCEPT_ROSTER,
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;
