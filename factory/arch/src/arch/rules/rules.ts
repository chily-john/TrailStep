/**
 * Public surface of the architecture rule layer (Story 105). Engine stays
 * rule-free; this folder owns rule semantics, diagnostics, and the scorecard.
 * The CLI (Story 106) consumes `runRules` + `buildScorecard`.
 *
 * The implementations are grouped by the question they answer — whole-graph
 * (`rule-graph/`), folder structure (`rule-structure/`), declarations
 * (`rule-declaration/`), and tests (`rule-tests/`) — with the shared kernel in
 * `kernel/`, the pipeline in `pipeline/`, and the production fixtures in
 * `shared/`. Callers import this door, never a subfolder file, so a deep import
 * fails G8.
 */

export {
  applyExemptions,
  bandRootsOf,
  buildRuleIndex,
  type CheckFinding,
  createDiagnostic,
  createDiagnosticComparator,
  type Diagnostic,
  type DiagnosticInput,
  type DiagnosticSet,
  type DiagnosticTargetKind,
  diagnosticJson,
  diagnosticSet,
  findingJson,
  isOperationalDiagnostic,
  type OperationalDiagnostic,
  type OperationalDiagnosticCode,
  operationalDiagnosticJson,
  parseErrorDiagnostic,
  parseErrorDiagnostics,
  type RuleContext,
  type RuleFunction,
  type RuleIndex,
  renderDiagnostic,
  renderFinding,
  renderOperationalDiagnostic,
  resolutionErrorDiagnostic,
  resolutionErrorDiagnostics,
  scopeOperationalDiagnostics,
  stronglyConnectedComponents,
} from "./kernel/kernel.js";
export {
  BIOME_OWNED_RULE_IDS,
  buildRuleGraph,
  buildScorecard,
  buildTreeScorecard,
  type ConceptCoverage,
  isRepoLevelRuleId,
  isReportRuleId,
  isStrictRuleId,
  METRIC_RULE_IDS,
  measurePlacement,
  type PerTreeRuleId,
  type PlacementCounters,
  REPO_LEVEL_RULE_IDS,
  REPORT_RULE_IMPLEMENTATIONS,
  REVIEW_RULE_IDS,
  type RepoLevelRuleId,
  type RuleCount,
  runRules,
  type Scorecard,
  type ScorecardMetrics,
  STRICT_RULE_IMPLEMENTATIONS,
  type StrictRuleId,
  scorecardJson,
  type TreeRuleCounts,
  type TreeScorecard,
  type TreeScorecardInfo,
} from "./pipeline/pipeline.js";
export {
  collectPackageInput,
  evaluatePackageRule,
  isG4ReachIn,
  isG4ScopeFolder,
  PACKAGE_RULE_FIXTURES,
  type PackageInfo,
  type PackageInput,
  type PackageRuleFixture,
  type PackageRuleResult,
  type PackageSourceFile,
  type PackageSourceSpecifier,
  packageFixtureFiles,
  runPackageRule,
  scopePackageDiagnostics,
  workspacePackageFor,
} from "./rule-structure/rule-structure.js";
export { FIXTURE_MANIFEST, RULE_FIXTURES, runRuleOnFixture } from "./shared/shared.js";
