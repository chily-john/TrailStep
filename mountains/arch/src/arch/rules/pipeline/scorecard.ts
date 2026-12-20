import type { ArchManifest, RuleId } from "@mountains/policy";
import type { ArchGraph } from "../../engine/engine.js";
import type { Diagnostic } from "../kernel/kernel.js";
import { buildRuleIndex, diagnosticJson, type FolderClass } from "../kernel/kernel.js";
import {
  type CrossGroupMetric,
  computeDispatcherCycles,
  computeGroupSccs,
  computeOwnerSccs,
  type DispatcherCycles,
  g3CrossGroupMetric,
  groupSccMetric,
  ownerSccMetric,
} from "../rule-graph/rule-graph.js";
import {
  type FolderWidth,
  measureFolderWidths,
  ncaCandidateCount,
} from "../rule-structure/rule-structure.js";
import { DEFAULT_RULE_REGISTRY, type RuleRegistry, repoLevelRuleIds } from "./rule-registry.js";

export type { DispatcherCycles };
// The scorecard owns the metric, so the rule helper is re-exported here for the
// pipeline door without a second module statement to `rule-graph/`.
export { computeDispatcherCycles };

export interface RuleCount {
  readonly severity: string;
  readonly violations: number;
  readonly files: number;
}

/**
 * A tree's rule table contains only per-tree rules. Repo-level rules (G9) are
 * deliberately absent: a zero row would pretend the rule ran inside the tree.
 */
type TreeRuleCounts = Readonly<Partial<Record<RuleId, RuleCount>>>;

interface WidthEntry {
  readonly folder: string;
  readonly width: number;
}

/** One folder class's width telemetry: the gate it answers to and its measured tail. */
interface WidthClassMetric {
  readonly gate: number;
  /** Folders measured in this class (fixture subtrees excluded). */
  readonly folders: number;
  /** Colocated tests across this class; never part of `width`. */
  readonly testChildren: number;
  readonly max: number;
  readonly maxFolder: string;
  readonly overGate: readonly WidthEntry[];
}

/**
 * G5's two classes are reported separately because they have separate gates:
 * an owner folder allows 8 logical children, a declared band root 12.
 */
interface FolderWidthMetric {
  readonly owner: WidthClassMetric;
  readonly bandRoot: WidthClassMetric;
}

interface ScorecardMetrics {
  /**
   * The dispatcher-mediated cycles G1 accepted, plus every stale declaration
   * (`spokes: 0`). The SCC counts below stay the raw measurement.
   */
  readonly dispatcherCycles: readonly DispatcherCycles[];
  readonly scc: {
    readonly value: { readonly count: number; readonly groups: number };
    readonly all: { readonly count: number; readonly groups: number };
    /** Owner-folder SCCs are separate telemetry; group counts stay historical. */
    readonly owners: {
      readonly value: { readonly count: number; readonly folders: number };
      readonly all: { readonly count: number; readonly folders: number };
    };
  };
  readonly nca: { readonly candidates: number; readonly violations: number };
  readonly folderWidth: FolderWidthMetric;
  readonly crossGroup: CrossGroupMetric;
  readonly ungrouped: {
    readonly files: number;
    readonly valueEdgesOut: number;
    readonly typeEdgesOut: number;
  };
}

/** The tree identity the scorecard records, without the policy body. */
export interface TreeScorecardInfo {
  readonly id: string;
  /** One of the registry's `treeLayers` ids; a separate scale from folder ranks. */
  readonly layer: string;
  readonly gate: "report" | "block";
  readonly root: string;
}

/** One tree's complete measurement; the aggregate is built from these. */
export interface TreeScorecard extends TreeScorecardInfo {
  /** The tree's declared dispatcher folders (repo-relative); empty when none. */
  readonly dispatchers: readonly string[];
  readonly files: {
    readonly total: number;
    readonly production: number;
    readonly tests: number;
    readonly components: number;
  };
  readonly edges: {
    readonly total: number;
    readonly production: { readonly total: number; readonly value: number; readonly type: number };
    readonly test: number;
    readonly component: { readonly total: number; readonly value: number; readonly type: number };
  };
  readonly recordedImports: {
    readonly total: number;
    readonly asset: number;
    readonly component: number;
  };
  readonly parseErrors: number;
  readonly resolutionErrors: number;
  readonly rules: TreeRuleCounts;
  readonly metrics: ScorecardMetrics;
  /** The strict findings this tree contributes to the verdict. */
  readonly strictViolations: number;
  /** The machine diagnostic list, in stable rule/file order. */
  readonly diagnostics: readonly ReturnType<typeof diagnosticJson>[];
}

