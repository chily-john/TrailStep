import type { ResolvedVerificationContract } from "../verification-contract/verification-contract.js";

/** How much of the optional project context was available for a review/retro prompt. */
export type OptionalContextAvailability = "present" | "absent" | "degraded";

/** Optional `.mountain/` architecture context rendered for a review/retro prompt. */
export interface OptionalArchitectureContext extends Record<string, unknown> {
  readonly availability: OptionalContextAvailability;
  readonly section?: string;
  readonly notes?: readonly string[];
}

/** Optional project verification contract rendered for a review/retro prompt. */
export interface OptionalVerificationContext extends Record<string, unknown> {
  readonly availability: OptionalContextAvailability;
  readonly contract?: ResolvedVerificationContract;
  readonly section: string;
  readonly notes?: readonly string[];
}

/** One JSON-serializable optional context load result; never fails closed. */
export interface OptionalProjectContext extends Record<string, unknown> {
  readonly architecture: OptionalArchitectureContext;
  readonly verification: OptionalVerificationContext;
}

/** Bounded reads for the optional architecture context published under `.mountain/`. */
export const PROJECT_CONTEXT_LIMITS = {
  /** Maximum characters read from one published architecture document. */
  maxDocumentCharacters: 12_000,
  /** Maximum combined characters of published architecture documents included in a prompt. */
  maxTotalCharacters: 32_000,
  /** Maximum decision documents included from `.mountain/decisions/`. */
  maxDecisionFiles: 20,
  /** Maximum bounded notes attached to one optional context result. */
  maxNotes: 8,
  /** Maximum characters kept in one bounded note. */
  maxNoteLength: 300,
  /** Maximum rendered architecture section characters persisted for replay. */
  maxArchitectureSectionLength: 40_000,
  /** Maximum rendered verification section characters persisted for replay. */
  maxVerificationSectionLength: 12_000,
} as const;
