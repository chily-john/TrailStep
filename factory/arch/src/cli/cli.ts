/**
 * The architecture CLI entrypoint (Story 106).
 *
 * Thin by design: this file parses arguments, wires the real repository seams
 * (git, the core tsconfig, the scorecard artifact), and chooses an exit code.
 * The graph, rules, scorecard, SARIF renderer, changed-file scoping, and
 * explainer stay in sibling modules so they remain unit-testable without this
 * process contract.
 */

import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ArchRegistry, manifest, matchesAnyGlob, type RuleId } from "../arch/arch.js";
import {
  PROMPT_ARTIFACT_PATH,
  SKILL_ARTIFACT_PATH,
  writePrompt,
  writeSkill,
} from "../arch/artifacts/artifacts.js";
import { type CoverageProblem, coverageProblems } from "../arch/coverage/coverage.js";
import {
  type CheckFinding,
  diagnosticJson,
  evaluatePackageRule,
  findingJson,
  isRepoLevelRuleId,
  isStrictRuleId,
  PACKAGE_RULE_FIXTURES,
  packageFixtureFiles,
  RULE_FIXTURES,
  renderDiagnostic,
  renderFinding,
  resolutionErrorDiagnostics,
  runRuleOnFixture,
  scopeOperationalDiagnostics,
  scopePackageDiagnostics,
  scorecardJson,
} from "../arch/rules/rules.js";
import { findRepoRoot } from "../repo/repo.js";
import { type CliOptions, CliUsageError, helpText, parseCliArgs } from "./args.js";
import {
  type ChangedFiles,
  type ChangedTreeMapping,
  type GitRunner,
  hasStrictViolations,
  listChangedFiles,
  mapTouchedToTrees,
  scopeDiagnosticsToTouched,
  sourceOutOfScopeGlobs,
} from "./changed.js";
import { type ExplainExample, isKnownRule, knownRuleIds, renderExplain } from "./explain.js";
import {
  type ArchReport,
  type ArchReportPaths,
  DEFAULT_SCORECARD_PATH,
  renderReport,
  runArchReport,
  type TreeReport,
  writeScorecard,
} from "./report.js";
import { renderSarifGroups } from "./sarif.js";
import { type CheckVerdict, changedVerdict, checkVerdict } from "./verdicts.js";

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly cwd: string;
}

export interface CliDeps {
  readonly io: CliIo;
  readonly repoRoot: string;
  /** Injectable only for tests; production uses the real git subprocess. */
  readonly git?: GitRunner;
  /** Injectable only for tests; production builds the real tree graphs. */
  readonly report?: (paths: ArchReportPaths) => ArchReport;
  /** Injectable only for tests; production runs the fail-closed coverage guard. */
  readonly coverage?: (registry: ArchRegistry, root: string) => readonly CoverageProblem[];
  /** Injectable only for tests; production uses the committed registry. */
  readonly registry?: ArchRegistry;
}

function explainExample(rule: RuleId): ExplainExample | null {
  if (isRepoLevelRuleId(rule)) {
    const fixture = PACKAGE_RULE_FIXTURES[rule];
    return {
      passFiles: packageFixtureFiles(fixture.pass),
      failFiles: packageFixtureFiles(fixture.fail),
      diagnostics: evaluatePackageRule(manifest, fixture.fail),
    };
  }
  if (!isStrictRuleId(rule)) {
    return null;
  }
  const fixture = RULE_FIXTURES[rule];
  const diagnostics = runRuleOnFixture(rule, fixture.fail);
  return {
    passFiles: Object.keys(fixture.pass.files).sort(),
    failFiles: Object.keys(fixture.fail.files).sort(),
    diagnostics,
  };
}

function explainRule(rule: string, deps: CliDeps): number {
  if (!isKnownRule(manifest, rule)) {
    deps.io.stderr(
      `arch:explain: unknown rule "${rule}". Known rules: ${knownRuleIds(manifest).join(", ")}\n`,
    );
    return 1;
  }
  deps.io.stdout(renderExplain(manifest, rule, explainExample(rule)));
  return 0;
}

function createReport(deps: CliDeps, paths: ArchReportPaths): ArchReport {
  return (deps.report ?? runArchReport)(paths);
}

function displayPath(repoRoot: string, filePath: string): string {
  const relative = path.relative(repoRoot, filePath);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    return filePath;
  }
  return relative.split(path.sep).join("/");
}

