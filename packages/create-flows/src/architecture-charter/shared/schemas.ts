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

const observationSchema = {
  type: "object",
  properties: {
    claim: { type: "string", minLength: 1 },
    evidence: { type: "array", minItems: 1, items: observationEvidenceSchema },
    consequence: { type: "string", minLength: 1 },
  },
  required: ["claim", "evidence"],
  additionalProperties: false,
} as const;

export interface DraftOpenQuestion extends Record<string, unknown> {
  readonly id: string;
  readonly kind: "question" | "assumption";
  readonly text: string;
  readonly consequence: string;
  readonly blocksAcceptance: boolean;
  readonly relatedDecisionIds: readonly string[];
  readonly resolution?: string;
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
  },
  required: ["id", "kind", "text", "consequence", "blocksAcceptance", "relatedDecisionIds"],
  additionalProperties: false,
} as const;

export interface ArchitectureDecisionAlternative extends Record<string, unknown> {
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

export interface ArchitectureBoundary extends Record<string, unknown> {
  readonly name: string;
  readonly ownership: string;
  readonly dependencyImplications: string;
  readonly relatedDecisionIds: readonly string[];
}

const architectureBoundarySchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    ownership: { type: "string", minLength: 1 },
    dependencyImplications: { type: "string", minLength: 1 },
    relatedDecisionIds: { type: "array", items: { type: "string" } },
  },
  required: ["name", "ownership", "dependencyImplications", "relatedDecisionIds"],
  additionalProperties: false,
} as const;

export interface ArchitectureCharterSections extends Record<string, unknown> {
  readonly purpose: string;
  readonly nonGoals: readonly string[];
  readonly guarantees: readonly string[];
  readonly boundaries: readonly ArchitectureBoundary[];
  readonly determinismAndDurability: readonly string[];
  readonly variationAxes: readonly string[];
  readonly relatedDecisionIds: readonly string[];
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
}

export const discoveryResult = jsonSchema<DiscoveryResult>({
  type: "object",
  properties: {
    terminalRoute: { type: "string", enum: ["completed", "aborted"] },
    transcript: { type: "string", minLength: 1 },
    observations: { type: "array", items: observationSchema },
    openQuestions: { type: "array", items: draftOpenQuestionSchema },
    abortReason: { type: "string", minLength: 1 },
  },
  required: ["terminalRoute", "transcript", "observations", "openQuestions"],
  additionalProperties: false,
});

export type ArchitectureReviewFindingSeverity = "blocking" | "advisory";

export type ArchitectureReviewFindingCategory =
  | "unsupported-evidence"
  | "hidden-assumption"
  | "unnecessary-content"
  | "missing-decision"
  | "poor-ownership"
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

export type ArchitectureReviewVerificationStatus = "addressed" | "not-addressed" | "regressed";

export interface ArchitectureReviewVerification extends Record<string, unknown> {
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
}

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
