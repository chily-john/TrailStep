import { jsonSchema } from "@trailstep/authoring";

export type ArchitectureMode = "greenfield" | "brownfield";

export interface ArchitectureCharterInput extends Record<string, unknown> {
  readonly mode: ArchitectureMode;
  readonly projectName?: string;
  readonly context?: string;
}

export const architectureCharterInput = jsonSchema<ArchitectureCharterInput>({
  type: "object",
  properties: {
    mode: { type: "string", enum: ["greenfield", "brownfield"] },
    projectName: { type: "string" },
    context: { type: "string" },
  },
  required: ["mode"],
  additionalProperties: false,
});

import {
  type ArchitectureFutureExpansion,
  type ArchitectureInferenceConfirmation,
  type ArchitectureObservation,
  type CoverageCell,
  coverageCellSchema,
  futureExpansionSchema,
  inferenceConfirmationSchema,
  observationSchema,
} from "./evidence-schemas.js";

export type {
  ArchitectureCandidateQuestion,
  ArchitectureCompiledResearch,
  ArchitectureDiscoveryDecision,
  ArchitectureFutureExpansion,
  ArchitectureInferenceConfirmation,
  ArchitectureObservation,
  ArchitectureReconResult,
  ArchitectureResearchContradiction,
  ArchitectureResearchResult,
  CoverageCell,
  CoverageStatus,
} from "./evidence-schemas.js";
export { architectureReconResult, architectureResearchResult } from "./evidence-schemas.js";

export interface DraftOpenQuestion extends Record<string, unknown> {
  readonly id: string;
  readonly kind: "question" | "assumption";
  readonly text: string;
  readonly consequence: string;
  readonly blocksAcceptance: boolean;
  readonly relatedDecisionIds: readonly string[];
  readonly resolution?: string;
  /** Additive: the recon answerability classification, when known. */
  readonly answerability?: "evidence" | "human";
  /** Additive: why the repository cannot answer a human-only question. */
  readonly evidenceGap?: string;
  /** Additive: how a recorded resolution was reached. */
  readonly resolutionBasis?: "evidence" | "inference";
  /** Additive: repository evidence supporting a resolution. */
  readonly evidenceRefs?: readonly string[];
}

const draftOpenQuestionSchema = {
  type: "object",
  properties: {
    id: { type: "string", pattern: "^ARCH-Q-[0-9]{3,}$" },
    kind: { type: "string", enum: ["question", "assumption"] },
    text: { type: "string", minLength: 1 },
    consequence: { type: "string", minLength: 1 },
    blocksAcceptance: { type: "boolean" },
    relatedDecisionIds: { type: "array", items: { type: "string" } },
    resolution: { type: "string", minLength: 1 },
    // Additive: absent on proposals recorded before evidence-first discovery.
    answerability: { type: "string", enum: ["evidence", "human"] },
    evidenceGap: { type: "string", minLength: 1 },
    resolutionBasis: { type: "string", enum: ["evidence", "inference"] },
    evidenceRefs: { type: "array", items: { type: "string", minLength: 1 } },
  },
  required: ["id", "kind", "text", "consequence", "blocksAcceptance", "relatedDecisionIds"],
  additionalProperties: false,
} as const;

interface ArchitectureDecisionAlternative extends Record<string, unknown> {
  readonly alternative: string;
  readonly reason: string;
}

export interface ArchitectureDecisionProposal extends Record<string, unknown> {
  readonly id: string;
  readonly title: string;
  readonly origin: "user-product" | "architect-derived";
  readonly decision: string;
  readonly rationale: string;
  readonly rejectedAlternatives: readonly ArchitectureDecisionAlternative[];
  readonly implementationConsequences: readonly string[];
  readonly migrationConsequences: readonly string[];
  readonly evidence: readonly string[];
  readonly relatedGuarantees: readonly string[];
  /** Rule ids this decision depends on; semantics stay in the rule's home. */
  readonly ruleRefs?: readonly string[];
}

