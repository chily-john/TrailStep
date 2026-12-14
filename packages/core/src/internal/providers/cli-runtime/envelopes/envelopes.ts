/**
 * Front door for provider CLI output-envelope extraction.
 *
 * Only the two extractors that outside importers take are surface.
 * `extractEnvelopeMetadata` (no caller outside this family),
 * `EnvelopeOptions` and `EnvelopeMetadataOptions` all belong to `envelope.ts`,
 * which declares them and is where `envelope.test.ts` imports them from, so a
 * re-export here would be a second path nothing takes.
 */
export { extractEnvelopeOutput, extractEnvelopeText } from "./envelope.js";
