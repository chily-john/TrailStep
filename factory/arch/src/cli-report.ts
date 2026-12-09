/**
 * Full-tree orchestration for report and check modes: build one rule graph per
 * tree, run the strict set, build the schema-v2 scorecard, write the artifact,
 * and render the human summary. Check mode adds the verdict and full diagnostic
 * list in `cli.ts`; the measurements are shared.
 *
 * The CLI owns the artifact location and the tree list; the scorecard shape and
 * all measurements stay in `arch/rules/`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ArchGraph } from "./arch/engine/index.js";
import { manifest } from "./arch/manifest.js";
import {
  buildRuleGraph,
  buildScorecard,
  buildTreeScorecard,
  type Diagnostic,
  runRules,
  type Scorecard,
  scorecardJson,
  type TreeScorecard,
} from "./arch/rules/index.js";
import {
  type ArchTree,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeManifest,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./arch/trees.js";

/** Default artifact lives under the gitignored `.trailstep/` run tree. */
export const DEFAULT_SCORECARD_PATH = ".trailstep/arch/architecture-scorecard.json";

export interface ArchReportPaths {
  readonly repoRoot: string;
  /** The trees to analyze. Report mode passes the registry; check/changed pass core. */
  readonly trees: readonly ArchTree[];
}

/** One analyzed tree: its identity, graph, findings and measurement. */
export interface TreeReport {
  readonly tree: ArchTree;
  readonly graph: ArchGraph;
  readonly diagnostics: readonly Diagnostic[];
  readonly scorecard: TreeScorecard;
}

export interface ArchReport {
  readonly trees: readonly TreeReport[];
  readonly scorecard: Scorecard;
}

/**
 * Builds one graph per tree. Each tree gets only the merged `treeManifest()`
 * object, so the engine and the rules cannot observe the registry or another
 * tree's policy. The trees are independent, so no edge crosses them and the
 * aggregate is a pure sum of measurements.
 */
export function runArchReport(paths: ArchReportPaths): ArchReport {
  const trees = paths.trees.map((tree): TreeReport => {
    const treePolicy = treeManifest(manifest, tree);
    const graph = buildRuleGraph({
      projectRoot: paths.repoRoot,
      tsconfig: treeTsconfigPath(paths.repoRoot, tree),
      manifest: treePolicy,
      include: treeIncludeGlobs(tree),
      exclude: treeExcludeGlobs(tree),
      sourceExtensions: treeSourceExtensions(tree),
    });
    const diagnostics = runRules(graph, treePolicy);
    return {
      tree,
      graph,
      diagnostics,
      scorecard: buildTreeScorecard(graph, treePolicy, diagnostics, tree),
    };
  });

  return {
    trees,
    scorecard: buildScorecard(
      manifest,
      trees.map((tree) => tree.scorecard),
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

function ruleLine(rules: Scorecard["rules"], ruleId: (typeof manifest.ruleOrder)[number]): string {
  const count = rules[ruleId];
  return `  ${ruleId.padEnd(4)} ${count.severity.padEnd(6)} ${countLabel(count.violations, 4, "violation", "violations")} / ${countLabel(count.files, 3, "file", "files")}`;
}

function metricsLines(scorecard: {
  readonly files: Scorecard["files"];
  readonly edges: Scorecard["edges"];
  readonly resolutionErrors: number;
  readonly metrics: Scorecard["metrics"];
}): string[] {
  return [
    `Files: ${scorecard.files.total} (${scorecard.files.production} production, ${scorecard.files.tests} test)`,
    `Edges: ${scorecard.edges.total} (${scorecard.edges.production.value} value / ${scorecard.edges.production.type} type; production ${scorecard.edges.production.total}, test ${scorecard.edges.test})`,
    `Resolution errors: ${scorecard.resolutionErrors}`,
    `SCC: groups value ${scorecard.metrics.scc.value.count} component(s) / ${scorecard.metrics.scc.value.groups} groups; all ${scorecard.metrics.scc.all.count} / ${scorecard.metrics.scc.all.groups}`,
    `SCC: owner folders value ${scorecard.metrics.scc.owners.value.count} component(s) / ${scorecard.metrics.scc.owners.value.folders} folders; all ${scorecard.metrics.scc.owners.all.count} / ${scorecard.metrics.scc.owners.all.folders}`,
    `NCA: ${scorecard.metrics.nca.candidates} candidates, ${scorecard.metrics.nca.violations} violations`,
    `Folder width: owner max ${scorecard.metrics.folderWidth.owner.max} at ${scorecard.metrics.folderWidth.owner.maxFolder} (gate ${scorecard.metrics.folderWidth.owner.gate} logical children; ${scorecard.metrics.folderWidth.owner.folders} folders, ${scorecard.metrics.folderWidth.owner.overGate.length} over gate; ${scorecard.metrics.folderWidth.owner.testChildren} test children excluded)`,
    `Folder width: band root max ${scorecard.metrics.folderWidth.bandRoot.max} at ${scorecard.metrics.folderWidth.bandRoot.maxFolder} (gate ${scorecard.metrics.folderWidth.bandRoot.gate} logical children; ${scorecard.metrics.folderWidth.bandRoot.folders} folders, ${scorecard.metrics.folderWidth.bandRoot.overGate.length} over gate; ${scorecard.metrics.folderWidth.bandRoot.testChildren} test children excluded)`,
    `Cross-group: ${scorecard.metrics.crossGroup.edges} edges, ${scorecard.metrics.crossGroup.pairs} pairs (${scorecard.metrics.crossGroup.downwardPairs} down / ${scorecard.metrics.crossGroup.upwardPairs} up / ${scorecard.metrics.crossGroup.sidewaysPairs} sideways)`,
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
    "  Rules:",
    ...manifest.ruleOrder.map((ruleId) => `  ${ruleLine(scorecard.rules, ruleId)}`),
    `  Total strict violations: ${scorecard.strictViolations}`,
  ];

  for (const tree of report.trees) {
    lines.push(
      "",
      `Tree ${tree.tree.id} (gate: ${tree.scorecard.gate}) — ${tree.tree.root}`,
      ...metricsLines(tree.scorecard).map((line) => `  ${line}`),
      "  Rules:",
      ...manifest.ruleOrder.map((ruleId) => `  ${ruleLine(tree.scorecard.rules, ruleId)}`),
      `  Total strict violations: ${tree.scorecard.strictViolations}`,
    );
  }

  lines.push("", `Scorecard: ${scorecardPath}`);
  return `${lines.join("\n")}\n`;
}
