/**
 * Public surface for the deprecations owner.
 *
 * Re-exports only: the deprecations public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */
export type {
  DeprecationEntry,
  DeprecationManifest,
  DeprecationStatus,
  DeprecationTargetPackage,
  FindDeprecationsAsOfQuery,
} from "../deprecations/deprecations.js";
export {
  deprecationManifest,
  findDeprecationsAsOf,
} from "../deprecations/deprecations.js";
