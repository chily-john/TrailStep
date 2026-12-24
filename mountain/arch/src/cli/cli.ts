#!/usr/bin/env node
/**
 * The architecture CLI entrypoint.
 *
 * Thin by design: this file parses arguments, wires injected seams (git,
 * manifest loader, checker registry, artifacts), and chooses an exit code.
 */

import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ArchProjectLocation,
  type ArchRegistry,
  archManifestPath,
  assertManifestValid,
  isInside,
  type LoadArchRegistryOptions,
  loadArchRegistry,
  matchesAnyGlob,
  type RuleId,
  resolveArchProjectLocation,
  treeComponentExtensions,
  treePathOnlyExtensions,
} from "@mountain/policy";
import { coverageProblems } from "../arch/coverage/coverage.js";
import {
  type CheckFinding,
  evaluatePackageRule,
  findingJson,
  isPerTreeRuleId,
  isRepoLevelRuleId,
  PACKAGE_RULE_FIXTURES,
  packageFixtureFiles,
  parseErrorDiagnostics,
  type RuleRegistry,
  renderFinding,
  resolutionErrorDiagnostics,
  ruleFixtureFor,
  ruleRegistryForManifest,
  runRuleOnFixture,
  scopeOperationalDiagnostics,
  scopePackageDiagnostics,
} from "../arch/rules/rules.js";
import { runDeadCodeCli } from "../dead-code/dead-code.js";
import { type CliOptions, CliUsageError, helpText, parseCliArgs } from "./args.js";
import {
  exemptSummaryLines,
  listChangedFiles,
  mapTouchedToTrees,
  renderChangedHeader,
  sourceOutOfScopeGlobs,
} from "./changed.js";
import {
  type ArchReport,
  type ArchReportPaths,
  type CliDeps,
  changedVerdict,
  displayPath,
  type RatchetPolicy,
  renderSarifGroups,
  runArchReport,
  runCheckMode,
  runReportMode,
  scopeDiagnosticsToTouched,
  type TreeReport,
} from "./checks/checks.js";
import { type ExplainExample, isKnownRule, knownRuleIds, renderExplain } from "./explain.js";
import { executeRatchet } from "./ratchet.js";

function hasFixture(record: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.hasOwn(record, key);
}

function explainExample(
  rule: RuleId,
  manifest: ArchRegistry,
  ruleRegistry: RuleRegistry,
): ExplainExample | null {
  if (isRepoLevelRuleId(rule, ruleRegistry)) {
    if (!hasFixture(PACKAGE_RULE_FIXTURES, rule)) return null;
    const fixture = PACKAGE_RULE_FIXTURES[rule as "G9"];
    if (fixture === undefined) return null;
    return {
      passFiles: packageFixtureFiles(fixture.pass),
      failFiles: packageFixtureFiles(fixture.fail),
      diagnostics: evaluatePackageRule(manifest, fixture.fail),
    };
  }
  if (!isPerTreeRuleId(rule, ruleRegistry)) {
    return null;
  }
  const fixture = ruleFixtureFor(rule);
  if (fixture === undefined) return null;
  const diagnostics = runRuleOnFixture(rule, fixture.fail);
  return {
    passFiles: Object.keys(fixture.pass.files).sort(),
    failFiles: Object.keys(fixture.fail.files).sort(),
    diagnostics,
  };
}

export function explainRule(
  rule: string,
  deps: CliDeps,
  registry: ArchRegistry,
  ruleRegistry: RuleRegistry,
): number {
  if (!isKnownRule(registry, rule)) {
    deps.io.stderr(
      `arch:explain: unknown rule "${rule}". Known rules: ${knownRuleIds(registry).join(", ")}\n`,
    );
    return 1;
  }
  deps.io.stdout(
    renderExplain(registry, rule, explainExample(rule, registry, ruleRegistry), ruleRegistry),
  );
  return 0;
}

function createReport(deps: CliDeps, paths: ArchReportPaths): ArchReport {
  return (deps.report ?? runArchReport)(paths);
}

