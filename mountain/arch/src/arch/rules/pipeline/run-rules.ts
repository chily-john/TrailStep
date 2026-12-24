import path from "node:path";
import {
  type ArchManifest,
  matchesAnyGlob,
  type RuleId,
  type RuleScope,
  type RuleSeverity,
} from "@mountain/policy";
import ts from "typescript";
import type { ArchGraph } from "../../engine/engine.js";
import type {
  Diagnostic,
  RepoRuleContext,
  RepoRuleModule,
  RuleContext,
  RuleFunction,
  RuleModule,
  TreeRuleModule,
} from "../kernel/kernel.js";
import { applyExemptions, createDiagnosticComparator } from "../kernel/kernel.js";
import { BUILTIN_RULE_MODULES, DEFAULT_RULE_REGISTRY, type RuleRegistry } from "./rule-registry.js";

/**
 * Built-in catalog classifications. These constants describe the built-in rule
 * modules shipped with the checker, never consumer-added rules: production
 * paths classify any rule through the open `RuleRegistry` and its
 * `isPerTreeRuleId`/`isRepoLevelRuleId` helpers. They are exported as the
 * built-in catalog for coverage tests and documentation, not as a registry
 * API; a consumer rule is classified through the registry it lives in.
 */
const DEFAULT_PER_TREE_MODULES = new Map(
  BUILTIN_RULE_MODULES.filter(
    (module): module is TreeRuleModule => module.appliesTo === "per-tree",
  ).map((module) => [module.id, module]),
);
const DEFAULT_REPO_MODULES = new Map(
  BUILTIN_RULE_MODULES.filter(
    (module): module is RepoRuleModule => module.appliesTo === "repo-level",
  ).map((module) => [module.id, module]),
);

/** Built-in catalog: per-tree implementations keyed by id; classify via RuleRegistry. */
export const STRICT_RULE_IMPLEMENTATIONS: Readonly<Record<string, RuleFunction>> =
  Object.fromEntries(
    [...DEFAULT_PER_TREE_MODULES.entries()].map(([id, module]) => [id, module.run]),
  );

/** Built-in catalog: metric rules; consumer rules are classified by RuleRegistry. */
export const METRIC_RULE_IDS = ["G3"] as const;
/** Built-in catalog: rules owned by the default external tool (Biome); not a registry classification. */
export const BIOME_OWNED_RULE_IDS = ["G6"] as const;
/** Built-in catalog: review-only built-in rules; consumer rules are classified by RuleRegistry. */
export const REVIEW_RULE_IDS = ["M-2", "M-7", "S-3"] as const;
/** Built-in catalog: repo-level built-in rule ids; use `repoLevelRuleIds(registry)` for any registry. */
export const REPO_LEVEL_RULE_IDS = [...DEFAULT_REPO_MODULES.keys()] as readonly RuleId[];

export type StrictRuleId = string;
export type PerTreeRuleId = string;
export type RepoLevelRuleId = string;

export function isStrictRuleId(
  rule: RuleId,
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): rule is StrictRuleId {
  return registry.get(rule)?.appliesTo === "per-tree";
}

export function isPerTreeRuleId(
  rule: RuleId,
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): rule is PerTreeRuleId {
  return isStrictRuleId(rule, registry);
}

export function isRepoLevelRuleId(
  rule: RuleId,
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): rule is RepoLevelRuleId {
  return registry.get(rule)?.appliesTo === "repo-level";
}

function _isDeclarative(rule: RuleId, registry: RuleRegistry): boolean {
  return registry.get(rule)?.appliesTo === "declarative";
}

/**
 * The production read seam for per-tree rules; injected for tests/fixtures.
 * A graph built with an injected `AdapterRegistry.readSource` carries that
 * reader, so rules and placement counters honor the same source seam as graph
 * construction instead of bypassing it with a direct disk read.
 */
export function diskRuleContext(graph: ArchGraph): RuleContext {
  return {
    readSource: (filePath: string) =>
      graph.readSource?.(filePath) ?? ts.sys.readFile(path.join(graph.projectRoot, filePath)),
  };
}

function isoDay(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return Number.NaN;
  }
  return Math.floor(date.getTime() / 86_400_000);
}

/** The review date expiry checks use: the manifest's recorded review date. */
export function manifestReviewedOn(manifest: ArchManifest): string {
  return manifest.demotionProtocol.reviewedOn ?? manifest.testQuality.reviewedOn;
}

/** Active demotions: not past expiry against the manifest's review date. */
export function activeDemotions(manifest: ArchManifest) {
  const reviewed = isoDay(manifestReviewedOn(manifest));
  return manifest.demotions.filter((demotion) => {
    if (demotion.from !== "strict" || demotion.to !== "report") return false;
    const expires = isoDay(demotion.expiresAt);
    if (Number.isNaN(expires) || Number.isNaN(reviewed)) return false;
    return expires >= reviewed;
  });
}

interface FileLocation {
  readonly file: string;
  readonly group: string | null;
  readonly targetGroup: string | null;
  readonly rank: number | null;
  readonly graphRank: number | null;
}