const architectureDecisionProposalSchema = {
  type: "object",
  properties: {
    id: { type: "string", pattern: "^ARCH-[0-9]{3,}$" },
    title: { type: "string", minLength: 1 },
    origin: { type: "string", enum: ["user-product", "architect-derived"] },
    decision: { type: "string", minLength: 1 },
    rationale: { type: "string", minLength: 1 },
    rejectedAlternatives: {
      type: "array",
      items: {
        type: "object",
        properties: {
          alternative: { type: "string", minLength: 1 },
          reason: { type: "string", minLength: 1 },
        },
        required: ["alternative", "reason"],
        additionalProperties: false,
      },
    },
    implementationConsequences: { type: "array", items: { type: "string", minLength: 1 } },
    migrationConsequences: { type: "array", items: { type: "string", minLength: 1 } },
    evidence: { type: "array", items: { type: "string", minLength: 1 } },
    relatedGuarantees: { type: "array", items: { type: "string", minLength: 1 } },
    // Additive: absent on proposals recorded before the coverage contract.
    ruleRefs: { type: "array", items: { type: "string", minLength: 1 } },
  },
  required: [
    "id",
    "title",
    "origin",
    "decision",
    "rationale",
    "rejectedAlternatives",
    "implementationConsequences",
    "migrationConsequences",
    "evidence",
    "relatedGuarantees",
  ],
  additionalProperties: false,
} as const;

interface ArchitectureBoundary extends Record<string, unknown> {
  readonly name: string;
  readonly ownership: string;
  readonly dependencyImplications: string;
  readonly relatedDecisionIds: readonly string[];
  /** Manifest group (or target group) names this boundary owns or splits. */
  readonly manifestGroups?: readonly string[];
}

const architectureBoundarySchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    ownership: { type: "string", minLength: 1 },
    dependencyImplications: { type: "string", minLength: 1 },
    relatedDecisionIds: { type: "array", items: { type: "string" } },
    // Additive: absent on proposals recorded before the coverage contract.
    manifestGroups: { type: "array", items: { type: "string", minLength: 1 } },
  },
  required: ["name", "ownership", "dependencyImplications", "relatedDecisionIds"],
  additionalProperties: false,
} as const;

/** One inventory aspect the charter must account for (charter P3-D). */
interface ArchitectureAspect extends Record<string, unknown> {
  readonly aspect: "durable-state" | "cross-cutting-rule" | "seam" | "prompt" | "gate";
  readonly name: string;
  readonly owner: string;
  readonly relatedDecisionIds: readonly string[];
  readonly note?: string;
}

const architectureAspectSchema = {
  type: "object",
  properties: {
    aspect: {
      type: "string",
      enum: ["durable-state", "cross-cutting-rule", "seam", "prompt", "gate"],
    },
    name: { type: "string", minLength: 1 },
    owner: { type: "string", minLength: 1 },
    relatedDecisionIds: { type: "array", items: { type: "string" } },
    note: { type: "string", minLength: 1 },
  },
  required: ["aspect", "name", "owner", "relatedDecisionIds"],
  additionalProperties: false,
} as const;

interface ArchitectureCharterSections extends Record<string, unknown> {
  readonly purpose: string;
  readonly nonGoals: readonly string[];
  readonly guarantees: readonly string[];
  readonly boundaries: readonly ArchitectureBoundary[];
  readonly determinismAndDurability: readonly string[];
  readonly variationAxes: readonly string[];
  readonly relatedDecisionIds: readonly string[];
  /** Additive: intended expansion, never a non-compliance or rework list. */
  readonly futureExpansion?: ArchitectureFutureExpansion;
  /** Additive and optional this cycle: the aspects the charter accounts for. */
  readonly aspects?: readonly ArchitectureAspect[];
}

const architectureCharterSectionsSchema = {
  type: "object",
  properties: {
    purpose: { type: "string", minLength: 1 },
    nonGoals: { type: "array", items: { type: "string", minLength: 1 } },
    guarantees: { type: "array", items: { type: "string", minLength: 1 } },
    boundaries: { type: "array", items: architectureBoundarySchema },
    determinismAndDurability: { type: "array", items: { type: "string", minLength: 1 } },
    variationAxes: { type: "array", items: { type: "string", minLength: 1 } },
    relatedDecisionIds: { type: "array", items: { type: "string" } },
    // Additive: absent on proposals recorded before evidence-first discovery.
    futureExpansion: futureExpansionSchema,
    // Additive and optional this cycle (owner decision O2 default).
    aspects: { type: "array", items: architectureAspectSchema },
  },
  required: [
    "purpose",
    "nonGoals",
    "guarantees",
    "boundaries",
    "determinismAndDurability",
    "variationAxes",
    "relatedDecisionIds",
  ],
  additionalProperties: false,
} as const;

export interface ArchitectureProposal extends Record<string, unknown> {
  readonly charter: ArchitectureCharterSections;
  readonly decisions: readonly ArchitectureDecisionProposal[];
  readonly openQuestions: readonly DraftOpenQuestion[];
}

