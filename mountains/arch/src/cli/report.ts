/**
 * Full-tree orchestration for report and check modes: build one rule graph per
 * tree, run the strict set, build the schema-v3 scorecard, write the artifact,
 * and render the human summary. Check mode adds the verdict and full diagnostic
 * list in `cli.ts`; the measurements are shared.
 *
 * The CLI owns the artifact location and the tree list; the scorecard shape and
 * all measurements stay in `arch/rules/`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type ArchRegistry,
  type ArchTree,
  manifest,
  treeAdapters,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeManifest,
  treeSourceExtensions,
  treeTsconfigPath,
} from "../arch/arch.js";
import type { ArchGraph } from "../arch/engine/engine.js";
import {
  buildRuleGraph,
  buildScorecard,
  buildTreeScorecard,
  type CheckFinding,
  type Diagnostic,
  measurePlacement,
  type PackageRuleResult,
  type PlacementCounters,
  parseErrorDiagnostics,
  REPO_LEVEL_RULE_IDS,
  type RuleCount,
  resolutionErrorDiagnostics,
  runPackageRule,
  runRules,
  type Scorecard,
  scorecardJson,
  type TreeScorecard,
} from "../arch/rules/rules.js";

/** Default artifact lives under the gitignored `.trailstep/` run tree. */
export const DEFAULT_SCORECARD_PATH = ".trailstep/arch/architecture-scorecard.json";

export interface ArchReportPaths {
  readonly repoRoot: string;
  /** The trees to analyze. Report/check pass the registry; changed passes touched trees. */
  readonly trees: readonly ArchTree[];
  /**
   * The full registry for the repo-level package rule. Changed mode analyzes
   * only touched trees but still evaluates G9 once over the whole workspace.
   * Defaults to the committed registry.
   */
  readonly registry?: ArchRegistry;
}

/** One analyzed tree: its identity, graph, findings and measurement. */
export interface TreeReport {
  readonly tree: ArchTree;
  readonly graph: ArchGraph;
  readonly diagnostics: readonly Diagnostic[];
  readonly scorecard: TreeScorecard;
  /** Amendment §6's countable placement targets; a report block, never a rule. */
  readonly placement: PlacementCounters;
}

/**
 * One tree's check-mode findings: its manifest-rule diagnostics plus the
 * operational resolution and parse errors its graph recorded. Sharing this
 * list keeps report SARIF, check JSON/SARIF/verdict and the rendered list in
 * agreement about which findings exist.
 */
export function treeFindings(tree: TreeReport): readonly CheckFinding[] {
  return [
    ...tree.diagnostics,
    ...resolutionErrorDiagnostics(tree.graph.resolutionErrors),
    ...parseErrorDiagnostics(tree.graph.parseErrors),
  ];
}

export interface ArchReport {
  readonly trees: readonly TreeReport[];
  /** G9's repo-level findings; never attributed to one tree. */
  readonly packages: PackageRuleResult;
  readonly scorecard: Scorecard;
}

/**
 * Builds one graph per tree. Each tree gets only the merged `treeManifest()`
 * object, so the engine and the rules cannot observe the registry or another
 * tree's policy. The trees are independent, so no edge crosses them and the
 * aggregate is a pure sum of measurements.
 */
export function runArchReport(paths: ArchReportPaths): ArchReport {
  const registry = paths.registry ?? manifest;
  // G9 runs once per invocation over the whole workspace, not per tree: a
  // per-tree run would both duplicate findings and hide cross-tree edges.
  const packages: PackageRuleResult = {
    diagnostics: runPackageRule(registry, paths.repoRoot, registry),
  };
  const trees = paths.trees.map((tree): TreeReport => {
    const treePolicy = treeManifest(registry, tree);
    const graph = buildRuleGraph({
      projectRoot: paths.repoRoot,
      tsconfig: treeTsconfigPath(paths.repoRoot, tree),
      manifest: treePolicy,
      include: treeIncludeGlobs(tree),
      exclude: treeExcludeGlobs(tree),
      sourceExtensions: treeSourceExtensions(tree),
      adapters: treeAdapters(tree),
      treeRoot: tree.root,
    });
    const diagnostics = runRules(graph, treePolicy);
    return {
      tree,
      graph,
      diagnostics,
      scorecard: buildTreeScorecard(graph, treePolicy, diagnostics, tree),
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

function ruleLine(
  rules: Readonly<Partial<Record<(typeof manifest.ruleOrder)[number], RuleCount>>>,
  ruleId: (typeof manifest.ruleOrder)[number],
): string {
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

/**
 * Amendment §6's counters, printed beside the scores as countable targets. The
 * aggregate is the sum over the analyzed trees; `doors per 100 exports` is
 * printed only when there is a denominator, and every counter the manifest
 * records as omitted is printed with its reason instead of disappearing.
 */
function placementLines(report: ArchReport): string[] {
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
  // N-3's declared distinctions are policy, not findings: they are printed
  // with the roster so a silenced pair is always visible next to its reason.
  // `manifest.trees` is a union of literal tree bodies, so it is read through
  // `ArchTree` — the shape whose `concepts` field is declared.
  const trees: readonly ArchTree[] = manifest.trees;
  const distinctions = trees.flatMap((tree) =>
    (tree.concepts ?? []).flatMap((entry) =>
      (entry.distinctFrom ?? []).map(
        (pair) => `${tree.id}: ${pair.types.join(" / ")} — ${pair.reason}`,
      ),
    ),
  );
  return [
    `Doors: ${doors} analyzed by V-6b; ${exports} exports; ${ratio} doors per 100 exports`,
    `Exports counted as: ${manifest.placementCounters.exportsDenominator}`,
    `Single-file folders: ${sum((tree) => tree.placement.singleFileFolders)}`,
    `Concept roster: ${concepts.total} concept(s) — ${concepts.aligned} aligned, ${concepts.needsMove} needs-move, ${concepts.unowned} unowned`,
    `Declared distinct type pairs: ${distinctions.length}`,
    ...distinctions.map((line) => `  ${line}`),
    ...manifest.placementCounters.omitted.map(
      (omission) => `Not counted: ${omission.counter} — ${omission.reason}`,
    ),
  ];
}

/**
 * The human report. It prints every rule for the aggregate and for each tree
 * (including zeroes) so the completion record is the first telemetry snapshot
 * the demotion protocol can cite. `blocking` only changes the mode label:
 * report and check mode share the same scorecard and diagnostic set.
 */
export function renderReport(
  report: ArchReport,
  scorecardPath: string,
  options: { readonly blocking?: boolean } = {},
): string {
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
    "  Placement counters (amendment §6; report-only):",
    ...placementLines(report).map((line) => `  ${line}`),
    "  Rules:",
    ...manifest.ruleOrder.map((ruleId) => `  ${ruleLine(scorecard.rules, ruleId)}`),
    `  Total strict violations: ${scorecard.strictViolations}`,
    "",
    "Packages (repo-level, not tree-scoped)",
    ...manifest.ruleOrder
      .filter((ruleId) => (REPO_LEVEL_RULE_IDS as readonly string[]).includes(ruleId))
      .map((ruleId) => `  ${ruleLine(scorecard.rules, ruleId)}`),
    `  Total strict violations: ${report.packages.diagnostics.length}`,
  ];

  const perTreeRules = manifest.ruleOrder.filter(
    (ruleId) => !(REPO_LEVEL_RULE_IDS as readonly string[]).includes(ruleId),
  );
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
