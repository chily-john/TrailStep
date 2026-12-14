/**
 * Public surface of the repo-level package boundary policy (G9).
 *
 * G9 is the one strict rule that is not a per-tree `RuleFunction`: it reads
 * every tree package's `package.json` and source specifiers and runs once per
 * CLI invocation. The outer `rule-structure.ts` door re-exports this surface.
 */

export { PACKAGE_RULE_FIXTURES, packageFixtureFiles } from "./package-fixtures.js";
export { collectPackageInput } from "./package-model.js";
export type {
  PackageInfo,
  PackageInput,
  PackageRuleResult,
} from "./package-types.js";
export {
  evaluatePackageRule,
  runPackageRule,
  scopePackageDiagnostics,
} from "./rule-g9.js";