const architectureProposalSchema = {
  type: "object",
  properties: {
    charter: architectureCharterSectionsSchema,
    decisions: { type: "array", items: architectureDecisionProposalSchema },
    openQuestions: { type: "array", items: draftOpenQuestionSchema },
  },
  required: ["charter", "decisions", "openQuestions"],
  additionalProperties: false,
} as const;

export interface DiscoveryResult extends Record<string, unknown> {
  readonly terminalRoute: "completed" | "aborted";
  readonly transcript: string;
  readonly observations: readonly ArchitectureObservation[];
  readonly openQuestions: readonly DraftOpenQuestion[];
  readonly abortReason?: string;
  /** Additive: absent on records captured before the human-turn contract. */
  readonly humanTurns?: number;
  /** Additive: absent on records captured before the coverage contract. */
  readonly coverage?: readonly CoverageCell[];
  /** Additive: human confirm/correct decisions on inference-based resolutions. */
  readonly confirmedInferences?: readonly ArchitectureInferenceConfirmation[];
}

export const discoveryResult = jsonSchema<DiscoveryResult>({
  type: "object",
  properties: {
    terminalRoute: { type: "string", enum: ["completed", "aborted"] },
    transcript: { type: "string", minLength: 1 },
    observations: { type: "array", items: observationSchema },
    openQuestions: { type: "array", items: draftOpenQuestionSchema },
    abortReason: { type: "string", minLength: 1 },
    // Additive: absent on records captured before the human-turn contract. A
    // present count is auditable evidence and is never 0 for a required step.
    humanTurns: { type: "integer", minimum: 1 },
    // Additive: absent on records captured before the coverage contract.
    coverage: { type: "array", items: coverageCellSchema },
    // Additive: absent on records captured before evidence-first discovery.
    confirmedInferences: { type: "array", items: inferenceConfirmationSchema },
  },
  required: ["terminalRoute", "transcript", "observations", "openQuestions"],
  additionalProperties: false,
});

type ArchitectureReviewFindingSeverity = "blocking" | "advisory";

type ArchitectureReviewFindingCategory =
  | "unsupported-evidence"
  | "hidden-assumption"
  | "unnecessary-content"
  | "missing-decision"
  | "poor-ownership"
  | "rule-duplication"
  | "coverage-gap"
  | "stale-telemetry"
  | "contract"
  | "other";

export interface ArchitectureReviewFinding extends Record<string, unknown> {
  readonly severity: ArchitectureReviewFindingSeverity;
  readonly category: ArchitectureReviewFindingCategory;
  readonly location: string;
  readonly finding: string;
  readonly requiredChange: string;
}

const architectureReviewFindingSchema = {
  type: "object",
  properties: {
    severity: { type: "string", enum: ["blocking", "advisory"] },
    category: {
      type: "string",
      enum: [
        "unsupported-evidence",
        "hidden-assumption",
        "unnecessary-content",
        "missing-decision",
        "poor-ownership",
        "rule-duplication",
        "coverage-gap",
        "stale-telemetry",
        "contract",
        "other",
      ],
    },
    location: { type: "string", minLength: 1 },
    finding: { type: "string", minLength: 1 },
    requiredChange: { type: "string", minLength: 1 },
  },
  required: ["severity", "category", "location", "finding", "requiredChange"],
  additionalProperties: false,
} as const;

type ArchitectureReviewVerificationStatus = "addressed" | "not-addressed" | "regressed";

interface ArchitectureReviewVerification extends Record<string, unknown> {
  readonly location: string;
  readonly status: ArchitectureReviewVerificationStatus;
  readonly note?: string;
}

const architectureReviewVerificationSchema = {
  type: "object",
  properties: {
    location: { type: "string", minLength: 1 },
    status: { type: "string", enum: ["addressed", "not-addressed", "regressed"] },
    note: { type: "string", minLength: 1 },
  },
  required: ["location", "status"],
  additionalProperties: false,
} as const;

export interface ArchitectureReviewResult extends Record<string, unknown> {
  readonly passed: boolean;
  readonly summary: string;
  readonly requiredImprovements: readonly ArchitectureReviewFinding[];
  readonly verification: readonly ArchitectureReviewVerification[];
}

export const architectureReviewResult = jsonSchema<ArchitectureReviewResult>({
  type: "object",
  properties: {
    passed: { type: "boolean" },
    summary: { type: "string", minLength: 1 },
    requiredImprovements: { type: "array", items: architectureReviewFindingSchema },
    verification: { type: "array", items: architectureReviewVerificationSchema },
  },
  required: ["passed", "summary", "requiredImprovements", "verification"],
  additionalProperties: false,
});

