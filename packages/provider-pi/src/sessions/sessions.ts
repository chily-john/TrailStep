/**
 * Front door for the Pi session-evidence capability.
 *
 * The five modules in this folder are one capability: discovering Pi CLI
 * session transcripts, reading them within a bounded budget, parsing the
 * persisted v2/v3 records, correlating a session to the run that produced it,
 * and aggregating its usage into provider evidence. `src/evidence.ts` and
 * `src/index.ts` import this module and never a sibling file.
 *
 * The list below is explicit on purpose: it is the folder's declared API, not
 * a convenience barrel, so a module that stops exporting a name breaks here
 * rather than silently disappearing from the capability surface.
 */

export {
  correlatePiSessions,
  type PiSessionAttribution,
  type PiSessionCorrelationResult,
} from "./correlation.js";
export {
  discoverPiSessions,
  type PiDiscoveredSession,
  type PiSessionDiscoveryLimits,
  type PiSessionDiscoveryResult,
} from "./discovery.js";
export {
  isPlainObject,
  isSafePiId,
  PI_SESSION_MAX_SUPPORTED_VERSION,
  PI_SESSION_MIN_SUPPORTED_VERSION,
  PI_SESSION_PROVIDER_ID,
  type PiSessionFormatVersion,
  type PiSessionHeader,
  type PiSessionHeaderParseResult,
  type PiSessionRecordParseResult,
  type PiSessionUsageRecord,
  type PiUsageFacet,
  parsePiSessionHeader,
  parsePiSessionRecord,
  piActivityId,
} from "./format.js";
export {
  createPiSessionReadBudget,
  type PiSessionFileRead,
  type PiSessionReadBudget,
  readPiSessionFile,
} from "./reader.js";
export {
  aggregatePiUsage,
  extractPiUsageDrafts,
  type PiUsageAggregationOptions,
  type PiUsageAggregationResult,
  type PiUsageDraft,
  type PiUsageExtractionResult,
} from "./usage.js";
