/**
 * Front door for optional project context.
 *
 * The folder is one capability: `load.ts` owns the bounded optional loader for
 * `.mountain/` architecture and verification data, `render.ts` owns prompt
 * section rendering, `evidence-coverage.ts` owns the shared evidence-coverage
 * output shape/schema, and `project-context.types.ts` owns the shared types and
 * bounds. Callers import this door and never a sibling file.
 */

export {
  type EvidenceCoverage,
  type EvidenceCoverageDiagnostic,
  type EvidenceCoverageLevel,
  evidenceCoverageFromDigest,
  evidenceCoverageJsonSchema,
} from "./evidence-coverage.js";
export {
  type LoadOptionalProjectContextOptions,
  loadOptionalProjectContext,
} from "./load.js";
export type {
  OptionalArchitectureContext,
  OptionalContextAvailability,
  OptionalProjectContext,
  OptionalVerificationContext,
} from "./project-context.types.js";
export { PROJECT_CONTEXT_LIMITS } from "./project-context.types.js";