/**
 * The serialization-safe report (schema v3, PF9): the top level is the
 * aggregate over every analyzed tree and `trees[]` carries each tree's own
 * counts and diagnostics. The v3 bump makes the widened totals explicit:
 * `files.total = production + tests + components` and the edge equivalent. The
 * arrays and rule keys are sorted, so the JSON is byte-stable across runs and
 * machines.
 */
export interface Scorecard {
  readonly schemaVersion: 3;
  readonly trees: readonly TreeScorecard[];
  readonly files: {
    readonly total: number;
    readonly production: number;
    readonly tests: number;
    readonly components: number;
  };
  readonly edges: {
    readonly total: number;
    readonly production: { readonly total: number; readonly value: number; readonly type: number };
    readonly test: number;
    readonly component: { readonly total: number; readonly value: number; readonly type: number };
  };
  readonly recordedImports: {
    readonly total: number;
    readonly asset: number;
    readonly component: number;
  };
  readonly parseErrors: number;
  readonly resolutionErrors: number;
  readonly rules: Readonly<Record<RuleId, RuleCount>>;
  readonly strictViolations: number;
  readonly metrics: ScorecardMetrics;
}

function ruleCounts(
  manifest: ArchManifest,
  diagnostics: readonly Diagnostic[],
  options: { readonly includeRepoLevel: boolean; readonly repoLevelIds: readonly RuleId[] } = {
    includeRepoLevel: true,
    repoLevelIds: repoLevelRuleIds(DEFAULT_RULE_REGISTRY),
  },
): Record<RuleId, RuleCount> {
  const counts = {} as Record<RuleId, RuleCount>;
  for (const ruleId of manifest.ruleOrder) {
    if (!options.includeRepoLevel && options.repoLevelIds.includes(ruleId)) {
      continue;
    }
    const matching = diagnostics.filter((diagnostic) => diagnostic.rule === ruleId);
    counts[ruleId] = {
      severity: manifest.rules[ruleId]?.severity ?? "review",
      violations: matching.length,
      files: new Set(matching.map((diagnostic) => diagnostic.file)).size,
    };
  }
  return counts;
}

function widthClassMetric(
  widths: readonly FolderWidth[],
  folder: FolderClass,
  gate: number,
): WidthClassMetric {
  const entries = widths
    .filter((entry) => entry.class === folder)
    .sort(
      (left, right) =>
        right.width - left.width ||
        (left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0),
    );
  const widest = entries[0] ?? { folder: "", width: 0, tests: 0 };
  return {
    gate,
    folders: entries.length,
    testChildren: entries.reduce((total, entry) => total + entry.tests, 0),
    max: widest.width,
    maxFolder: widest.folder,
    overGate: entries
      .filter((entry) => entry.width > gate)
      .map((entry) => ({ folder: entry.folder, width: entry.width })),
  };
}

function widthMetric(
  index: ReturnType<typeof buildRuleIndex>,
  manifest: ArchManifest,
): FolderWidthMetric {
  const widths = measureFolderWidths(index);
  return {
    owner: widthClassMetric(widths, "owner", manifest.budgets.folderWidth.owner.gate),
    bandRoot: widthClassMetric(widths, "bandRoot", manifest.budgets.folderWidth.bandRoot.gate),
  };
}

function ungroupedMetric(graph: ArchGraph): ScorecardMetrics["ungrouped"] {
  let valueEdgesOut = 0;
  let typeEdgesOut = 0;
  for (const edge of graph.edges) {
    if (edge.fromGroup !== null) {
      continue;
    }
    if (edge.kind === "value") {
      valueEdgesOut += 1;
    } else {
      typeEdgesOut += 1;
    }
  }
  return {
    files: graph.files.filter((file) => file.group === null).length,
    valueEdgesOut,
    typeEdgesOut,
  };
}

/**
 * Builds one tree's deterministic measurement from its graph, its merged
 * manifest, and its violations. `tree` is identity only (id, gate, root); the
 * rules never see this object.
 */
