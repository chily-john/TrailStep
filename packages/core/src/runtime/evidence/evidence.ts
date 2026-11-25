/**
 * Front door for the runtime evidence read path (A4a).
 *
 * The family is a read-only, bounded query surface split by query flow:
 * `list` (run listings), `inspect` (one run's evidence), `retrieve` (one
 * artifact/event excerpt), and `source-link` (stable source references).
 * Archive discovery and projection/redaction helpers are private siblings.
 *
 * It intentionally exposes no mutation seam: it uses `stat`, `readdir`,
 * bounded streams, and pure projections only. It never restores, removes,
 * appends to, pins, or recreates a run, and it does not create a
 * materialized index. Archived runs are discovered from their manifests in
 * this slice; payload decompression is deferred to the explicitly versioned
 * `EvidenceArchiveReader` seam implemented in A4b.
 */

export type {
  EvidenceArchiveReader,
  EvidenceQueryContext,
  EvidenceQueryLimits,
  EvidenceSourceRef,
  InspectRunEvidenceOptions,
  ListRunEvidenceOptions,
  ResolvedEvidenceSourceLink,
  ResolveSourceLinkOptions,
  RetrieveEvidenceOptions,
  RetrieveEvidenceResult,
  RunEvidenceInspection,
  RunEvidenceListResult,
} from "../../contracts/evidence/evidence.js";
export { inspectRunEvidence } from "./inspect/inspect.js";
export { listRunEvidence } from "./list/list.js";
export {
  createProviderEvidenceRegistry,
  type InvokeProviderEvidenceAdapterOptions,
  invokeProviderEvidenceAdapter,
} from "./provider/provider.js";
export { retrieveEvidence } from "./retrieve/retrieve.js";
export { resolveSourceLink } from "./source-link/source-link.js";
