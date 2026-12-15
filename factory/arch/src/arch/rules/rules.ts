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
  bandRootsOf,
  buildRuleIndex,
  type CheckFinding,
  createDiagnostic,
  type Diagnostic,
  diagnosticJson,
  findingJson,
  isOperationalDiagnostic,
  type OperationalDiagnostic,
  parseErrorDiagnostics,
  type RuleIndex,
  renderDiagnostic,
  renderFinding,
  resolutionErrorDiagnostics,
  scopeOperationalDiagnostics,
  stronglyConnectedComponents,
} from "./kernel/kernel.js";
export {
  buildRuleGraph,
  buildScorecard,
  buildTreeScorecard,
  isPerTreeRuleId,
  isRepoLevelRuleId,
  isStrictRuleId,
  measurePlacement,
  type PlacementCounters,
  REPO_LEVEL_RULE_IDS,
  type RuleCount,
  runRules,
  type Scorecard,
  type StrictRuleId,
  scorecardJson,
  type TreeScorecard,
} from "./pipeline/pipeline.js";
export {
  evaluatePackageRule,
  isG4ReachIn,
  isG4ScopeFolder,
  PACKAGE_RULE_FIXTURES,
  type PackageRuleResult,
  packageFixtureFiles,
  runPackageRule,
  scopePackageDiagnostics,
} from "./rule-structure/rule-structure.js";
export { FIXTURE_MANIFEST, RULE_FIXTURES, runRuleOnFixture } from "./shared/shared.js";
