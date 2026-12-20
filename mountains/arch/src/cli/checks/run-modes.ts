import path from "node:path";
import type { ArchRegistry } from "@mountains/policy";
import {
  activeDemotions,
  diagnosticJson,
  findingJson,
  type RuleRegistry,
} from "../../arch/arch.js";
import type { CliOptions } from "./contract.js";
import { type CliDeps, displayPath } from "./contract.js";
import {
  type ArchReport,
  type ArchReportPaths,
  DEFAULT_SCORECARD_PATH,
  renderReport,
  runArchReport,
  treeFindings,
  writeScorecard,
} from "./report.js";
import { renderSarifGroups } from "./sarif.js";
import { renderCheckDiagnostics } from "./verdicts.js";

function createReport(deps: CliDeps, paths: ArchReportPaths): ArchReport {
  return (deps.report ?? runArchReport)(paths);
}

function scorecardPathFor(options: CliOptions, deps: CliDeps, registry: ArchRegistry): string {
  return options.out !== null
    ? path.resolve(deps.io.cwd, options.out)
    : path.join(deps.repoRoot, registry.scorecardPath ?? DEFAULT_SCORECARD_PATH);
}

export function runReportMode(
  options: CliOptions,
  deps: CliDeps,
  paths: ArchReportPaths,
  ruleRegistry: RuleRegistry,
): number {
  const report = createReport(deps, paths);
  const scorecardPath = scorecardPathFor(options, deps, paths.registry);
  writeScorecard(report.scorecard, scorecardPath);

  if (options.format === "json") {
    deps.io.stdout(`${JSON.stringify(report.scorecard, null, 2)}\n`);
  } else if (options.format === "sarif") {
    deps.io.stdout(
      `${renderSarifGroups(paths.registry, [
        ...report.trees.map((tree) => ({ treeId: tree.tree.id, findings: treeFindings(tree) })),
        { treeId: "packages", findings: report.packages.diagnostics },
      ])}\n`,
    );
  } else {
    deps.io.stdout(
      renderReport(report, displayPath(deps.repoRoot, scorecardPath), {
        manifest: paths.registry,
        rules: ruleRegistry,
      }),
    );
  }
  return 0;
}

export function runCheckMode(
  options: CliOptions,
  deps: CliDeps,
  paths: ArchReportPaths,
  ruleRegistry: RuleRegistry,
): number {
  const report = createReport(deps, paths);
  const scorecardPath = scorecardPathFor(options, deps, paths.registry);
  writeScorecard(report.scorecard, scorecardPath);
  const registry = paths.registry;

  const blockingTrees = report.trees.filter((tree) => tree.tree.gate === "block");
  const reportTrees = report.trees.filter((tree) => tree.tree.gate !== "block");
  const packageDiagnostics = report.packages.diagnostics;
  const packageBlocking = packageDiagnostics.filter(
    (diagnostic) => diagnostic.set === "hard",
  ).length;
  const strictCount = (trees: readonly ArchReport["trees"][number][]): number =>
    trees.reduce(
      (total, tree) =>
        total + tree.diagnostics.filter((diagnostic) => diagnostic.set === "hard").length,
      0,
    );
  const operationalCount = (trees: readonly ArchReport["trees"][number][]): number =>
    trees.reduce(
      (total, tree) => total + tree.graph.resolutionErrors.length + tree.graph.parseErrors.length,
      0,
    );
  const blockingViolations = strictCount(blockingTrees);
  const operationalBlocking = operationalCount(blockingTrees);
  const blocking = blockingViolations > 0 || operationalBlocking > 0 || packageBlocking > 0;
  const reportViolations = strictCount(reportTrees);
  const reportOperational = operationalCount(reportTrees);

  if (options.format === "json") {
    deps.io.stdout(
      `${JSON.stringify(
        {
          scorecard: report.scorecard,
          diagnostics: [
            ...report.trees.flatMap((tree) =>
              treeFindings(tree).map((finding) => ({
                ...findingJson(finding),
                treeId: tree.tree.id,
              })),
            ),
            ...packageDiagnostics.map((diagnostic) => ({
              ...diagnosticJson(diagnostic),
              treeId: "packages",
            })),
          ],
        },
        null,
        2,
      )}\n`,
    );
  } else if (options.format === "sarif") {
    deps.io.stdout(
      `${renderSarifGroups(registry, [
        ...report.trees.map((tree) => ({ treeId: tree.tree.id, findings: treeFindings(tree) })),
        { treeId: "packages", findings: packageDiagnostics },
      ])}\n`,
    );
  } else {
    deps.io.stdout(
      renderReport(report, displayPath(deps.repoRoot, scorecardPath), {
        blocking: true,
        manifest: registry,
        rules: ruleRegistry,
      }),
    );
    deps.io.stdout(
      renderCheckDiagnostics(
        report,
        {
          blocking,
          blockingViolations,
          operationalViolations: operationalBlocking,
          reportViolations,
          reportOperationalViolations: reportOperational,
          packageViolations: packageBlocking,
        },
        activeDemotions(registry),
      ),
    );
  }

  return blocking ? 1 : 0;
}