function scorecardPathFor(options: CliOptions, deps: CliDeps): string {
  return options.out !== null
    ? path.resolve(deps.io.cwd, options.out)
    : path.join(deps.repoRoot, DEFAULT_SCORECARD_PATH);
}

function runReportMode(options: CliOptions, deps: CliDeps, paths: ArchReportPaths): number {
  const report = createReport(deps, paths);
  const scorecardPath = scorecardPathFor(options, deps);
  writeScorecard(report.scorecard, scorecardPath);

  if (options.format === "json") {
    deps.io.stdout(`${scorecardJson(report.scorecard)}\n`);
  } else if (options.format === "sarif") {
    deps.io.stdout(
      `${renderSarifGroups(manifest, [
        ...report.trees.map((tree) => ({
          treeId: tree.tree.id,
          findings: [
            ...tree.diagnostics,
            ...resolutionErrorDiagnostics(tree.graph.resolutionErrors),
          ],
        })),
        // Repo-level findings are their own SARIF group: `packages` is a
        // namespace, never a fourteenth tree.
        { treeId: "packages", findings: report.packages.diagnostics },
      ])}\n`,
    );
  } else {
    deps.io.stdout(renderReport(report, displayPath(deps.repoRoot, scorecardPath)));
  }
  return 0;
}

/** One tree's findings in a changed-mode run. */
interface ChangedGroup {
  readonly tree: TreeReport["tree"];
  readonly findings: readonly CheckFinding[];
}

