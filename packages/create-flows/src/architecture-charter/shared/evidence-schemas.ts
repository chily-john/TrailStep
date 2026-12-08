import { jsonSchema } from "@trailstep/authoring";

export interface ArchitectureObservationEvidence extends Record<string, unknown> {
  readonly path: string;
  readonly locator?: string;
  readonly note?: string;
}

export interface ArchitectureObservation extends Record<string, unknown> {
  readonly claim: string;
  readonly evidence: readonly ArchitectureObservationEvidence[];
  readonly consequence?: string;
}

const observationEvidenceSchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    locator: { type: "string", minLength: 1 },
    note: { type: "string", minLength: 1 },
  },
  required: ["path"],
  additionalProperties: false,
} as const;

export const observationSchema = {
  type: "object",
  properties: {
    claim: { type: "string", minLength: 1 },
    evidence: { type: "array", minItems: 1, items: observationEvidenceSchema },
    consequence: { type: "string", minLength: 1 },
  },
  required: ["claim", "evidence"],
  additionalProperties: false,
} as const;

/**
 * Intended future expansion, never a non-compliance or rework list. Every item
 * carries the repository evidence that makes the expectation credible.
 */
export interface ArchitectureFutureExpansionItem extends Record<string, unknown> {
  readonly claim: string;
  readonly evidence: readonly ArchitectureObservationEvidence[];
}

const futureExpansionItemSchema = {
  type: "object",
  properties: {
    claim: { type: "string", minLength: 1 },
    evidence: { type: "array", minItems: 1, items: observationEvidenceSchema },
  },
  required: ["claim", "evidence"],
  additionalProperties: false,
} as const;

export interface ArchitectureFutureExpansion extends Record<string, unknown> {
  readonly likelyChurn: readonly ArchitectureFutureExpansionItem[];
  readonly extensionPoints: readonly ArchitectureFutureExpansionItem[];
  readonly expansionRisks: readonly ArchitectureFutureExpansionItem[];
}

export const futureExpansionSchema = {
  type: "object",
  properties: {
    likelyChurn: { type: "array", items: futureExpansionItemSchema },
    extensionPoints: { type: "array", items: futureExpansionItemSchema },
    expansionRisks: { type: "array", items: futureExpansionItemSchema },
  },
  required: ["likelyChurn", "extensionPoints", "expansionRisks"],
  additionalProperties: false,
} as const;

/**
 * One subject the brownfield charter must account for. Cells are keyed by
 * closed identifiers (package name, manifest group, rule id, doc anchor,
 * durable artifact, source surface), never by free-text topic. `covered`
 * requires a `ref`; the deterministic merge downgrades a covered cell without
 * one to `unchecked`.
 */
export type CoverageStatus = "covered" | "unchecked" | "out-of-scope";

export interface CoverageCell extends Record<string, unknown> {
  readonly source: string;
  readonly subject: string;
  readonly status: CoverageStatus;
  readonly reason?: string;
  readonly ref?: string;
}

export const coverageCellSchema = {
  type: "object",
  properties: {
    source: { type: "string", minLength: 1 },
    subject: { type: "string", minLength: 1 },
    status: { type: "string", enum: ["covered", "unchecked", "out-of-scope"] },
    reason: { type: "string", minLength: 1 },
    ref: { type: "string", minLength: 1 },
  },
  required: ["source", "subject", "status"],
  additionalProperties: false,
} as const;

/** One candidate product question raised by the non-interactive recon pass. */
export interface ArchitectureCandidateQuestion extends Record<string, unknown> {
  readonly id: string;
  readonly text: string;
  readonly consequence: string;
  readonly blocksAcceptance: boolean;
  readonly answerability: "evidence" | "human";
  readonly evidenceGap?: string;
  readonly evidenceRefs?: readonly string[];
  readonly proposedResolution?: string;
  readonly resolutionBasis?: "evidence" | "inference";
}