export function buildTreeScorecard(
  graph: ArchGraph,
  manifest: ArchManifest,
  diagnostics: readonly Diagnostic[],
  tree: TreeScorecardInfo,
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): TreeScorecard {
  const index = buildRuleIndex(graph, manifest);
  const production = index.productionFiles.length;
  const tests = index.testFiles.length;
  const components = graph.components.length;
  const scc = groupSccMetric(computeGroupSccs(graph, manifest));
  const owners = ownerSccMetric(computeOwnerSccs(graph, manifest));
  const g4Violations = diagnostics.filter((diagnostic) => diagnostic.rule === "G4").length;
  const productionEdges = index.productionEdges;
  const testEdges = graph.stats.edges - productionEdges.length;
  const componentEdges = graph.componentEdges;
  const recorded = graph.recordedImports;

  return {
    id: tree.id,
    layer: tree.layer,
    gate: tree.gate,
    root: tree.root,
    dispatchers: manifest.dispatchers,
    files: {
      total: production + tests + components,
      production,
      tests,
      components,
    },
    edges: {
      total: productionEdges.length + testEdges + componentEdges.length,
      production: {
        total: productionEdges.length,
        value: productionEdges.filter((edge) => edge.kind === "value").length,
        type: productionEdges.filter((edge) => edge.kind === "type").length,
      },
      test: testEdges,
      component: {
        total: componentEdges.length,
        value: componentEdges.filter((edge) => edge.kind === "value").length,
        type: componentEdges.filter((edge) => edge.kind === "type").length,
      },
    },
    recordedImports: {
      total: recorded.length,
      asset: recorded.filter((entry) => entry.role === "asset").length,
      component: recorded.filter((entry) => entry.role === "component").length,
    },
    parseErrors: graph.parseErrors.length,
    resolutionErrors: graph.stats.resolutionErrors,
    rules: ruleCounts(manifest, diagnostics, {
      includeRepoLevel: false,
      repoLevelIds: repoLevelRuleIds(registry),
    }),
    metrics: {
      dispatcherCycles: computeDispatcherCycles(graph, manifest),
      scc: { ...scc, owners },
      nca: { candidates: ncaCandidateCount(graph, manifest), violations: g4Violations },
      folderWidth: widthMetric(index, manifest),
      crossGroup: g3CrossGroupMetric(graph, manifest),
      ungrouped: ungroupedMetric(graph),
    },
    strictViolations: diagnostics.filter((diagnostic) => diagnostic.set === "hard").length,
    diagnostics: diagnostics.map(diagnosticJson),
  };
}

function sumWidthClass(entries: readonly WidthClassMetric[]): WidthClassMetric {
  const withMax = entries.filter((entry) => entry.folders > 0);
  const widest = withMax.reduce<WidthClassMetric | undefined>(
    (current, entry) => (current === undefined || entry.max > current.max ? entry : current),
    undefined,
  );
  return {
    gate: entries.reduce((gate, entry) => Math.max(gate, entry.gate), entries[0]?.gate ?? 0),
    folders: entries.reduce((total, entry) => total + entry.folders, 0),
    testChildren: entries.reduce((total, entry) => total + entry.testChildren, 0),
    max: widest?.max ?? 0,
    maxFolder: widest?.maxFolder ?? "",
    overGate: entries
      .flatMap((entry) => entry.overGate)
      .sort(
        (left, right) =>
          right.width - left.width ||
          (left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0),
      ),
  };
}

/** The aggregate of independent per-tree metrics: counts add, widths merge. */
function aggregateMetrics(trees: readonly TreeScorecard[]): ScorecardMetrics {
  const width = (key: "owner" | "bandRoot"): WidthClassMetric =>
    sumWidthClass(trees.map((tree) => tree.metrics.folderWidth[key]));
  return {
    dispatcherCycles: trees.flatMap((tree) => tree.metrics.dispatcherCycles),
    scc: {
      value: {
        count: trees.reduce((total, tree) => total + tree.metrics.scc.value.count, 0),
        groups: trees.reduce((total, tree) => total + tree.metrics.scc.value.groups, 0),
      },
      all: {
        count: trees.reduce((total, tree) => total + tree.metrics.scc.all.count, 0),
        groups: trees.reduce((total, tree) => total + tree.metrics.scc.all.groups, 0),
      },
      owners: {
        value: {
          count: trees.reduce((total, tree) => total + tree.metrics.scc.owners.value.count, 0),
          folders: trees.reduce((total, tree) => total + tree.metrics.scc.owners.value.folders, 0),
        },
        all: {
          count: trees.reduce((total, tree) => total + tree.metrics.scc.owners.all.count, 0),
          folders: trees.reduce((total, tree) => total + tree.metrics.scc.owners.all.folders, 0),
        },
      },
    },
    nca: {
      candidates: trees.reduce((total, tree) => total + tree.metrics.nca.candidates, 0),
      violations: trees.reduce((total, tree) => total + tree.metrics.nca.violations, 0),
    },
    folderWidth: { owner: width("owner"), bandRoot: width("bandRoot") },
    crossGroup: {
      edges: trees.reduce((total, tree) => total + tree.metrics.crossGroup.edges, 0),
      pairs: trees.reduce((total, tree) => total + tree.metrics.crossGroup.pairs, 0),
      downwardPairs: trees.reduce(
        (total, tree) => total + tree.metrics.crossGroup.downwardPairs,
        0,
      ),
      upwardPairs: trees.reduce((total, tree) => total + tree.metrics.crossGroup.upwardPairs, 0),
      sidewaysPairs: trees.reduce(
        (total, tree) => total + tree.metrics.crossGroup.sidewaysPairs,
        0,
      ),
    },
    ungrouped: {
      files: trees.reduce((total, tree) => total + tree.metrics.ungrouped.files, 0),
      valueEdgesOut: trees.reduce((total, tree) => total + tree.metrics.ungrouped.valueEdgesOut, 0),
      typeEdgesOut: trees.reduce((total, tree) => total + tree.metrics.ungrouped.typeEdgesOut, 0),
    },
  };
}

