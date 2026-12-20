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
import {
  type ArchRegistry,
  manifest,
  matchesAnyGlob,
  type RuleId,
  treeComponentExtensions,
} from "../arch/arch.js";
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
  isPerTreeRuleId,
  isRepoLevelRuleId,
  PACKAGE_RULE_FIXTURES,
  packageFixtureFiles,
  parseErrorDiagnostics,
  RULE_FIXTURES,
  renderFinding,
  resolutionErrorDiagnostics,
  runRuleOnFixture,
  scopeOperationalDiagnostics,
  scopePackageDiagnostics,
  scorecardJson,
} from "../arch/rules/rules.js";
import { assertManifestValid } from "../arch/validation/validation.js";
import { type DeadCodeCliOptions, runDeadCodeCli } from "../dead-code/dead-code.js";
import { findRepoRoot } from "../repo/repo.js";
import { type CliOptions, CliUsageError, helpText, parseCliArgs } from "./args.js";
import {
  exemptSummaryLines,
  type GitRunner,
  listChangedFiles,
  mapTouchedToTrees,
  renderChangedHeader,
  scopeDiagnosticsToTouched,
  sourceOutOfScopeGlobs,
} from "./changed.js";
import { type ExplainExample, isKnownRule, knownRuleIds, renderExplain } from "./explain.js";
import { executeRatchet, type RatchetPolicy } from "./ratchet.js";
import {
  type ArchReport,
  type ArchReportPaths,
  DEFAULT_SCORECARD_PATH,
  renderReport,
  runArchReport,
  type TreeReport,
  treeFindings,
  writeScorecard,
} from "./report.js";
import { renderSarifGroups } from "./sarif.js";
import { changedVerdict, renderCheckDiagnostics } from "./verdicts.js";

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
  /** Injectable only for tests; production runs knip through the real launcher. */
  readonly deadCode?: (options: DeadCodeCliOptions) => number;
  /** Injectable only for tests; production fails closed on the committed manifest. */
  readonly validateManifest?: (registry: ArchRegistry, root: string) => void;
  /** Injectable only for tests; production runs the fail-closed coverage guard. */
  readonly coverage?: (registry: ArchRegistry, root: string) => readonly CoverageProblem[];
  /** Injectable only for tests; production uses the committed registry. */
  readonly registry?: ArchRegistry;
  /** Injectable only for tests; production loads the base checkout's manifest. */
  readonly loadPolicy?: (repoRoot: string) => RatchetPolicy;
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
  if (!isPerTreeRuleId(rule)) {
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

function explainRule(rule: string, deps: CliDeps, registry: ArchRegistry): number {
  if (!isKnownRule(registry, rule)) {
    deps.io.stderr(
      `arch:explain: unknown rule "${rule}". Known rules: ${knownRuleIds(registry).join(", ")}\n`,
    );
    return 1;
  }
  deps.io.stdout(renderExplain(registry, rule, explainExample(rule)));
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
          findings: treeFindings(tree),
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
  const reportTrees = report.trees.filter((tree) => tree.tree.gate !== "block");
  // G9 is repo-level and strict: it blocks regardless of a tree's rollout gate.
  const packageDiagnostics = report.packages.diagnostics;
  const packageBlocking = packageDiagnostics.filter(
    (diagnostic) => diagnostic.set === "hard",
  ).length;
  const strictCount = (trees: readonly TreeReport[]): number =>
    trees.reduce(
      (total, tree) =>
        total + tree.diagnostics.filter((diagnostic) => diagnostic.set === "hard").length,
      0,
    );
  const operationalCount = (trees: readonly TreeReport[]): number =>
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
      `${renderSarifGroups(manifest, [
        ...report.trees.map((tree) => ({ treeId: tree.tree.id, findings: treeFindings(tree) })),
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
        operationalViolations: operationalBlocking,
        reportViolations,
        reportOperationalViolations: reportOperational,
        packageViolations: packageBlocking,
      }),
    );
  }

  return blocking ? 1 : 0;
}

function treeReportFor(report: ArchReport, treeId: string): TreeReport {
  const tree = report.trees.find((candidate) => candidate.tree.id === treeId);
  if (tree === undefined) {
    throw new Error(`the report omitted touched tree "${treeId}"`);
  }
  return tree;
}

function runChangedMode(options: CliOptions, deps: CliDeps): number {
  const changedRegistry = deps.registry ?? manifest;
  const changed = listChangedFiles(deps.repoRoot, deps.git, {
    base: options.base,
    // A tree-declared component extension is source in changed mode: the
    // adapter resolves and parses it, so the edit is analyzable.
    sourceExtensions: treeComponentExtensions(changedRegistry.trees),
  });

  // Zero touched source files is a clean answer, not a check to narrate.
  if (changed.touched.length === 0) {
    if (options.format === "json") {
      deps.io.stdout("[]\n");
    } else if (options.format === "sarif") {
      deps.io.stdout(`${renderSarifGroups(manifest, [])}\n`);
    }
    return 0;
  }

  const registry = changedRegistry;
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
      // The analyzed set is the graph's file set plus its component nodes:
      // using the same objects the rules and the parser see is what makes the
      // unanalyzed-file check trustworthy. A touched component that nothing
      // imports is in neither set, so it still fails closed below.
      const analyzed = new Set([
        ...tree.graph.files.map((file) => file.path),
        ...tree.graph.components.map((component) => component.path),
      ]);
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
          ...scopeOperationalDiagnostics(
            parseErrorDiagnostics(tree.graph.parseErrors),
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

/** `--ratchet --base <ref>`: compare the merge base's scorecard with HEAD's. */
function runRatchetMode(options: CliOptions, deps: CliDeps, registry: ArchRegistry): number {
  const execution = executeRatchet(
    options.base ?? "",
    {
      repoRoot: deps.repoRoot,
      git: deps.git,
      measure: (paths) => createReport(deps, paths),
      trees: registry.trees,
      registry,
      loadPolicy: deps.loadPolicy,
    },
    options.format === "json" ? "json" : "human",
  );
  deps.io.stdout(execution.output);
  return execution.exitCode;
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

/** `--dead-code`: forward the CLI flags; the lane owns its paths and knip. */
function runDeadCodeMode(options: CliOptions, deps: CliDeps): number {
  const run = deps.deadCode ?? runDeadCodeCli;

  return run({
    repoRoot: deps.repoRoot,
    cwd: deps.io.cwd,
    out: options.out,
    gate: options.gate,
    failOnUnallowlisted: options.failOnUnallowlisted,
    json: options.format === "json",
  });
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
    // Fail-closed in every mode, before any consumer reads the registry: a
    // manifest that does not describe this repository is an operational error
    // (exit 2), never a smaller green scorecard.
    (deps.validateManifest ?? assertManifestValid)(registry, deps.repoRoot);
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
      return explainRule(options.rule ?? "", deps, registry);
    }
    if (options.mode === "emit-skill") {
      return runEmitSkillMode(options, deps);
    }
    if (options.mode === "emit-prompt") {
      return runEmitPromptMode(options, deps);
    }
    // The dead-code lane owns knip, not the rule layer: no scorecard is built.
    if (options.mode === "dead-code") {
      return runDeadCodeMode(options, deps);
    }
    // The ratchet builds its own reports (one at the merge base, one at HEAD)
    // and never writes the scorecard artifact.
    if (options.mode === "ratchet") {
      return runRatchetMode(options, deps, registry);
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
    deadCode: undefined,
    validateManifest: undefined,
    coverage: undefined,
    registry: undefined,
    loadPolicy: undefined,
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