const candidateQuestionSchema = {
  type: "object",
  properties: {
    id: { type: "string", pattern: "^ARCH-Q-[0-9]{3,}$" },
    text: { type: "string", minLength: 1 },
    consequence: { type: "string", minLength: 1 },
    blocksAcceptance: { type: "boolean" },
    answerability: { type: "string", enum: ["evidence", "human"] },
    evidenceGap: { type: "string", minLength: 1 },
    evidenceRefs: { type: "array", items: { type: "string", minLength: 1 } },
    proposedResolution: { type: "string", minLength: 1 },
    resolutionBasis: { type: "string", enum: ["evidence", "inference"] },
  },
  required: ["id", "text", "consequence", "blocksAcceptance", "answerability"],
  additionalProperties: false,
} as const;

/** Brownfield evidence pass that runs before any interactive discovery. */
export interface ArchitectureReconResult extends Record<string, unknown> {
  readonly observations: readonly ArchitectureObservation[];
  readonly questions: readonly ArchitectureCandidateQuestion[];
  readonly futureExpansion: ArchitectureFutureExpansion;
  /** Complete ledger when recon covers the sources; discovery may refine it. */
  readonly coverage?: readonly CoverageCell[];
}

export const architectureReconResult = jsonSchema<ArchitectureReconResult>({
  type: "object",
  properties: {
    observations: { type: "array", items: observationSchema },
    questions: { type: "array", items: candidateQuestionSchema },
    futureExpansion: futureExpansionSchema,
    coverage: { type: "array", items: coverageCellSchema },
  },
  required: ["observations", "questions", "futureExpansion"],
  additionalProperties: false,
});

/** Answer to one blocking, evidence-answerable recon question. */
export interface ArchitectureResearchResult extends Record<string, unknown> {
  readonly questionId: string;
  readonly proposedResolution: string;
  readonly resolutionBasis: "evidence" | "inference";
  readonly evidenceRefs: readonly string[];
  readonly rationale?: string;
}

export const architectureResearchResult = jsonSchema<ArchitectureResearchResult>({
  type: "object",
  properties: {
    questionId: { type: "string", pattern: "^ARCH-Q-[0-9]{3,}$" },
    proposedResolution: { type: "string", minLength: 1 },
    resolutionBasis: { type: "string", enum: ["evidence", "inference"] },
    evidenceRefs: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
    rationale: { type: "string", minLength: 1 },
  },
  required: ["questionId", "proposedResolution", "resolutionBasis", "evidenceRefs"],
  additionalProperties: false,
});

export interface ArchitectureResearchContradiction extends Record<string, unknown> {
  readonly questionId: string;
  readonly resolutions: readonly string[];
  readonly reason: string;
}

/**
 * Deterministic fan-in of research branches. Inference-based resolutions are
 * never folded in as fact: they become confirmation questions the interactive
 * session must put to the human, or the draft keeps them open.
 */
export interface ArchitectureCompiledResearch extends Record<string, unknown> {
  readonly resolutions: readonly ArchitectureResearchResult[];
  readonly contradictions: readonly ArchitectureResearchContradiction[];
  readonly unresolvedQuestions: readonly ArchitectureCandidateQuestion[];
  readonly confirmationQuestions: readonly ArchitectureCandidateQuestion[];
  readonly discoveryDecision: ArchitectureDiscoveryDecision;
}

export interface ArchitectureDiscoveryDecision extends Record<string, unknown> {
  readonly route: "run" | "skip";
  readonly reason: string;
}

export interface ArchitectureInferenceConfirmation extends Record<string, unknown> {
  readonly questionId: string;
  readonly status: "confirmed" | "corrected";
  readonly resolution: string;
  readonly note?: string;
}

export const inferenceConfirmationSchema = {
  type: "object",
  properties: {
    questionId: { type: "string", pattern: "^ARCH-Q-[0-9]{3,}$" },
    status: { type: "string", enum: ["confirmed", "corrected"] },
    resolution: { type: "string", minLength: 1 },
    note: { type: "string", minLength: 1 },
  },
  required: ["questionId", "status", "resolution"],
  additionalProperties: false,
} as const;
