/**
 * Full-tree orchestration for report and check modes.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type ArchManifest,
  type ArchRegistry,
  type ArchTree,
  treeAdapters,
  treeAllowsMissingTsconfig,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeManifest,
  treeSourceExtensions,
  treeTsconfigPath,
} from "@mountain/policy";
import type { AdapterRegistry, ArchGraph } from "../../arch/arch.js";
import {
  buildRuleGraph,
  buildScorecard,
  buildTreeScorecard,
  type CheckFinding,
  createRepoRuleContext,
  DEFAULT_RULE_REGISTRY,
  type Diagnostic,
  measurePlacement,
  type PackageRuleResult,
  type PlacementCounters,
  parseErrorDiagnostics,
  type RuleCount,
  type RuleRegistry,
  repoLevelRuleIds,
  resolutionErrorDiagnostics,
  runRepoRules,
  runRules,
  type Scorecard,
  scorecardJson,
  type TreeScorecard,
} from "../../arch/arch.js";

/** Default artifact path in the consumer config home. */
export const DEFAULT_SCORECARD_PATH = ".mountain/arch/architecture-scorecard.json";

export interface ArchReportPaths {
  readonly repoRoot: string;
  readonly trees: readonly ArchTree[];
  readonly registry: ArchRegistry;
  readonly ruleRegistry?: RuleRegistry;
  readonly adapterRegistry?: AdapterRegistry;
}

/** One analyzed tree: its identity, graph, findings and measurement. */
export interface TreeReport {
  readonly tree: ArchTree;
  readonly graph: ArchGraph;
  readonly diagnostics: readonly Diagnostic[];
  readonly scorecard: TreeScorecard;
  readonly placement: PlacementCounters;
}

export function treeFindings(tree: TreeReport): readonly CheckFinding[] {
  return [
    ...tree.diagnostics,
    ...resolutionErrorDiagnostics(tree.graph.resolutionErrors),
    ...parseErrorDiagnostics(tree.graph.parseErrors),
  ];
}

export interface ArchReport {
  readonly trees: readonly TreeReport[];
  readonly packages: PackageRuleResult;
  readonly scorecard: Scorecard;
}

export function runArchReport(paths: ArchReportPaths): ArchReport {
  const registry = paths.registry;
  const ruleRegistry = paths.ruleRegistry ?? DEFAULT_RULE_REGISTRY;
  const packages: PackageRuleResult = {
    diagnostics: runRepoRules(
      registry,
      createRepoRuleContext(registry, paths.repoRoot),
      ruleRegistry,
    ),
  };
  const trees = paths.trees.map((tree): TreeReport => {
    const treePolicy = treeManifest(registry, tree);
    const tsconfig = treeTsconfigPath(paths.repoRoot, tree);
    const graph = buildRuleGraph({
      projectRoot: paths.repoRoot,
      tsconfig: existsSync(tsconfig) || !treeAllowsMissingTsconfig(tree) ? tsconfig : undefined,
      manifest: treePolicy,
      include: treeIncludeGlobs(tree),
      exclude: treeExcludeGlobs(tree),
      sourceExtensions: treeSourceExtensions(tree),
      adapters: treeAdapters(tree),
      adapterRegistry: paths.adapterRegistry,
      treeRoot: tree.root,
    });
    const diagnostics = runRules(graph, treePolicy, undefined, ruleRegistry);
    return {
      tree,
      graph,
      diagnostics,
      scorecard: buildTreeScorecard(graph, treePolicy, diagnostics, tree, ruleRegistry),
      placement: measurePlacement(graph, treePolicy),
    };
  });

  return {
    trees,
    packages,
    scorecard: buildScorecard(
      registry,
      trees.map((tree) => tree.scorecard),
      packages.diagnostics,
    ),
  };
}

