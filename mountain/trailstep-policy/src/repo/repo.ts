/**
 * TrailStep policy-pack repo-shape module door. Owns the pure repo-shape
 * guards consumed by the policy rules; repository-package path lookup lives in
 * the sibling root facade.
 */
export {
  EXPORT_SURFACE_EXEMPTIONS,
  type PackageExportsShape,
  packageExportsViolations,
} from "./package-exports.js";
export {
  type PackageTsconfigShape,
  packageTsconfigViolations,
  sharedTsconfigViolations,
} from "./package-tsconfig.js";
export {
  runtimeRelativeSpecifiers,
  scriptAllowlistViolations,
} from "./preinstall-scripts.js";
export {
  type LintEntrypointShape,
  lintEntrypointViolations,
} from "./redundant-lint-entrypoint.js";
export {
  type TurboConfigShape,
  turboCacheInputViolations,
} from "./turbo-cache-inputs.js";
