/** Public surface of the rule pipeline. */
export { buildRuleGraph } from "./build-rule-graph.js";
export { measurePlacement, type PlacementCounters } from "./placement-counters.js";
export type { RuleRegistry } from "./rule-registry.js";
export {
  BUILTIN_RULE_MODULES,
  repoLevelRuleIds,
  ruleRegistryForManifest,
} from "./rule-registry.js";
export type { PerTreeRuleId, RepoLevelRuleId, StrictRuleId } from "./run-rules.js";
export {
  activeDemotions,
  BIOME_OWNED_RULE_IDS,
  createRepoRuleContext,
  createRuleRegistry,
  DEFAULT_RULE_REGISTRY,
  diskRuleContext,
  isPerTreeRuleId,
  isRepoLevelRuleId,
  isStrictRuleId,
  METRIC_RULE_IDS,
  manifestReviewedOn,
  REPO_LEVEL_RULE_IDS,
  REVIEW_RULE_IDS,
  runRepoRules,
  runRules,
  STRICT_RULE_IMPLEMENTATIONS,
  scopeAllows,
} from "./run-rules.js";
export type { RuleCount, Scorecard, TreeScorecard } from "./scorecard.js";
export {
  buildScorecard,
  buildTreeScorecard,
  computeDispatcherCycles,
  type DispatcherCycles,
  scorecardJson,
} from "./scorecard.js";
