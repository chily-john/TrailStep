/** Public surface of the dead-code lane. */
export {
  type AllowlistEntry,
  type AllowlistProblem,
  type AllowlistSurface,
  dayNumber,
  type ParsedAllowlist,
  parseAllowlist,
  todayIso,
} from "./allowlist.js";
export { buildBacklog, type DeadCodeBacklog } from "./backlog.js";
export { type DeadCodeEvaluation, evaluateDeadCode, type SurfaceFinding } from "./gate.js";
export {
  KNIP_CONFIG_PATH,
  type KnipConfigReview,
  type KnipConfigReviewEntry,
  reviewKnipConfig,
} from "./knip-config.js";
export {
  type DeadCodeFinding,
  type KnipFindings,
  type OtherFinding,
  readKnipReport,
} from "./knip-report.js";
export {
  createNodeNextResolver,
  discoverWorkspacePackages,
  type SurfaceIo,
} from "./public-surface/discovery/discovery.js";
export {
  buildRequiredByRuleMatcher,
  classifyFindings,
  DEFAULT_SURFACE_CONSUMERS,
  measureDeclaredPublicSurface,
  measureTestConsumedSurface,
  type RequiredByRuleMatcher,
  type SurfaceConsumers,
  type SurfaceSupplement,
  type TestConsumedSurface,
} from "./public-surface/public-surface.js";
export type {
  DeadCodeCliOptions,
  DeadCodeIo,
  DeadCodePolicyConfig,
  KnipRun,
  KnipRunner,
} from "./run.js";
export { runDeadCodeCli } from "./run.js";
