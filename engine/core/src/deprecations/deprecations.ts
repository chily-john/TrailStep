/**
 * Front door for the deprecation policy family: the checked-in manifest, the
 * as-of query, and the entry shapes it parses.
 *
 * `deprecations` is a leaf policy artifact (rank "—"): it may import rank 0 and
 * is imported by nobody outside this folder except the package surface.
 */
export {
  deprecationManifest,
  type FindDeprecationsAsOfQuery,
  findDeprecationsAsOf,
} from "./deprecation-manifest.js";
export type {
  DeprecationEntry,
  DeprecationManifest,
  DeprecationStatus,
  DeprecationTargetPackage,
} from "./deprecations.types.js";
