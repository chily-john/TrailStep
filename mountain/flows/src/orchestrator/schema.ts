import { jsonSchema } from "@trailstep/authoring";
import {
  AGENT_CELL_PROFILES,
  type AgentCellOutput,
  type AgentCellProfile,
  type AgentCellProfileId,
} from "../shared/agent-cell/agent-cell.js";
import type { ResolvedVerificationContract } from "../shared/verification-contract/verification-contract.js";
import {
  buildOrchestratorEvidenceSummary,
  ORCHESTRATOR_EVIDENCE_STATE_KEY,
  type OrchestratorDecisionEvidenceSummary,
  type OrchestratorEvidenceStore,
  type OrchestratorGateRejectionEvidenceEntry,
  type OrchestratorVerifyEvidenceEntry,
  type OrchestratorWaiverEvidenceEntry,
} from "./evidence.js";

export const DEFAULT_ORCHESTRATOR_MAX_ACTIONS = 16;
export const MAX_ORCHESTRATOR_DISPATCH_TASKS = 8;
export const ORCHESTRATOR_HISTORY_LIMIT = 12;
export const ORCHESTRATOR_HISTORY_TEXT_LIMIT = 2_000;
export const ORCHESTRATOR_WAIT_ID = "owner-answer";

export const ORCHESTRATOR_FAILURE_CODES = {
  actionBudgetExhausted: "orchestrator_action_budget_exhausted",
  actionInvalid: "orchestrator_action_invalid",
  invalidMaxActions: "orchestrator_invalid_max_actions",
  invalidRequest: "orchestrator_invalid_request",
  ownerAnswerMissing: "orchestrator_owner_answer_missing",
  ownerWaiverAnswerInvalid: "orchestrator_owner_waiver_answer_invalid",
  verificationContractUnavailable: "orchestrator_verification_contract_unavailable",
  verifyReplayMissing: "orchestrator_verify_replay_missing",
} as const;

export const ORCHESTRATOR_STATE_KEYS = {
  architectureContext: "orchestrator.architectureContext",
  architectureRefs: "orchestrator.architectureRefs",
  verificationContract: "orchestrator.verificationContract",
  verificationSection: "orchestrator.verificationSection",
  validationContract: "orchestrator.validationContract",
  validationSection: "orchestrator.validationSection",
  evidence: ORCHESTRATOR_EVIDENCE_STATE_KEY,
} as const;

export interface OrchestratorInput extends Record<string, unknown> {
  /** The owner's full request or conversation, not a summary. */
  readonly request: string;
  readonly context?: string;
  readonly maxActions?: number;
}

export interface OrchestratorOutput extends Record<string, unknown> {
  readonly status: "completed" | "blocked";
  readonly summary: string;
  readonly result?: string;
  readonly actionsTaken: number;
  readonly dispatchRounds: number;
  readonly dispatchedCells: number;
}

export const orchestratorInputShape = jsonSchema<OrchestratorInput>({
  type: "object",
  properties: {
    request: {
      type: "string",
      description:
        "The owner's full request or conversation, not a summary. The conductor decides what to dispatch from this source text.",
    },
    context: {
      type: "string",
      description: "Optional supporting context supplied alongside the request.",
    },
    maxActions: {
      type: "integer",
      minimum: 1,
      default: DEFAULT_ORCHESTRATOR_MAX_ACTIONS,
      description:
        "Durable conductor action budget: a positive integer counting decisions/actions before the run fails with orchestrator_action_budget_exhausted. Defaults to 16.",
    },
  },
  required: ["request"],
  additionalProperties: false,
});

export const orchestratorOutputShape = jsonSchema<OrchestratorOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "blocked"] },
    summary: { type: "string" },
    result: { type: "string" },
    actionsTaken: { type: "number" },
    dispatchRounds: { type: "number" },
    dispatchedCells: { type: "number" },
  },
  required: ["status", "summary", "actionsTaken", "dispatchRounds", "dispatchedCells"],
  additionalProperties: false,
});

export interface OrchestratorDispatchTask extends Record<string, unknown> {
  readonly id: string;
  readonly profile: AgentCellProfileId;
  readonly task: string;
  readonly context?: string;
  readonly worktree?: boolean;
  readonly cwd?: string;
}

export interface OrchestratorDispatchAction extends Record<string, unknown> {
  readonly type: "dispatch";
  readonly tasks: readonly OrchestratorDispatchTask[];
}

export interface OrchestratorAskHumanAction extends Record<string, unknown> {
  readonly type: "ask_human";
  readonly question: string;
  readonly waiver?: boolean;
}

export interface OrchestratorVerifyAction extends Record<string, unknown> {
  readonly type: "verify";
  readonly keys: readonly string[];
  readonly cwd?: string;
}

export interface OrchestratorDoneAction extends Record<string, unknown> {
  readonly type: "done";
  readonly status: "completed" | "blocked";
  readonly summary: string;
  readonly result?: string;
}