/**
 * Aggregates independent tree measurements (schema v3). Each tree has its own
 * graph, so SCC counts, edge counts and violation counts simply add; widths
 * merge by taking the widest folder and the union of over-gate folders.
 * `trees` keeps registry order, so the JSON is byte-stable.
 *
 * `repoLevelDiagnostics` are the strict findings of rules that run once over
 * the whole package graph (G9). They are added to the aggregate rule counts and
 * verdict total, never to a tree: a per-tree entry for a repo-level rule would
 * pretend the rule ran there.
 */
export function buildScorecard(
  manifest: ArchManifest,
  trees: readonly TreeScorecard[],
  repoLevelDiagnostics: readonly Diagnostic[] = [],
): Scorecard {
  const repoRules = ruleCounts(manifest, repoLevelDiagnostics);
  const rules = {} as Record<RuleId, RuleCount>;
  for (const ruleId of manifest.ruleOrder) {
    rules[ruleId] = {
      severity: manifest.rules[ruleId]?.severity ?? "review",
      violations:
        trees.reduce((total, tree) => total + (tree.rules[ruleId]?.violations ?? 0), 0) +
        (repoRules[ruleId]?.violations ?? 0),
      files:
        trees.reduce((total, tree) => total + (tree.rules[ruleId]?.files ?? 0), 0) +
        (repoRules[ruleId]?.files ?? 0),
    };
  }

  return {
    schemaVersion: 3,
    trees,
    files: {
      total: trees.reduce((total, tree) => total + tree.files.total, 0),
      production: trees.reduce((total, tree) => total + tree.files.production, 0),
      tests: trees.reduce((total, tree) => total + tree.files.tests, 0),
      components: trees.reduce((total, tree) => total + tree.files.components, 0),
    },
    edges: {
      total: trees.reduce((total, tree) => total + tree.edges.total, 0),
      production: {
        total: trees.reduce((total, tree) => total + tree.edges.production.total, 0),
        value: trees.reduce((total, tree) => total + tree.edges.production.value, 0),
        type: trees.reduce((total, tree) => total + tree.edges.production.type, 0),
      },
      test: trees.reduce((total, tree) => total + tree.edges.test, 0),
      component: {
        total: trees.reduce((total, tree) => total + tree.edges.component.total, 0),
        value: trees.reduce((total, tree) => total + tree.edges.component.value, 0),
        type: trees.reduce((total, tree) => total + tree.edges.component.type, 0),
      },
    },
    recordedImports: {
      total: trees.reduce((total, tree) => total + tree.recordedImports.total, 0),
      asset: trees.reduce((total, tree) => total + tree.recordedImports.asset, 0),
      component: trees.reduce((total, tree) => total + tree.recordedImports.component, 0),
    },
    parseErrors: trees.reduce((total, tree) => total + tree.parseErrors, 0),
    resolutionErrors: trees.reduce((total, tree) => total + tree.resolutionErrors, 0),
    rules,
    strictViolations:
      trees.reduce((total, tree) => total + tree.strictViolations, 0) +
      repoLevelDiagnostics.filter((diagnostic) => diagnostic.set === "hard").length,
    metrics: aggregateMetrics(trees),
  };
}

/** The byte-stable JSON form (pretty-printed for diffable artifacts). */
export function scorecardJson(scorecard: Scorecard): string {
  return JSON.stringify(scorecard, null, 2);
}
