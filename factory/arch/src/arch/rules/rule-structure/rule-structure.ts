/**
 * Public surface of the structure rules: shared private helpers (G4), folder
 * width (G5), reach-ins that bypass a front door (G8), and the repo-level
 * package boundary policy (G9). G9 is not a per-tree `RuleFunction`; its model
 * lives here because it is a structural rule over package manifests and source
 * specifiers, but the CLI invokes it once for the whole workspace.
 */

export {
  collectPackageInput,
  evaluatePackageRule,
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
} from "./package/package.js";
export {
  g4NcaViolations,
  isG4ReachIn,
  isG4ScopeFolder,
  ncaCandidateCount,
} from "./rule-g4.js";
export {
  type FolderWidth,
  folderClassLabel,
  folderWidthGate,
  g5FolderWidth,
  measureFolderWidths,
} from "./rule-g5.js";
export { g8ReachIns } from "./rule-g8.js";
