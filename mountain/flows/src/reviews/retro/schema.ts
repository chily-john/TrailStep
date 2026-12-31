import { jsonSchema } from "@trailstep/authoring";
import {
  AGENT_CELL_ARTIFACT_MEDIA_TYPE_MAX_LENGTH,
  AGENT_CELL_ARTIFACT_NAME_MAX_LENGTH,
  AGENT_CELL_ARTIFACT_PATH_MAX_LENGTH,
  type AgentCellArtifact,
  agentCellArtifactJsonSchema,
} from "../../shared/agent-cell/agent-cell.js";
import {
  type EvidenceCoverage,
  evidenceCoverageJsonSchema,
  type OptionalContextAvailability,
} from "../../shared/project-context/project-context.js";
import {
  type OptionalProjectFlowStore,
  type ProjectFlowStoreAvailability,
  REVIEW_WORKFLOW_STATUSES,
  type ReviewWorkflowStatus,
} from "../reviews.js";

export const RETRO_OBSERVATION_CATEGORIES = [
  "workflow",
  "prompt",
  "process",
  "evidence",
  "generalization",
] as const;

export type RetroObservationCategory = (typeof RETRO_OBSERVATION_CATEGORIES)[number];

export const RETRO_PROPOSAL_KINDS = [
  "workflow-refinement",
  "prompt-refinement",
  "open-issue",
  "promotion",
  "process-change",
] as const;

export type RetroProposalKind = (typeof RETRO_PROPOSAL_KINDS)[number];

export const RETRO_LIMITS = {
  maxSummaryLength: 2_000,
  maxObservations: 20,
  maxProposals: 20,
  maxStatementLength: 500,
  maxRationaleLength: 1_000,
  maxTargetLength: 500,
  maxEvidenceRunIds: 10,
  maxEvidenceRunIdLength: 200,
  maxWorkflowIdLength: 200,
  maxFocusLength: 2_000,
  maxScopeLength: 4_000,
  maxSinceLength: 40,
  minLimit: 1,
  maxLimit: 50,
  defaultLimit: 20,
  maxEvidenceDigestLength: 12_000,
  maxArtifacts: 10,
  maxArtifactNameLength: AGENT_CELL_ARTIFACT_NAME_MAX_LENGTH,
  maxArtifactPathLength: AGENT_CELL_ARTIFACT_PATH_MAX_LENGTH,
  maxArtifactMediaTypeLength: AGENT_CELL_ARTIFACT_MEDIA_TYPE_MAX_LENGTH,
} as const;

const ISO_TIMESTAMP_PATTERN =
  "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+-]\\d{2}:\\d{2})$";

export const RETRO_FAILURE_CODES = {
  invalidInput: "retro_invalid_input",
  stateMissing: "retro_state_missing",
  stateInvalid: "retro_state_invalid",
} as const;

export const RETRO_STATE_KEYS = {
  prepared: "retro.prepared",
} as const;

export interface RetroInput extends Record<string, unknown> {
  readonly since?: string;
  readonly limit?: number;
  readonly workflowId?: string;
  readonly focus?: string;
  readonly scope?: string;
}

export interface NormalizedRetroInput extends Record<string, unknown> {
  readonly since?: string;
  readonly limit: number;
  readonly workflowId?: string;
  readonly focus?: string;
  readonly scope?: string;
}

export const retroInput = jsonSchema<RetroInput>({
  type: "object",
  properties: {
    since: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxSinceLength,
      pattern: ISO_TIMESTAMP_PATTERN,
      description: "Optional ISO 8601 timestamp lower bound for the bounded evidence query.",
    },
    limit: {
      type: "integer",
      minimum: RETRO_LIMITS.minLimit,
      maximum: RETRO_LIMITS.maxLimit,
      default: RETRO_LIMITS.defaultLimit,
      description:
        "Optional maximum number of evidence entries to return (1 through 50; default 20).",
    },
    workflowId: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxWorkflowIdLength,
      pattern: "\\S",
      description: "Optional workflow id filter for the bounded evidence query.",
    },
    focus: {
      type: "string",
      maxLength: RETRO_LIMITS.maxFocusLength,
      description: "Optional bounded focus for the retrospective analysis.",
    },
    scope: {
      type: "string",
      maxLength: RETRO_LIMITS.maxScopeLength,
      description: "Optional bounded scope for the retrospective analysis.",
    },
  },
  additionalProperties: false,
});

