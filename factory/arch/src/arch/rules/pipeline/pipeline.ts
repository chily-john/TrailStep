/**
 * Public surface of the rule pipeline: build the rule graph, run the strict
 * set, and build the scorecard. Diagnostics, the shared rule index, the rule
 * contract, and the SCC helper live in `kernel/`; rule implementations live in
 * sibling capability folders. This door exports only what a caller needs to run
 * or measure the rules.
 */

export { buildRuleGraph } from "./build-rule-graph.js";
export type { ArchCheckResult, StrictRuleId } from "./run-rules.js";
export {
  BIOME_OWNED_RULE_IDS,
  diskRuleContext,
  isStrictRuleId,
  METRIC_RULE_IDS,
  REVIEW_RULE_IDS,
  runArchCheck,
  runRules,
  STRICT_RULE_IMPLEMENTATIONS,
} from "./run-rules.js";
export type {
  Scorecard,
  ScorecardMetrics,
  TreeScorecard,
  TreeScorecardInfo,
} from "./scorecard.js";
export { buildScorecard, buildTreeScorecard, scorecardJson } from "./scorecard.js";