function treeReportFor(report: ArchReport, treeId: string): TreeReport {
  const tree = report.trees.find((candidate) => candidate.tree.id === treeId);
  if (tree === undefined) {
    throw new Error(`the report omitted touched tree "${treeId}"`);
  }
  return tree;
}

interface ChangedGroup {
  readonly tree: TreeReport["tree"];
  readonly findings: readonly CheckFinding[];
}

function runChangedMode(
  options: CliOptions,
  deps: CliDeps,
  registry: ArchRegistry,
  ruleRegistry: RuleRegistry,
): number {
  const changed = listChangedFiles(deps.repoRoot, deps.git, {
    base: options.base,
    sourceExtensions: [
      ...treeComponentExtensions(registry.trees),
      ...treePathOnlyExtensions(registry.trees),
    ],
  });

  if (changed.touched.length === 0) {
    if (options.format === "json") {
      deps.io.stdout("[]\n");
    } else if (options.format === "sarif") {
      deps.io.stdout(`${renderSarifGroups(registry, [])}\n`);
    }
    return 0;
  }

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
    for (const line of exemptLines) {
      deps.io.stderr(`arch:check: ${line}\n`);
    }
  }

  let groups: ChangedGroup[] = [];
  let clearedUnderTree = 0;
  const uncovered: { readonly code: string; readonly message: string }[] = [];
  const report = createReport(deps, {
    repoRoot: deps.repoRoot,
    trees: mapping.trees.map((entry) => entry.tree),
    registry,
    ruleRegistry,
  });
  if (mapping.trees.length > 0) {
    const cleared = sourceOutOfScopeGlobs(registry);
    groups = mapping.trees.map((entry) => {
      const tree = treeReportFor(report, entry.tree.id);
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
      `${renderSarifGroups(registry, [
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
        if (group.findings.length === 0) continue;
        deps.io.stdout(
          `Tree ${group.tree.id} (layer: ${group.tree.layer}, gate: ${group.tree.gate}) — ${group.tree.root}\n`,
        );
        if (group.tree.gate !== "block") {
          deps.io.stdout("Report gate: these findings are visible and do not fail the command.\n");
        }
        deps.io.stdout(`${group.findings.map(renderFinding).join("\n\n")}\n`);
      }
      if (packageCount > 0) {
        deps.io.stdout("Packages (repo-level, not tree-scoped)\n");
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

function resolveLocation(options: CliOptions, deps: CliDeps): ArchProjectLocation {
  const explicit =
    options.root !== null || options.configDirectory !== null || options.manifestPath !== null;
  if (explicit) {
    return resolveArchProjectLocation(deps.io.cwd, {
      ...(options.root === null ? {} : { root: options.root }),
      ...(options.configDirectory === null ? {} : { configDirectory: options.configDirectory }),
      ...(options.manifestPath === null ? {} : { manifestPath: options.manifestPath }),
    });
  }
  if (deps.discoverRoot === true) {
    return resolveArchProjectLocation(deps.io.cwd);
  }
  return { root: deps.repoRoot, manifestPath: archManifestPath(deps.repoRoot) };
}

function ratchetLocationError(location: ArchProjectLocation, detail?: string): Error {
  return new Error(
    `--ratchet requires the manifest (${location.manifestPath}) to live inside the project root (${location.root}) so the base worktree can load it${detail === undefined ? "" : ` (${detail})`}`,
  );
}

function ratchetPolicyLoader(location: ArchProjectLocation): (repoRoot: string) => RatchetPolicy {
  if (!isInside(location.root, location.manifestPath)) {
    throw ratchetLocationError(location);
  }
  let canonicalInside: boolean;
  try {
    canonicalInside = isInside(realpathSync(location.root), realpathSync(location.manifestPath));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw ratchetLocationError(location, `cannot resolve canonical path: ${detail}`);
  }
  if (!canonicalInside) {
    throw ratchetLocationError(location);
  }
  const manifestPath = path
    .relative(location.root, location.manifestPath)
    .split(path.sep)
    .join("/");
  return (repoRoot) => {
    const registry = loadArchRegistry(repoRoot, { manifestPath });
    return { trees: registry.trees, registry };
  };
}

function runRatchetMode(
  options: CliOptions,
  deps: CliDeps,
  registry: ArchRegistry,
  ruleRegistry: RuleRegistry,
  location: ArchProjectLocation,
): number {
  const execution = executeRatchet(
    options.base ?? "",
    {
      repoRoot: deps.repoRoot,
      git: deps.git,
      measure: (paths) => createReport(deps, { ...paths, ruleRegistry }),
      trees: registry.trees,
      registry,
      ...(deps.loadPolicy === undefined
        ? { loadPolicy: ratchetPolicyLoader(location) }
        : { loadPolicy: deps.loadPolicy }),
    },
    options.format === "json" ? "json" : "human",
  );
  deps.io.stdout(execution.output);
  return execution.exitCode;
}

function runEmitSkillMode(options: CliOptions, deps: CliDeps, registry: ArchRegistry): number {
  if (options.emitSkill === undefined) {
    deps.io.stderr("arch:check: --emit-skill requires a path.\n");
    return 2;
  }
  const writer = deps.artifactWriters?.renderSkill;
  if (writer === undefined) {
    deps.io.stderr("arch:check: no skill emitter is configured for this consumer.\n");
    return 2;
  }
  const target = path.resolve(deps.io.cwd, options.emitSkill);
  const bytes = writer(registry, target);
  const relative = displayPath(deps.repoRoot, target);
  const sanctionedPath = deps.artifactWriters?.skillArtifactPath;
  const sanctioned =
    sanctionedPath !== undefined && relative === sanctionedPath ? " (the sanctioned artifact)" : "";
  deps.io.stdout(`arch:skill: wrote ${relative}${sanctioned} — ${bytes} bytes from the manifest\n`);
  return 0;
}

function runEmitPromptMode(options: CliOptions, deps: CliDeps, registry: ArchRegistry): number {
  if (options.emitPrompt === undefined) {
    deps.io.stderr("arch:check: --emit-prompt requires a path.\n");
    return 2;
  }
  const writer = deps.artifactWriters?.renderPrompt;
  if (writer === undefined) {
    deps.io.stderr("arch:check: no prompt emitter is configured for this consumer.\n");
    return 2;
  }
  const target = path.resolve(deps.io.cwd, options.emitPrompt);
  const bytes = writer(registry, target);
  const relative = displayPath(deps.repoRoot, target);
  const sanctionedPath = deps.artifactWriters?.promptArtifactPath;
  const sanctioned =
    sanctionedPath !== undefined && relative === sanctionedPath ? " (the sanctioned artifact)" : "";
  deps.io.stdout(
    `arch:prompt: wrote ${relative}${sanctioned} — ${bytes} bytes from the manifest\n`,
  );
  return 0;
}

function runDeadCodeMode(options: CliOptions, deps: CliDeps, registry: ArchRegistry): number {
  const run = deps.deadCode ?? runDeadCodeCli;
  const config = deps.deadCodeConfig;
  return run({
    repoRoot: deps.repoRoot,
    cwd: deps.io.cwd,
    out: options.out,
    gate: options.gate,
    failOnUnallowlisted: options.failOnUnallowlisted,
    json: options.format === "json",
    registry,
    ...(config ?? {}),
  });
}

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
    const location = resolveLocation(options, deps);
    const effectiveDeps: CliDeps = { ...deps, repoRoot: location.root };
    const loadOptions: LoadArchRegistryOptions = { manifestPath: location.manifestPath };
    const registry = deps.registry ?? loadArchRegistry(effectiveDeps.repoRoot, loadOptions);
    const ruleRegistry =
      deps.ruleRegistry ?? ruleRegistryForManifest(registry, effectiveDeps.repoRoot);
    (deps.validateManifest ?? assertManifestValid)(
      registry,
      effectiveDeps.repoRoot,
      ruleRegistry.ids(),
    );
    const coverage = (deps.coverage ?? coverageProblems)(registry, effectiveDeps.repoRoot);
    if (coverage.length > 0) {
      deps.io.stderr(
        `arch:check: architecture coverage is incomplete (${coverage.length} problem${
          coverage.length === 1 ? "" : "s"
        }) against ${effectiveDeps.repoRoot}:\n${coverage
          .map((problem) => `  - [${problem.code}] ${problem.message}`)
          .join("\n")}\n`,
      );
      return 2;
    }

    if (options.mode === "explain") {
      return explainRule(options.rule ?? "", effectiveDeps, registry, ruleRegistry);
    }
    if (options.mode === "emit-skill") {
      return runEmitSkillMode(options, effectiveDeps, registry);
    }
    if (options.mode === "emit-prompt") {
      return runEmitPromptMode(options, effectiveDeps, registry);
    }
    if (options.mode === "dead-code") {
      return runDeadCodeMode(options, effectiveDeps, registry);
    }
    if (options.mode === "ratchet") {
      return runRatchetMode(options, effectiveDeps, registry, ruleRegistry, location);
    }
    const paths: ArchReportPaths = {
      repoRoot: effectiveDeps.repoRoot,
      trees: registry.trees,
      registry,
      ruleRegistry,
    };
    return options.mode === "changed"
      ? runChangedMode(options, effectiveDeps, registry, ruleRegistry)
      : options.mode === "check"
        ? runCheckMode(options, effectiveDeps, paths, ruleRegistry)
        : runReportMode(options, effectiveDeps, paths, ruleRegistry);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.io.stderr(`arch:check: ${message}\n`);
    return 2;
  }
}

export function defaultDeps(): CliDeps {
  return {
    repoRoot: process.cwd(),
    discoverRoot: true,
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
    ruleRegistry: undefined,
    loadPolicy: undefined,
    artifactWriters: undefined,
    deadCodeConfig: undefined,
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
  // Finish evaluating this module before running the CLI. A manifest rule
  // module may import the package's authoring helpers, which resolves the
  // package root back to this entry; invoking while this module is still
  // evaluating makes the synchronous rule-module require re-enter it and fail
  // with "Cannot import Module ./cli/cli.js in a cycle".
  setImmediate(() => {
    process.exitCode = runCli(process.argv.slice(2), defaultDeps());
  });
}

export {
  type CliFormat,
  type CliMode,
  type CliOptions,
  CliUsageError,
  helpText,
  parseCliArgs,
} from "./args.js";
export {
  type ChangedFiles,
  type ChangedTreeMapping,
  createGitRunner,
  exemptSummaryLines,
  isSourceFile,
  listChangedFiles,
  mapTouchedToTrees,
  parseNameStatus,
  renderChangedHeader,
  sourceOutOfScopeGlobs,
  treeForFile,
} from "./changed.js";
export {
  type ArchReport,
  type ArchReportPaths,
  type ArtifactWriters,
  type CheckDiagnosticsVerdict,
  type CliDeps,
  type CliIo,
  changedVerdict,
  DEFAULT_SCORECARD_PATH,
  type GitResult,
  type GitRunner,
  hasStrictViolations,
  type RatchetPolicy,
  renderCheckDiagnostics,
  renderReport,
  renderSarif,
  renderSarifGroups,
  runArchReport,
  type SarifGroup,
  sarifLevel,
  scopeDiagnosticsToTouched,
  type TreeReport,
  treeFindings,
  writeScorecard,
} from "./checks/checks.js";
export {
  type ExplainExample,
  isKnownRule,
  knownRuleIds,
  renderExplain,
} from "./explain.js";
export {
  compareRatchet,
  executeRatchet,
  formatRatchetChange,
  type RatchetEntry,
  ratchetJson,
  ratchetScorecardProblems,
  renderRatchet,
  runRatchet,
} from "./ratchet.js";