export type OrchestratorAction =
  | OrchestratorDispatchAction
  | OrchestratorAskHumanAction
  | OrchestratorVerifyAction
  | OrchestratorDoneAction;

const dispatchTaskSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    profile: { type: "string", enum: Object.keys(AGENT_CELL_PROFILES) },
    task: { type: "string" },
    context: { type: "string" },
    worktree: { type: "boolean" },
    cwd: { type: "string" },
  },
  required: ["id", "profile", "task"],
  additionalProperties: false,
} as const;

export const orchestratorActionShape = jsonSchema<OrchestratorAction>({
  oneOf: [
    {
      type: "object",
      properties: {
        type: { const: "dispatch" },
        tasks: {
          type: "array",
          minItems: 1,
          items: dispatchTaskSchema,
        },
      },
      required: ["type", "tasks"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        type: { const: "ask_human" },
        question: { type: "string" },
        waiver: { type: "boolean" },
      },
      required: ["type", "question"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        type: { const: "verify" },
        keys: { type: "array", items: { type: "string" } },
        cwd: { type: "string" },
      },
      required: ["type", "keys"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        type: { const: "done" },
        status: { type: "string", enum: ["completed", "blocked"] },
        summary: { type: "string" },
        result: { type: "string" },
      },
      required: ["type", "status", "summary"],
      additionalProperties: false,
    },
  ],
});

export interface OrchestratorOwnerAnswer extends Record<string, unknown> {
  readonly answer: string;
}

export const orchestratorOwnerAnswerShape = jsonSchema<OrchestratorOwnerAnswer>({
  type: "object",
  properties: {
    answer: { type: "string" },
  },
  required: ["answer"],
  additionalProperties: false,
});

export interface OrchestratorWaiverAnswer extends Record<string, unknown> {
  readonly approve: boolean;
  readonly reason: string;
}

export const orchestratorWaiverAnswerShape = jsonSchema<OrchestratorWaiverAnswer>({
  type: "object",
  properties: {
    approve: { type: "boolean" },
    reason: { type: "string" },
  },
  required: ["approve", "reason"],
  additionalProperties: false,
});

export function orchestratorProfileCatalog(): readonly AgentCellProfile[] {
  return Object.values(AGENT_CELL_PROFILES);
}

export interface OrchestratorCellFailure extends Record<string, unknown> {
  readonly code?: string;
  readonly message: string;
}

/**
 * One dispatched cell's deterministic verdict in conductor history. Successful
 * output stays the single `AgentCellOutput` contract from the agent-cell door;
 * this record adds only the dispatch identity and an optional failure.
 */
export interface OrchestratorCellResult extends Record<string, unknown> {
  readonly taskId: string;
  readonly profile: AgentCellProfileId;
  readonly branchId: string;
  readonly outcome: "completed" | "blocked" | "cancelled" | "failed";
  readonly output?: AgentCellOutput;
  readonly failure?: OrchestratorCellFailure;
}

export interface OrchestratorActionHistoryEntry extends Record<string, unknown> {
  readonly kind: "action";
  readonly actionSequence: number;
  readonly action: OrchestratorAction;
}

export interface OrchestratorDispatchHistoryEntry extends Record<string, unknown> {
  readonly kind: "dispatch_result";
  readonly actionSequence: number;
  readonly dispatchSequence: number;
  readonly results: readonly OrchestratorCellResult[];
}

export type OrchestratorVerifyResultHistoryEntry = Omit<OrchestratorVerifyEvidenceEntry, "kind"> & {
  readonly kind: "verify_result";
};

export interface OrchestratorOwnerAnswerHistoryEntry extends Record<string, unknown> {
  readonly kind: "owner_answer";
  readonly actionSequence: number;
  readonly question: string;
  readonly answer: string;
}

export type OrchestratorWaiverAnswerHistoryEntry = Omit<OrchestratorWaiverEvidenceEntry, "kind"> & {
  readonly kind: "waiver_answer";
};

export type OrchestratorGateRejectionHistoryEntry = OrchestratorGateRejectionEvidenceEntry;

export type OrchestratorHistoryEntry =
  | OrchestratorActionHistoryEntry
  | OrchestratorDispatchHistoryEntry
  | OrchestratorVerifyResultHistoryEntry
  | OrchestratorOwnerAnswerHistoryEntry
  | OrchestratorWaiverAnswerHistoryEntry
  | OrchestratorGateRejectionHistoryEntry;

export interface OrchestratorDecisionInput extends Record<string, unknown> {
  readonly request: string;
  readonly context?: string;
  readonly architecture: string;
  readonly verification: string;
  readonly validation?: string;
  readonly verificationContract: ResolvedVerificationContract;
  readonly evidence: OrchestratorDecisionEvidenceSummary;
  readonly history: readonly OrchestratorHistoryEntry[];
  readonly actionsTaken: number;
  readonly maxActions: number;
  readonly remainingActions: number;
  readonly dispatchRounds: number;
  readonly dispatchedCells: number;
  readonly profiles: readonly AgentCellProfile[];
}