export function writeScorecard(scorecard: Scorecard, filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${scorecardJson(scorecard)}\n`, "utf8");
}

function countLabel(count: number, width: number, singular: string, plural: string): string {
  return `${String(count).padStart(width)} ${count === 1 ? singular : plural}`;
}

function ruleLine(rules: Readonly<Partial<Record<string, RuleCount>>>, ruleId: string): string {
  const count = rules[ruleId];
  if (count === undefined) {
    return `  ${ruleId.padEnd(4)} (not evaluated per tree)`;
  }
  return `  ${ruleId.padEnd(4)} ${count.severity.padEnd(6)} ${countLabel(count.violations, 4, "violation", "violations")} / ${countLabel(count.files, 3, "file", "files")}`;
}

function metricsLines(scorecard: {
  readonly files: Scorecard["files"];
  readonly edges: Scorecard["edges"];
  readonly recordedImports: Scorecard["recordedImports"];
  readonly parseErrors: number;
  readonly resolutionErrors: number;
  readonly metrics: Scorecard["metrics"];
}): string[] {
  return [
    `Files: ${scorecard.files.total} (${scorecard.files.production} production, ${scorecard.files.tests} test, ${scorecard.files.components} component)`,
    `Edges: ${scorecard.edges.total} (${scorecard.edges.production.value} value / ${scorecard.edges.production.type} type; production ${scorecard.edges.production.total}, test ${scorecard.edges.test}, component ${scorecard.edges.component.total})`,
    `Recorded non-TS imports: ${scorecard.recordedImports.total} (${scorecard.recordedImports.asset} asset, ${scorecard.recordedImports.component} component)`,
    `Resolution errors: ${scorecard.resolutionErrors}`,
    `Parse errors: ${scorecard.parseErrors}`,
    `SCC: groups value ${scorecard.metrics.scc.value.count} component(s) / ${scorecard.metrics.scc.value.groups} groups; all ${scorecard.metrics.scc.all.count} / ${scorecard.metrics.scc.all.groups}`,
    `SCC: owner folders value ${scorecard.metrics.scc.owners.value.count} component(s) / ${scorecard.metrics.scc.owners.value.folders} folders; all ${scorecard.metrics.scc.owners.all.count} / ${scorecard.metrics.scc.owners.all.folders}`,
    `NCA: ${scorecard.metrics.nca.candidates} candidates, ${scorecard.metrics.nca.violations} violations`,
    `Folder width: owner max ${scorecard.metrics.folderWidth.owner.max} at ${scorecard.metrics.folderWidth.owner.maxFolder} (gate ${scorecard.metrics.folderWidth.owner.gate} logical children; ${scorecard.metrics.folderWidth.owner.folders} folders, ${scorecard.metrics.folderWidth.owner.overGate.length} over gate; ${scorecard.metrics.folderWidth.owner.testChildren} test children excluded)`,
    `Folder width: band root max ${scorecard.metrics.folderWidth.bandRoot.max} at ${scorecard.metrics.folderWidth.bandRoot.maxFolder} (gate ${scorecard.metrics.folderWidth.bandRoot.gate} logical children; ${scorecard.metrics.folderWidth.bandRoot.folders} folders, ${scorecard.metrics.folderWidth.bandRoot.overGate.length} over gate; ${scorecard.metrics.folderWidth.bandRoot.testChildren} test children excluded)`,
    `Cross-group: ${scorecard.metrics.crossGroup.edges} edges, ${scorecard.metrics.crossGroup.pairs} pairs (${scorecard.metrics.crossGroup.downwardPairs} down / ${scorecard.metrics.crossGroup.upwardPairs} up / ${scorecard.metrics.crossGroup.sidewaysPairs} sideways)`,
  ];
}

function placementLines(
  report: ArchReport,
  manifest: RenderReportManifest,
  _ruleRegistry: RuleRegistry,
): string[] {
  const sum = (pick: (tree: TreeReport) => number): number =>
    report.trees.reduce((total, tree) => total + pick(tree), 0);
  const doors = sum((tree) => tree.placement.doors);
  const exports = sum((tree) => tree.placement.exports);
  const ratio = exports === 0 ? "n/a" : ((doors / exports) * 100).toFixed(1);
  const concepts = {
    total: sum((tree) => tree.placement.concepts.total),
    aligned: sum((tree) => tree.placement.concepts.aligned),
    needsMove: sum((tree) => tree.placement.concepts.needsMove),
    unowned: sum((tree) => tree.placement.concepts.unowned),
  };
  const distinctions = report.trees.flatMap(({ tree }) =>
    (tree.concepts ?? []).flatMap((entry) =>
      (entry.distinctFrom ?? []).map(
        (pair) => `${tree.id}: ${pair.types.join(" / ")} — ${pair.reason}`,
      ),
    ),
  );
  const placementCounters = manifest.placementCounters ?? {
    exportsDenominator:
      "named exports each production file declares or lists in an export clause (`export *` not expanded)",
    omitted: [],
  };
  return [
    `Doors: ${doors} analyzed by V-6b; ${exports} exports; ${ratio} doors per 100 exports`,
    `Exports counted as: ${placementCounters.exportsDenominator}`,
    `Single-file folders: ${sum((tree) => tree.placement.singleFileFolders)}`,
    `Concept roster: ${concepts.total} concept(s) — ${concepts.aligned} aligned, ${concepts.needsMove} needs-move, ${concepts.unowned} unowned`,
    `Declared distinct type pairs: ${distinctions.length}`,
    ...distinctions.map((line) => `  ${line}`),
    ...placementCounters.omitted.map(
      (omission) => `Not counted: ${omission.counter} — ${omission.reason}`,
    ),
  ];
}

export type RenderReportManifest = ArchManifest & {
  readonly placementCounters?: ArchRegistry["placementCounters"];
};

export interface RenderReportOptions {
  readonly blocking?: boolean;
  readonly manifest: RenderReportManifest;
  readonly rules?: RuleRegistry;
}

export function renderReport(
  report: ArchReport,
  scorecardPath: string,
  options: RenderReportOptions,
): string {
  const manifest = options.manifest;
  const ruleRegistry = options.rules ?? DEFAULT_RULE_REGISTRY;
  const repoLevelIds = repoLevelRuleIds(ruleRegistry);
  const { scorecard } = report;
  const modeLabel =
    options.blocking === true
      ? "check (blocking; exit 1 on a strict violation)"
      : "report (never blocks; exit 0)";
  const treeCount = report.trees.length;
  const lines = [
    `Architecture scorecard — ${treeCount} tree${treeCount === 1 ? "" : "s"}`,
    `Mode: ${modeLabel}`,
    "",
    "Aggregate",
    ...metricsLines(scorecard).map((line) => `  ${line}`),
    "  Placement counters (report-only):",
    ...placementLines(report, manifest, ruleRegistry).map((line) => `  ${line}`),
    "  Rules:",
    ...manifest.ruleOrder.map((ruleId) => `  ${ruleLine(scorecard.rules, ruleId)}`),
    `  Total strict violations: ${scorecard.strictViolations}`,
    "",
    "Packages (repo-level, not tree-scoped)",
    ...manifest.ruleOrder
      .filter((ruleId) => repoLevelIds.includes(ruleId))
      .map((ruleId) => `  ${ruleLine(scorecard.rules, ruleId)}`),
    `  Total strict violations: ${report.packages.diagnostics.length}`,
  ];

  const perTreeRules = manifest.ruleOrder.filter((ruleId) => !repoLevelIds.includes(ruleId));
  for (const tree of report.trees) {
    lines.push(
      "",
      `Tree ${tree.tree.id} (layer: ${tree.scorecard.layer}, gate: ${tree.scorecard.gate}) — ${tree.tree.root}`,
      ...metricsLines(tree.scorecard).map((line) => `  ${line}`),
      "  Rules:",
      ...perTreeRules.map((ruleId) => `  ${ruleLine(tree.scorecard.rules, ruleId)}`),
      `  Total strict violations: ${tree.scorecard.strictViolations}`,
    );
  }

  lines.push("", `Scorecard: ${scorecardPath}`);
  return `${lines.join("\n")}\n`;
}
