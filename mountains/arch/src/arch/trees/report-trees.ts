/**
 * The generated package trees: every workspace package with no measured folder
 * ladder of its own shares one neutral shape.
 */

import { repoPackagePathForId } from "../../repo/repo.js";
import { MCP_CONCEPT_ROSTER, SUB_AGENTS_CONCEPT_ROSTER } from "./concept-roster.js";
import { CORE_CONVENTIONS } from "./core-trees.js";
import type { ArchTree, ConceptEntry, LanguageAdapter, TreeGate } from "./tree-types.js";

/** One package tree: its package id, layer, gate and any tree-relative include. */
interface ReportTreeSpec {
  readonly id: string;
  /** One of the registry's `treeLayers` ids. */
  readonly layer: string;
  /** Tree-root-relative globs; only a package with a `test/` folder needs one. */
  readonly include?: readonly string[];
  /** Declared non-TypeScript import adapters (data; no rule reads them). */
  readonly adapters?: readonly LanguageAdapter[];
  /** Defaults to `report`; a tree is promoted to `block` at measured strict 0. */
  readonly gate?: TreeGate;
  /** The tree's N-3 concept roster, when it declares deliberate distinctions. */
  readonly concepts?: readonly ConceptEntry[];
}

/**
 * The dashboard's Svelte single-file components (PF9 S2). A component is code,
 * not a leaf asset: the engine parses its `<script>` block and keeps it in the
 * separate `components`/`componentEdges` collections, so no source rule sees
 * it. Declared here rather than as a `sourceOutOfScope` record, an `include`
 * glob or a `sourceExtensions` entry: the adapter is the resolution mechanism.
 */
const DASHBOARD_ADAPTERS: readonly LanguageAdapter[] = [
  { id: "svelte", extension: ".svelte", role: "component", parser: "script-block" },
];

/**
 * S3 rollout: every remaining workspace package is now a tree. The ids are the
 * data (the package name is also the tree id and its root's last segment); the
 * body is produced by `reportTree` so all ten trees share exactly one neutral
 * shape: one unranked `src` group, no families, and the `report` gate unless
 * that tree has earned `block`. `cli` left this list in C5: it has its own
 * `CLI_TREE` entry with the folder ranks that slice derived.
 *
 * `cli` is not in this list: it has its own `CLI_TREE` entry (above) with the
 * folder ranks C5/C6 derived. `create-flows` left in A6 for the same reason:
 * its own `CREATE_FLOWS_TREE` carries the declared dispatcher and the rank
 * ladder. Of the generated trees only `mcp` has a `engine/mcp/test` folder
 * today (T-2 cross-cutting tests), so it alone needs an `include` here; core's
 * tree already includes its own, and `cli`'s include sits on its `CLI_TREE`
 * entry.
 */
export const REPORT_PACKAGE_TREES = [
  { id: "authoring", layer: "surfaces", gate: "block" },
  // PF12 promotes dashboard: the SFC is a component node, so no resolution
  // error holds the tree back.
  {
    id: "dashboard",
    layer: "products",
    include: ["test/**/*.ts"],
    adapters: DASHBOARD_ADAPTERS,
    gate: "block",
  },
  // S4 fixes the tools front door and promotes mcp to the blocking gate.
  {
    id: "mcp",
    layer: "transport",
    include: ["test/**/*.ts"],
    gate: "block",
    concepts: MCP_CONCEPT_ROSTER,
  },
  { id: "provider-claude", layer: "surfaces", gate: "block" },
  { id: "provider-codex", layer: "surfaces", gate: "block" },
  { id: "provider-gemini", layer: "surfaces", gate: "block" },
  { id: "provider-pi", layer: "surfaces", gate: "block" },
  {
    id: "sub-agents",
    layer: "mountains",
    gate: "block",
    concepts: SUB_AGENTS_CONCEPT_ROSTER,
  },
  { id: "trailtest", layer: "surfaces", gate: "block" },
  { id: "create-flows", layer: "legacy", gate: "block" },
] as const satisfies readonly ReportTreeSpec[];

/** Builds one package tree; every generated tree starts with no dispatchers. */
export function reportTree(spec: ReportTreeSpec): ArchTree {
  const root = repoPackagePathForId(spec.id);
  if (root === undefined) {
    throw new Error(
      `workspace package for tree "${spec.id}" was not discovered by the layout reader`,
    );
  }
  const tree: ArchTree = {
    id: spec.id,
    layer: spec.layer,
    root,
    tsconfig: `${root}/tsconfig.json`,
    gate: spec.gate ?? "report",
    ranks: [],
    dispatchers: [],
    unrankedGroups: [
      {
        name: "src",
        root: `${root}/src`,
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: CORE_CONVENTIONS,
  };
  const withAdapters = spec.adapters === undefined ? tree : { ...tree, adapters: spec.adapters };
  const withConcepts =
    spec.concepts === undefined ? withAdapters : { ...withAdapters, concepts: spec.concepts };
  return spec.include === undefined ? withConcepts : { ...withConcepts, include: spec.include };
}