export interface ArchitectureRevisionResult extends Record<string, unknown> {
  readonly proposal: ArchitectureProposal;
  readonly needsUserInput: boolean;
  readonly blockingQuestionIds: readonly string[];
}

export const architectureRevisionResult = jsonSchema<ArchitectureRevisionResult>({
  type: "object",
  properties: {
    proposal: architectureProposalSchema,
    needsUserInput: { type: "boolean" },
    blockingQuestionIds: { type: "array", items: { type: "string" } },
  },
  required: ["proposal", "needsUserInput", "blockingQuestionIds"],
  additionalProperties: false,
});

export const architectureProposal = jsonSchema<ArchitectureProposal>(architectureProposalSchema);

export interface ArchitectureCheckpointAnswer extends Record<string, unknown> {
  readonly action: "accept" | "revise" | "abort";
  readonly notes?: string;
}

export const architectureCheckpointAnswer = jsonSchema<ArchitectureCheckpointAnswer>({
  type: "object",
  properties: {
    action: { type: "string", enum: ["accept", "revise", "abort"] },
    notes: { type: "string" },
  },
  required: ["action"],
  additionalProperties: false,
});

export interface ArchitectureCharterDecisionOutput extends Record<string, unknown> {
  readonly id: string;
  readonly path: string;
}

export interface ArchitectureCharterOutput extends Record<string, unknown> {
  readonly status: "accepted";
  readonly charterPath: string;
  readonly openQuestionsPath: string;
  readonly decisions: readonly ArchitectureCharterDecisionOutput[];
  readonly discoveryReportPath: string;
  readonly transcriptPath: string;
  readonly discoveryFollowUps: number;
  readonly reviewCycles: number;
  readonly humanRevisions: number;
  /** Present for accepted runs: where the artifact set was published into the target project. */
  readonly architecture?: ArchitectureCharterPublishedOutput;
  /** Additive: accepted-set coverage limits generated from structured run state. */
  readonly limits?: ArchitectureCharterLimitsOutput;
}

export interface ArchitectureCharterLimitsOutput extends Record<string, unknown> {
  readonly coveragePath?: string;
  readonly uncheckedPath?: string;
  readonly advisoriesPath?: string;
}

const architectureCharterLimitsOutputSchema = {
  type: "object",
  properties: {
    coveragePath: { type: "string" },
    uncheckedPath: { type: "string" },
    advisoriesPath: { type: "string" },
  },
  additionalProperties: false,
} as const;

export interface ArchitectureCharterPublishedOutput extends Record<string, unknown> {
  readonly directory: string;
  readonly indexPath: string;
  readonly charterPath: string;
  readonly openQuestionsPath: string;
  readonly decisions: readonly ArchitectureCharterDecisionOutput[];
  readonly created: readonly string[];
  readonly overwritten: readonly string[];
}

const architectureCharterPublishedOutputSchema = {
  type: "object",
  properties: {
    directory: { type: "string" },
    indexPath: { type: "string" },
    charterPath: { type: "string" },
    openQuestionsPath: { type: "string" },
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          path: { type: "string" },
        },
        required: ["id", "path"],
        additionalProperties: false,
      },
    },
    created: { type: "array", items: { type: "string" } },
    overwritten: { type: "array", items: { type: "string" } },
  },
  required: [
    "directory",
    "indexPath",
    "charterPath",
    "openQuestionsPath",
    "decisions",
    "created",
    "overwritten",
  ],
  additionalProperties: false,
} as const;

export const architectureCharterOutput = jsonSchema<ArchitectureCharterOutput>({
  type: "object",
  properties: {
    status: { type: "string", const: "accepted" },
    charterPath: { type: "string" },
    openQuestionsPath: { type: "string" },
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          path: { type: "string" },
        },
        required: ["id", "path"],
        additionalProperties: false,
      },
    },
    discoveryReportPath: { type: "string" },
    transcriptPath: { type: "string" },
    discoveryFollowUps: { type: "number" },
    reviewCycles: { type: "number" },
    humanRevisions: { type: "number" },
    // Additive: absent on runs accepted before the repository copy existed.
    architecture: architectureCharterPublishedOutputSchema,
    // Additive: absent on runs accepted before the coverage contract.
    limits: architectureCharterLimitsOutputSchema,
  },
  required: [
    "status",
    "charterPath",
    "openQuestionsPath",
    "decisions",
    "discoveryReportPath",
    "transcriptPath",
    "discoveryFollowUps",
    "reviewCycles",
    "humanRevisions",
  ],
  additionalProperties: false,
});
