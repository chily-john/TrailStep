/**
 * Public surface of the rule pipeline: build the rule graph, run every
 * implemented per-tree rule (strict and report), and build the scorecard.
 * Diagnostics, the shared rule index, the rule contract, and the SCC helper
 * live in `kernel/`; rule implementations live in sibling capability folders.
 * This door exports only what a caller needs to run or measure the rules.
 */

export { buildRuleGraph } from "./build-rule-graph.js";
export type { ArchCheckResult, PerTreeRuleId, RepoLevelRuleId, StrictRuleId } from "./run-rules.js";
export {
  BIOME_OWNED_RULE_IDS,
  diskRuleContext,
  isRepoLevelRuleId,
  isReportRuleId,
  isStrictRuleId,
  METRIC_RULE_IDS,
  REPO_LEVEL_RULE_IDS,
  REPORT_RULE_IMPLEMENTATIONS,
  REVIEW_RULE_IDS,
  runArchCheck,
  runRules,
  STRICT_RULE_IMPLEMENTATIONS,
} from "./run-rules.js";
export type {
  RuleCount,
  Scorecard,
  ScorecardMetrics,
  TreeRuleCounts,
  TreeScorecard,
  TreeScorecardInfo,
} from "./scorecard.js";
export {
  buildScorecard,
  buildTreeScorecard,
  computeDispatcherCycles,
  type DispatcherCycles,
  scorecardJson,
} from "./scorecard.js";