export interface OrchestratorRunConfig extends Record<string, unknown> {
  readonly request: string;
  readonly context?: string;
  readonly maxActions: number;
  readonly architecture: string;
  readonly verification: string;
  readonly validation?: string;
  readonly verificationContract: ResolvedVerificationContract;
}

export interface OrchestratorProgress extends Record<string, unknown> {
  readonly actionsTaken: number;
  readonly dispatchRounds: number;
  readonly dispatchedCells: number;
  readonly history: readonly OrchestratorHistoryEntry[];
}

export interface OrchestratorPreparedTask extends Record<string, unknown> {
  readonly id: string;
  readonly profile: AgentCellProfileId;
  readonly task: string;
  readonly context?: string;
  readonly worktree: boolean;
  readonly cwd?: string;
  readonly branchId: string;
  readonly worktreePath?: string;
  readonly worktreeBranch?: string;
}

export interface OrchestratorDispatchStepInput extends Record<string, unknown> {
  readonly run: OrchestratorRunConfig;
  readonly progress: OrchestratorProgress;
  readonly actionSequence: number;
  readonly dispatchSequence: number;
  readonly tasks: readonly OrchestratorPreparedTask[];
}

export interface OrchestratorAskHumanStepInput extends Record<string, unknown> {
  readonly run: OrchestratorRunConfig;
  readonly progress: OrchestratorProgress;
  readonly actionSequence: number;
  readonly question: string;
  readonly waiver?: boolean;
}

export interface OrchestratorVerifyStepInput extends Record<string, unknown> {
  readonly run: OrchestratorRunConfig;
  readonly progress: OrchestratorProgress;
  readonly actionSequence: number;
  readonly keys: readonly string[];
  readonly cwd: string;
}

export function buildOrchestratorDecisionInput(
  run: OrchestratorRunConfig,
  progress: OrchestratorProgress,
  evidenceStore: OrchestratorEvidenceStore,
): OrchestratorDecisionInput {
  return {
    request: run.request,
    ...(run.context === undefined ? {} : { context: run.context }),
    architecture: run.architecture,
    verification: run.verification,
    ...(run.validation === undefined ? {} : { validation: run.validation }),
    verificationContract: run.verificationContract,
    evidence: buildOrchestratorEvidenceSummary(evidenceStore, {
      beforeActionSequence: progress.actionsTaken + 1,
    }),
    history: progress.history,
    actionsTaken: progress.actionsTaken,
    maxActions: run.maxActions,
    remainingActions: Math.max(0, run.maxActions - progress.actionsTaken),
    dispatchRounds: progress.dispatchRounds,
    dispatchedCells: progress.dispatchedCells,
    profiles: orchestratorProfileCatalog(),
  };
}

export function clipOrchestratorText(
  value: string,
  limit = ORCHESTRATOR_HISTORY_TEXT_LIMIT,
): string {
  if (value.length <= limit) {
    return value;
  }
  return `${value.slice(0, limit)}…[truncated]`;
}

export function appendOrchestratorHistory(
  history: readonly OrchestratorHistoryEntry[],
  entry: OrchestratorHistoryEntry,
): readonly OrchestratorHistoryEntry[] {
  const next = [...history, entry];
  return next.length <= ORCHESTRATOR_HISTORY_LIMIT
    ? next
    : next.slice(next.length - ORCHESTRATOR_HISTORY_LIMIT);
}

export function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export interface NormalizedOrchestratorRun {
  readonly request: string;
  readonly context?: string;
  readonly maxActions: number;
}

export type OrchestratorInputNormalization =
  | { readonly ok: true; readonly run: NormalizedOrchestratorRun }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    };

export function normalizeOrchestratorInput(
  input: OrchestratorInput,
): OrchestratorInputNormalization {
  const request = nonEmptyText(input.request);
  if (request === undefined) {
    return {
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.invalidRequest,
        message:
          "orchestrator requires a non-empty `request` carrying the owner's full request or conversation, not a summary.",
        details: { received: input.request ?? null },
      },
    };
  }

  let maxActions = DEFAULT_ORCHESTRATOR_MAX_ACTIONS;
  if (input.maxActions !== undefined) {
    if (!Number.isInteger(input.maxActions) || input.maxActions < 1) {
      return {
        ok: false,
        failure: {
          code: ORCHESTRATOR_FAILURE_CODES.invalidMaxActions,
          message: `orchestrator maxActions must be a positive integer; received ${String(input.maxActions)}.`,
          details: { maxActions: input.maxActions },
        },
      };
    }
    maxActions = input.maxActions;
  }

  const context = nonEmptyText(input.context);
  return {
    ok: true,
    run: {
      request,
      ...(context === undefined ? {} : { context }),
      maxActions,
    },
  };
}
