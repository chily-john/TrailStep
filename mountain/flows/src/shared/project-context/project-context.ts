/**
 * Front door for shared project context.
 *
 * The folder is one capability: `evidence-coverage.ts` owns the shared
 * evidence-coverage shape/schema, and the nested one-way child folders own the
 * implementation details:
 * - `project-contracts/project-contracts.ts` owns the single snapshot resolver,
 *   persisted-state validator and working/read-only section renderers;
 * - `surface-contract/surface-contract.ts` owns the optional
 *   `.mountain/validation.json` schema, loader and renderer.
 *
 * Callers import this door (or a nested child's own front door for its types)
 * and never a sibling file.
 */

export {
  type EvidenceCoverage,
  type EvidenceCoverageDiagnostic,
  type EvidenceCoverageLevel,
  evidenceCoverageFromDigest,
  evidenceCoverageJsonSchema,
} from "./evidence-coverage.js";
export {
  type PersistedProjectContractState,
  PROJECT_CONTEXT_LIMITS,
  PROJECT_CONTRACT_FAILURE_CODES,
  type ProjectContractFailure,
  projectContractArchitectureAvailability,
  projectContractStateMissingFailure,
  resolveProjectContracts,
  validatePersistedProjectContractState,
} from "./project-contracts/project-contracts.js";
export {
  type SurfaceContractDocument,
  type SurfaceContractResolution,
  surfaceContractSection,
} from "./surface-contract/surface-contract.js";