function locationForFile(file: string, manifest: ArchManifest, graph?: ArchGraph): FileLocation {
  const graphFile = graph?.files.find((candidate) => candidate.path === file);
  if (graphFile !== undefined) {
    return {
      file,
      group: graphFile.group,
      targetGroup: graphFile.targetGroup,
      rank: graphFile.rank,
      graphRank: graphFile.rank,
    };
  }
  // Folder diagnostics name a folder path; resolve its declared group/rank
  // from the tree body so scope filters still apply centrally.
  let best: { name: string; targetGroup: string; rank: number | null; root: string } | undefined;
  for (const layer of manifest.ranks) {
    for (const group of layer.groups) {
      if (file === group.root || file.startsWith(`${group.root}/`)) {
        if (best === undefined || group.root.length > best.root.length) {
          best = {
            name: group.name,
            targetGroup: group.targetGroup,
            rank: layer.rank,
            root: group.root,
          };
        }
      }
    }
  }
  for (const group of manifest.unrankedGroups) {
    if (file === group.root || file.startsWith(`${group.root}/`)) {
      if (best === undefined || group.root.length > best.root.length) {
        best = { name: group.name, targetGroup: group.targetGroup, rank: null, root: group.root };
      }
    }
  }
  return {
    file,
    group: best?.name ?? null,
    targetGroup: best?.targetGroup ?? null,
    rank: best?.rank ?? null,
    graphRank: null,
  };
}

/** Central scope evaluation: path globs plus rank/group membership. */
export function scopeAllows(
  scope: RuleScope | undefined,
  file: string,
  manifest: ArchManifest,
  graph?: ArchGraph,
): boolean {
  if (scope === undefined) return true;
  const location = locationForFile(file, manifest, graph);
  if (scope.include !== undefined && scope.include.length > 0) {
    if (!matchesAnyGlob(scope.include, file)) return false;
  }
  if (scope.exclude !== undefined && scope.exclude.length > 0) {
    if (matchesAnyGlob(scope.exclude, file)) return false;
  }
  if (scope.groups !== undefined && scope.groups.length > 0) {
    const groups = new Set(scope.groups);
    if (
      (location.group === null || !groups.has(location.group)) &&
      (location.targetGroup === null || !groups.has(location.targetGroup))
    ) {
      return false;
    }
  }
  if (scope.ranks !== undefined && scope.ranks.length > 0) {
    if (location.rank === null || !scope.ranks.includes(location.rank)) return false;
  }
  return true;
}

function setForSeverity(severity: RuleSeverity): Diagnostic["set"] {
  if (severity === "strict") return "hard";
  if (severity === "report") return "report";
  return "review";
}

function applySeverity(diagnostic: Diagnostic, severity: RuleSeverity): Diagnostic {
  if (diagnostic.severity === severity) return diagnostic;
  return { ...diagnostic, severity, set: setForSeverity(severity) };
}

function applyScopeAndDemotions(
  manifest: ArchManifest,
  diagnostics: readonly Diagnostic[],
  graph?: ArchGraph,
): Diagnostic[] {
  const demotions = activeDemotions(manifest);
  const filtered: Diagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const spec = manifest.rules[diagnostic.rule];
    if (spec === undefined) {
      filtered.push(diagnostic);
      continue;
    }
    if (!scopeAllows(spec.scope, diagnostic.file, manifest, graph)) {
      continue;
    }
    let severity = spec.severity;
    if (severity === "strict") {
      const lowered = demotions.some(
        (demotion) =>
          demotion.rule === diagnostic.rule &&
          scopeAllows(demotion.scope, diagnostic.file, manifest, graph),
      );
      if (lowered) severity = "report";
    }
    filtered.push(applySeverity(diagnostic, severity));
  }
  return filtered;
}

/** Runs every registered per-tree rule in manifest order, then scope, demotions, exemptions and sorting. */
export function runRules(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext = diskRuleContext(graph),
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const ruleId of manifest.ruleOrder) {
    const module: RuleModule | undefined = registry.get(ruleId);
    if (module === undefined || module.appliesTo !== "per-tree") {
      continue;
    }
    for (const diagnostic of module.run(graph, manifest, context)) {
      diagnostics.push(diagnostic);
    }
  }

  return applyExemptions(manifest, applyScopeAndDemotions(manifest, diagnostics, graph)).sort(
    createDiagnosticComparator(manifest.ruleOrder),
  );
}

/** Runs every registered repo-level rule in manifest order with central scope/demotions. */
export function runRepoRules(
  manifest: ArchManifest,
  context: RepoRuleContext,
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const ruleId of manifest.ruleOrder) {
    const module: RuleModule | undefined = registry.get(ruleId);
    if (module === undefined || module.appliesTo !== "repo-level") {
      continue;
    }
    for (const diagnostic of module.run(manifest, context)) {
      diagnostics.push(diagnostic);
    }
  }
  return applyExemptions(manifest, applyScopeAndDemotions(manifest, diagnostics)).sort(
    createDiagnosticComparator(manifest.ruleOrder),
  );
}

/** Re-exported helpers for derived classification convenience. */
export {
  createRepoRuleContext,
  createRuleRegistry,
  DEFAULT_RULE_REGISTRY,
  type RuleRegistry,
} from "./rule-registry.js";
