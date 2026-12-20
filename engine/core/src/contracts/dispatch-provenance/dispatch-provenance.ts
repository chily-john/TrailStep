/**
 * Front door for the `dispatch-provenance` contract family.
 *
 * The folder exports a runtime const (`DISPATCH_PROVENANCE_SCHEMA_VERSION`), so
 * this is a value family and its door is `<folder>.ts`. Outside importers use
 * this door; private siblings inside the folder import each other directly.
 */

export type {
  DispatchProvenance,
  DispatchProvenanceContext,
  DispatchProvenanceLayer,
} from "./dispatch-provenance.types.js";
export { DISPATCH_PROVENANCE_SCHEMA_VERSION } from "./dispatch-provenance.types.js";