/** The blocking full-tree mode: every tree, one verdict from the gate data. */
function runCheckMode(options: CliOptions, deps: CliDeps, paths: ArchReportPaths): number {
  const report = createReport(deps, paths);
  const scorecardPath = scorecardPathFor(options, deps);
  writeScorecard(report.scorecard, scorecardPath);

  const blockingTrees = report.trees.filter((tree) => tree.tree.gate === "block");
  // G9 is repo-level and strict: it blocks regardless of a tree's rollout gate.
  const packageDiagnostics = report.packages.diagnostics;
  const packageBlocking = packageDiagnostics.filter(
    (diagnostic) => diagnostic.set === "hard",
  ).length;
  const blocking =
    blockingTrees.some((tree) => hasStrictViolations(tree.diagnostics)) || packageBlocking > 0;
  const strictCount = (trees: readonly TreeReport[]): number =>
    trees.reduce(
      (total, tree) =>
        total + tree.diagnostics.filter((diagnostic) => diagnostic.set === "hard").length,
      0,
    );
  const blockingViolations = strictCount(blockingTrees);
  const reportViolations = strictCount(report.trees.filter((tree) => tree.tree.gate !== "block"));

  if (options.format === "json") {
    deps.io.stdout(
      `${JSON.stringify(
        {
          scorecard: report.scorecard,
          diagnostics: [
            ...report.trees.flatMap((tree) =>
              tree.diagnostics.map((diagnostic) => ({
                ...diagnosticJson(diagnostic),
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
      `${renderSarifGroups(manifest, [
        ...report.trees.map((tree) => ({ treeId: tree.tree.id, findings: tree.diagnostics })),
        { treeId: "packages", findings: packageDiagnostics },
      ])}\n`,
    );
  } else {
    deps.io.stdout(
      renderReport(report, displayPath(deps.repoRoot, scorecardPath), { blocking: true }),
    );
    deps.io.stdout(
      renderCheckDiagnostics(report, {
        blocking,
        blockingViolations,
        reportViolations,
        packageViolations: packageBlocking,
      }),
    );
  }

  return blocking ? 1 : 0;
}

/**
 * The full diagnostic list after the scorecard, grouped per tree so a
 * report-gate finding is visibly not part of the verdict.
 */
interface CheckDiagnosticsVerdict extends CheckVerdict {
  readonly blocking: boolean;
  readonly reportViolations: number;
}

function renderCheckDiagnostics(report: ArchReport, verdict: CheckDiagnosticsVerdict): string {
  const lines = ["", "Full diagnostics — all trees:"];
  for (const tree of report.trees) {
    lines.push(
      "",
      `Tree ${tree.tree.id} (layer: ${tree.tree.layer}, gate: ${tree.tree.gate}) — ${tree.tree.root}`,
    );
    if (tree.diagnostics.length === 0) {
      lines.push("  No strict violations.");
    } else {
      lines.push(tree.diagnostics.map(renderDiagnostic).join("\n\n"));
    }
  }
  lines.push("", "Packages (repo-level, not tree-scoped)");
  if (report.packages.diagnostics.length === 0) {
    lines.push("  No strict violations.");
  } else {
    lines.push(report.packages.diagnostics.map(renderDiagnostic).join("\n\n"));
  }
  const blockingNames = report.trees
    .filter((tree) => tree.tree.gate === "block")
    .map((tree) => tree.tree.id)
    .join(", ");
  const verdictLine = verdict.blocking
    ? checkVerdict(verdict, blockingNames)
    : blockingNames === ""
      ? "Verdict: no blocking tree is declared — clean."
      : `Verdict: no strict violations in blocking tree(s) (${blockingNames}) — clean.`;
  lines.push("", verdictLine);
  if (verdict.reportViolations > 0) {
    lines.push(
      `Report trees: ${verdict.reportViolations} strict finding(s), visible but not blocking.`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderChangedHeader(
  changed: ChangedFiles,
  mapping: ChangedTreeMapping,
  clearedUnderTree: number,
): string {
  const analyzed =
    mapping.trees.reduce((total, entry) => total + entry.files.length, 0) - clearedUnderTree;
  const names = mapping.trees.map((entry) => entry.tree.id).join(", ") || "none";
  const lines = [
    `arch:check --changed  base: ${changed.base}`,
    `  touched source files: ${changed.touched.length} (deleted excluded: ${changed.deleted.length}; non-source excluded: ${changed.nonSource.length})`,
    `  analyzed by tree: ${analyzed} in ${names}`,
  ];
  const outOfScope = mapping.outOfScope.length + clearedUnderTree;
  if (outOfScope > 0) {
    lines.push(`  recorded out of scope: ${outOfScope}`);
  }
  lines.push(...exemptSummaryLines(mapping).map((line) => `  ${line}`), "");
  return `${lines.join("\n")}\n`;
}

/**
 * One deterministic line per deferral slice. Recorded deferrals are a known
 * state, not a silent skip: a touched deferred package is always named with
 * its slice, packages alphabetically.
 */
function exemptSummaryLines(mapping: ChangedTreeMapping): string[] {
  const bySlice = new Map<string, string[]>();
  for (const entry of mapping.exempt) {
    const names = bySlice.get(entry.deferredTo) ?? [];
    names.push(path.posix.basename(entry.root));
    bySlice.set(entry.deferredTo, names);
  }
  return [...bySlice.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([slice, names]) => {
      const packages = [...new Set(names)].sort();
      return `exempt: ${packages.length} package${packages.length === 1 ? "" : "s"} deferred to ${slice} (${packages.join(", ")})`;
    });
}

function treeReportFor(report: ArchReport, treeId: string): TreeReport {
  const tree = report.trees.find((candidate) => candidate.tree.id === treeId);
  if (tree === undefined) {
    throw new Error(`the report omitted touched tree "${treeId}"`);
  }
  return tree;
}

function runChangedMode(options: CliOptions, deps: CliDeps): number {
  const changed = listChangedFiles(deps.repoRoot, deps.git, { base: options.base });

  // Zero touched source files is a clean answer, not a check to narrate.
  if (changed.touched.length === 0) {
    if (options.format === "json") {
      deps.io.stdout("[]\n");
    } else if (options.format === "sarif") {
      deps.io.stdout(`${renderSarifGroups(manifest, [])}\n`);
    }
    return 0;
  }

  const registry = deps.registry ?? manifest;
  const mapping = mapTouchedToTrees(registry, changed.touched);
  if (mapping.problems.length > 0) {
    deps.io.stderr(
      `arch:check: changed-file coverage is incomplete (${mapping.problems.length} problem${
        mapping.problems.length === 1 ? "" : "s"
      }):\n${mapping.problems.map((problem) => `  - [${problem.code}] ${problem.message}`).join("\n")}\n`,
    );
    return 2;
  }
  const exemptLines = exemptSummaryLines(mapping);
  if (options.format !== "human") {
    // Machine-readable output is a findings document; the recorded deferral is
    // still announced on the diagnostic channel so it is never silent.
    for (const line of exemptLines) {
      deps.io.stderr(`arch:check: ${line}\n`);
    }
  }

  let groups: ChangedGroup[] = [];
  let clearedUnderTree = 0;
  const uncovered: { readonly code: string; readonly message: string }[] = [];
  // G9 is evaluated once over the whole workspace, even when only a subset of
  // trees is analyzed for per-tree findings.
  const report = createReport(deps, {
    repoRoot: deps.repoRoot,
    trees: mapping.trees.map((entry) => entry.tree),
    registry,
  });
  if (mapping.trees.length > 0) {
    const cleared = sourceOutOfScopeGlobs(registry);
    groups = mapping.trees.map((entry) => {
      const tree = treeReportFor(report, entry.tree.id);
      // The graph's file set is the analyzed set: using the same object the
      // rules see is what makes the unanalyzed-file check trustworthy.
      const analyzed = new Set(tree.graph.files.map((file) => file.path));
      const scopedFiles: string[] = [];
      for (const file of entry.files) {
        if (analyzed.has(file)) {
          scopedFiles.push(file);
        } else if (matchesAnyGlob(cleared, file)) {
          clearedUnderTree += 1;
        } else {
          uncovered.push({
            code: "changed-file-uncovered",
            message: `tree "${entry.tree.id}": touched source file "${file}" is not in its analyzed set and is not recorded in sourceOutOfScope; no analyzer can see this change`,
          });
        }
      }
      return {
        tree: tree.tree,
        findings: [
          ...scopeDiagnosticsToTouched(tree.diagnostics, scopedFiles, {
            graph: tree.graph,
            policy: entry.policy,
          }),
          ...scopeOperationalDiagnostics(
            resolutionErrorDiagnostics(tree.graph.resolutionErrors),
            scopedFiles,
          ),
        ],
      };
    });
  }
  if (uncovered.length > 0) {
    deps.io.stderr(
      `arch:check: changed-file coverage is incomplete (${uncovered.length} problem${
        uncovered.length === 1 ? "" : "s"
      }):\n${uncovered.map((problem) => `  - [${problem.code}] ${problem.message}`).join("\n")}\n`,
    );
    return 2;
  }

  // A repo-level finding blocks only when it names a touched source file; a
  // declaration edge lives in package.json and is a report/check finding.
  const packageFindings = scopePackageDiagnostics(report.packages.diagnostics, changed.touched);
  const packageCount = packageFindings.length;
  const blocking =
    groups.some((group) => group.tree.gate === "block" && group.findings.length > 0) ||
    packageCount > 0;
  const blockedCount = groups
    .filter((group) => group.tree.gate === "block")
    .reduce((total, group) => total + group.findings.length, 0);
  const reportCount = groups
    .filter((group) => group.tree.gate !== "block")
    .reduce((total, group) => total + group.findings.length, 0);

  if (options.format === "json") {
    deps.io.stdout(
      `${JSON.stringify(
        [
          ...groups.flatMap((group) =>
            group.findings.map((finding) => ({ ...findingJson(finding), treeId: group.tree.id })),
          ),
          ...packageFindings.map((finding) => ({
            ...findingJson(finding),
            treeId: "packages",
          })),
        ],
        null,
        2,
      )}\n`,
    );
  } else if (options.format === "sarif") {
    deps.io.stdout(
      `${renderSarifGroups(manifest, [
        ...groups.map((group) => ({ treeId: group.tree.id, findings: group.findings })),
        { treeId: "packages", findings: packageFindings },
      ])}\n`,
    );
  } else {
    deps.io.stdout(renderChangedHeader(changed, mapping, clearedUnderTree));
    if (blockedCount + reportCount + packageCount === 0) {
      deps.io.stdout("No strict violations in touched files.\n");
    } else {
      for (const group of groups) {
        if (group.findings.length === 0) {
          continue;
        }
        deps.io.stdout(
          `Tree ${group.tree.id} (layer: ${group.tree.layer}, gate: ${group.tree.gate}) — ${group.tree.root}\n`,
        );
        if (group.tree.gate !== "block") {
          deps.io.stdout("Report gate: these findings are visible and do not fail the command.\n");
        }
        deps.io.stdout(`${group.findings.map(renderFinding).join("\n\n")}\n`);
      }
      if (packageCount > 0) {
        deps.io.stdout("Packages (repo-level, not tree-scoped) — G9\n");
        deps.io.stdout(`${packageFindings.map(renderFinding).join("\n\n")}\n`);
      }
      deps.io.stdout(
        blocking
          ? changedVerdict(blockedCount, packageCount)
          : `Verdict: no blocking findings${reportCount === 0 ? "." : ` (${reportCount} in report trees).`}\n`,
      );
    }
  }

  return blocking ? 1 : 0;
}

/** `--emit-skill <path>`: regenerate the artifact, never build the graph. */
function runEmitSkillMode(options: CliOptions, deps: CliDeps): number {
  if (options.emitSkill === undefined) {
    deps.io.stderr("arch:check: --emit-skill requires a path.\n");
    return 2;
  }
  const target = path.resolve(deps.io.cwd, options.emitSkill);
  const bytes = writeSkill(manifest, target);
  const relative = displayPath(deps.repoRoot, target);
  const sanctioned = relative === SKILL_ARTIFACT_PATH ? " (the sanctioned artifact)" : "";
  deps.io.stdout(`arch:skill: wrote ${relative}${sanctioned} — ${bytes} bytes from the manifest\n`);
  return 0;
}

/** `--emit-prompt <path>`: regenerate the prompt snippet, never build the graph. */
function runEmitPromptMode(options: CliOptions, deps: CliDeps): number {
  if (options.emitPrompt === undefined) {
    deps.io.stderr("arch:check: --emit-prompt requires a path.\n");
    return 2;
  }
  const target = path.resolve(deps.io.cwd, options.emitPrompt);
  const bytes = writePrompt(manifest, target);
  const relative = displayPath(deps.repoRoot, target);
  const sanctioned = relative === PROMPT_ARTIFACT_PATH ? " (the sanctioned artifact)" : "";
  deps.io.stdout(
    `arch:prompt: wrote ${relative}${sanctioned} — ${bytes} bytes from the manifest\n`,
  );
  return 0;
}

/** Runs one CLI invocation and returns its exit code (never throws for usage). */
export function runCli(argv: readonly string[], deps: CliDeps): number {
  let options: CliOptions;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof CliUsageError) {
      deps.io.stderr(`arch:check: ${error.message}\n\n${helpText()}\n`);
      return 2;
    }
    throw error;
  }

  if (options.help) {
    deps.io.stdout(`${helpText()}\n`);
    return 0;
  }

  try {
    const registry = deps.registry ?? manifest;
    // Fail-closed in every mode: an unlisted package or an uncovered source
    // file is an operational error (exit 2), never a smaller green scorecard.
    const coverage = (deps.coverage ?? coverageProblems)(registry, deps.repoRoot);
    if (coverage.length > 0) {
      deps.io.stderr(
        `arch:check: architecture coverage is incomplete (${coverage.length} problem${
          coverage.length === 1 ? "" : "s"
        }) against ${deps.repoRoot}:\n${coverage
          .map((problem) => `  - [${problem.code}] ${problem.message}`)
          .join("\n")}\n`,
      );
      return 2;
    }

    if (options.mode === "explain") {
      return explainRule(options.rule ?? "", deps);
    }
    if (options.mode === "emit-skill") {
      return runEmitSkillMode(options, deps);
    }
    if (options.mode === "emit-prompt") {
      return runEmitPromptMode(options, deps);
    }
    // All gating modes consume the registry: report/check analyze every tree,
    // and changed analyzes only the trees its touched files map to. G9 still
    // receives the whole registry so it can see every package boundary.
    const paths: ArchReportPaths = {
      repoRoot: deps.repoRoot,
      trees: registry.trees,
      registry,
    };
    return options.mode === "changed"
      ? runChangedMode(options, deps)
      : options.mode === "check"
        ? runCheckMode(options, deps, paths)
        : runReportMode(options, deps, paths);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.io.stderr(`arch:check: ${message}\n`);
    return 2;
  }
}

function defaultDeps(): CliDeps {
  return {
    repoRoot: findRepoRoot(),
    io: {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
      cwd: process.cwd(),
    },
    git: undefined,
    report: undefined,
    coverage: undefined,
    registry: undefined,
  };
}

export function isEntrypoint(moduleUrl: string, entry: string | undefined): boolean {
  if (entry === undefined) {
    return false;
  }
  try {
    const modulePath = realpathSync(fileURLToPath(moduleUrl));
    const entryPath = realpathSync(path.resolve(entry));
    return modulePath === entryPath;
  } catch {
    return false;
  }
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  process.exitCode = runCli(process.argv.slice(2), defaultDeps());
}
