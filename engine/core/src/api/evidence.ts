/**
 * Public surface for the evidence owner.
 *
 * Re-exports only: the evidence public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */

export type { InvokeProviderEvidenceAdapterOptions } from "../internal/evidence/evidence.js";
export {
  createProviderEvidenceRegistry,
  inspectRunEvidence,
  invokeProviderEvidenceAdapter,
  listRunEvidence,
  resolveSourceLink,
  retrieveEvidence,
} from "../internal/evidence/evidence.js";
