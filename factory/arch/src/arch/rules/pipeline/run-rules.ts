import path from "node:path";
import ts from "typescript";
import type { ArchGraph } from "../../engine/engine.js";
import type { ArchManifest, RepoLevelRuleId, RuleId } from "../../manifest.js";
import { REPO_LEVEL_RULE_IDS } from "../../manifest.js";
import type { Diagnostic, RuleContext, RuleFunction } from "../kernel/kernel.js";
import { applyExemptions, createDiagnosticComparator } from "../kernel/kernel.js";
import {
  m6AmbientEnv,
  n1ReservedFilenames,
  n3ConceptOwnership,
  n4FolderLexicon,
  s5BannedFolderNames,
  s6InternalImportsSurface,
  s9MissingLevel,
  v4RepeatedPrefixes,
  v6bDoorOwnsExports,
  v6FrontDoorPresence,
} from "../rule-declaration/rule-declaration.js";
import { g1Cycles, g2UpwardImports } from "../rule-graph/rule-graph.js";
import { g4NcaViolations, g5FolderWidth, g8ReachIns } from "../rule-structure/rule-structure.js";
import { t1ColocatedTests, t2CrossCuttingTests } from "../rule-tests/rule-tests.js";

/**
 * The per-tree strict set: every entry is a `RuleFunction` over one tree's
 * graph and has a pass/fail graph fixture. Repo-level strict rules (G9) are a
 * separate set: they read every tree's package boundary once and must never
 * pretend to be per-tree.
 */
export type StrictRuleId =
  | "G1"
  | "G2"
  | "G4"
  | "G5"
  | "G8"
  | "S-5"
  | "S-6"
  | "S-9"
  | "V-4"
  | "V-6"
  | "N-1"
  | "M-6"
  | "T-1"
  | "T-2";

/**
 * The per-tree strict set's implementations. The coverage test asserts this
 * record plus `REPO_LEVEL_RULE_IDS` and the manifest's strict rules are the
 * same set, so deleting an implementation (or a manifest rule) fails loudly.
 */
export const STRICT_RULE_IMPLEMENTATIONS: Readonly<Record<StrictRuleId, RuleFunction>> = {
  G1: g1Cycles,
  G2: g2UpwardImports,
  G4: g4NcaViolations,
  G5: g5FolderWidth,
  G8: g8ReachIns,
  "S-5": s5BannedFolderNames,
  "S-6": s6InternalImportsSurface,
  "S-9": s9MissingLevel,
  "V-4": v4RepeatedPrefixes,
  "V-6": v6FrontDoorPresence,
  "N-1": n1ReservedFilenames,
  "M-6": m6AmbientEnv,
  "T-1": t1ColocatedTests,
  "T-2": t2CrossCuttingTests,
};

/** G3 is a graph metric and G6 is Biome-owned; neither has a violation list. */
export const METRIC_RULE_IDS = ["G3"] as const;
export const BIOME_OWNED_RULE_IDS = ["G6"] as const;

/** Report rules with a real implementation: visible in the scorecard, never blocking. */
export type ReportRuleId = "V-6b" | "N-3" | "N-4";

/**
 * The per-tree report set. The coverage test asserts every report rule with an
 * implementation has a pass/fail fixture pair; a report rule without an entry
 * here is either a metric (G3) or Biome-owned (G6).
 */
export const REPORT_RULE_IMPLEMENTATIONS: Readonly<Record<ReportRuleId, RuleFunction>> = {
  "V-6b": v6bDoorOwnsExports,
  "N-3": n3ConceptOwnership,
  "N-4": n4FolderLexicon,
};

/** Every per-tree rule the pipeline can run, strict or report. */
export type PerTreeRuleId = StrictRuleId | ReportRuleId;

/** Judgment rules stay review-only until their false-positive rate is measured. */
export const REVIEW_RULE_IDS = ["M-2", "M-7", "S-3"] as const;

export function isStrictRuleId(rule: RuleId): rule is StrictRuleId {
  return Object.hasOwn(STRICT_RULE_IMPLEMENTATIONS, rule);
}

/** True for a report rule the pipeline implements (not a metric or Biome-owned). */
export function isReportRuleId(rule: RuleId): rule is ReportRuleId {
  return Object.hasOwn(REPORT_RULE_IMPLEMENTATIONS, rule);
}

/** The implementation for one per-tree rule, or undefined for a non-per-tree rule. */
function perTreeImplementation(rule: RuleId): RuleFunction | undefined {
  if (isStrictRuleId(rule)) {
    return STRICT_RULE_IMPLEMENTATIONS[rule];
  }
  if (isReportRuleId(rule)) {
    return REPORT_RULE_IMPLEMENTATIONS[rule];
  }
  return undefined;
}

/** True for a strict rule whose implementation is repo-level, not per-tree. */
export function isRepoLevelRuleId(rule: RuleId): rule is RepoLevelRuleId {
  return (REPO_LEVEL_RULE_IDS as readonly RuleId[]).includes(rule);
}

export type { RepoLevelRuleId };
export { REPO_LEVEL_RULE_IDS };

/**
 * The production read seam: rules that need source text receive it through the
 * injected context, never by reading the filesystem themselves (root-injected
 * like `manifestProblems`' `root`). Tests and the fixture harness inject
 * in-memory sources instead.
 */
export function diskRuleContext(graph: ArchGraph): RuleContext {
  return {
    readSource: (filePath: string) => ts.sys.readFile(path.join(graph.projectRoot, filePath)),
  };
}

/** Runs every implemented per-tree rule in manifest order, then exemptions and sorting. */
export function runRules(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext = diskRuleContext(graph),
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const ruleId of manifest.ruleOrder) {
    const implementation = perTreeImplementation(ruleId);
    if (implementation === undefined) {
      continue;
    }
    for (const diagnostic of implementation(graph, manifest, context)) {
      diagnostics.push(diagnostic);
    }
  }

  return applyExemptions(manifest, diagnostics).sort(
    createDiagnosticComparator(manifest.ruleOrder),
  );
}

/** The one-call preview Story 106's `--report` will use. */
export interface ArchCheckResult {
  readonly diagnostics: readonly Diagnostic[];
}

export function runArchCheck(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext = diskRuleContext(graph),
): ArchCheckResult {
  return { diagnostics: runRules(graph, manifest, context) };
}