const evidenceRunIdsJsonSchema = {
  type: "array",
  maxItems: RETRO_LIMITS.maxEvidenceRunIds,
  items: {
    type: "string",
    minLength: 1,
    maxLength: RETRO_LIMITS.maxEvidenceRunIdLength,
    pattern: "\\S",
  },
} as const;

const retroObservationJsonSchema = {
  type: "object",
  properties: {
    statement: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxStatementLength,
      pattern: "\\S",
    },
    category: { type: "string", enum: [...RETRO_OBSERVATION_CATEGORIES] },
    evidenceRunIds: evidenceRunIdsJsonSchema,
  },
  required: ["statement", "evidenceRunIds"],
  additionalProperties: false,
} as const;

const retroProposalJsonSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: [...RETRO_PROPOSAL_KINDS] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxStatementLength,
      pattern: "\\S",
    },
    rationale: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxRationaleLength,
      pattern: "\\S",
    },
    target: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxTargetLength,
      pattern: "\\S",
    },
    evidenceRunIds: evidenceRunIdsJsonSchema,
  },
  required: ["kind", "summary", "rationale", "evidenceRunIds"],
  additionalProperties: false,
} as const;

export interface RetroObservation extends Record<string, unknown> {
  readonly statement: string;
  readonly category?: RetroObservationCategory;
  readonly evidenceRunIds: readonly string[];
}

export interface RetroProposal extends Record<string, unknown> {
  readonly kind: RetroProposalKind;
  readonly summary: string;
  readonly rationale: string;
  readonly target?: string;
  readonly evidenceRunIds: readonly string[];
}

export interface RetroAnalysis extends Record<string, unknown> {
  readonly status: ReviewWorkflowStatus;
  readonly summary: string;
  readonly observations: readonly RetroObservation[];
  readonly proposals: readonly RetroProposal[];
  readonly artifacts?: readonly AgentCellArtifact[];
}

export const retroAnalysisShape = jsonSchema<RetroAnalysis>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...REVIEW_WORKFLOW_STATUSES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxSummaryLength,
    },
    observations: {
      type: "array",
      maxItems: RETRO_LIMITS.maxObservations,
      items: retroObservationJsonSchema,
    },
    proposals: {
      type: "array",
      maxItems: RETRO_LIMITS.maxProposals,
      items: retroProposalJsonSchema,
    },
    artifacts: {
      type: "array",
      maxItems: RETRO_LIMITS.maxArtifacts,
      items: agentCellArtifactJsonSchema,
    },
  },
  required: ["status", "summary", "observations", "proposals"],
  additionalProperties: false,
});

export interface RetroOutput extends Record<string, unknown> {
  readonly status: ReviewWorkflowStatus;
  readonly summary: string;
  readonly observations: readonly RetroObservation[];
  readonly proposals: readonly RetroProposal[];
  readonly evidenceCoverage: EvidenceCoverage;
  readonly projectFlowStore?: ProjectFlowStoreAvailability;
  readonly artifacts?: readonly AgentCellArtifact[];
}

export const retroOutput = jsonSchema<RetroOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: [...REVIEW_WORKFLOW_STATUSES] },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: RETRO_LIMITS.maxSummaryLength,
    },
    observations: {
      type: "array",
      maxItems: RETRO_LIMITS.maxObservations,
      items: retroObservationJsonSchema,
    },
    proposals: {
      type: "array",
      maxItems: RETRO_LIMITS.maxProposals,
      items: retroProposalJsonSchema,
    },
    evidenceCoverage: evidenceCoverageJsonSchema,
    projectFlowStore: { type: "string", enum: ["present", "absent"] },
    artifacts: {
      type: "array",
      maxItems: RETRO_LIMITS.maxArtifacts,
      items: agentCellArtifactJsonSchema,
    },
  },
  required: ["status", "summary", "observations", "proposals", "evidenceCoverage"],
  additionalProperties: false,
});

export interface RetroOptionalContextPreparation extends Record<string, unknown> {
  readonly architectureAvailability: OptionalContextAvailability;
  readonly architectureSection?: string;
  readonly verificationAvailability: OptionalContextAvailability;
  readonly verificationSection: string;
}

export interface RetroEvidencePreparation extends Record<string, unknown> {
  readonly digest: string;
  readonly coverage: EvidenceCoverage;
}

export interface RetroPromptInput extends Record<string, unknown> {
  readonly input: NormalizedRetroInput;
  readonly optionalContext: RetroOptionalContextPreparation;
  readonly evidence: RetroEvidencePreparation;
  readonly projectFlows: OptionalProjectFlowStore;
}
