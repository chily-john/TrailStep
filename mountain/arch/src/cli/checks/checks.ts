/** Public surface of the CLI's checks band: contracts, report/check/verdict modes, scope, SARIF and contract helpers. */
export type {
  ArtifactWriters,
  CliDeps,
  CliFormat,
  CliIo,
  CliMode,
  CliOptions,
  GitResult,
  GitRunner,
  RatchetPolicy,
} from "./contract.js";
export { displayPath } from "./contract.js";
export {
  type ArchReport,
  type ArchReportPaths,
  DEFAULT_SCORECARD_PATH,
  renderReport,
  runArchReport,
  type TreeReport,
  treeFindings,
  writeScorecard,
} from "./report.js";
export { runCheckMode, runReportMode } from "./run-modes.js";
export { renderSarif, renderSarifGroups, type SarifGroup, sarifLevel } from "./sarif.js";
export {
  hasStrictViolations,
  type ScopeOptions,
  scopeDiagnosticsToTouched,
} from "./scope.js";
export {
  type CheckDiagnosticsVerdict,
  changedVerdict,
  renderCheckDiagnostics,
} from "./verdicts.js";
