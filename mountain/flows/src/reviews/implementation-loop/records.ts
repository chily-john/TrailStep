import { globalState, state } from "@trailstep/authoring";
import {
  type AgentCellFinding,
  isValidAgentCellChecks,
  isValidAgentCellFindings,
} from "../../shared/agent-cell/agent-cell.js";
import type { ValidationExecutionResult } from "../../validation/validation.js";
import {
  boundSummary,
  normalizeChangedFiles,
  normalizeImplementResult,
  normalizeReviewResult,
  normalizeValidationFindings,
  validatePersistedImplementationLoopPrepared,
} from "./normalize.js";
import {
  IMPLEMENTATION_LOOP_FAILURE_CODES,
  IMPLEMENTATION_LOOP_LIMITS,
  IMPLEMENTATION_LOOP_STATE_KEYS,
  type ImplementationLoopPrepared,
  type ImplementationLoopReviewResult,
  type LoopDoneInput,
} from "./schema.js";

export type PreparedRead =
  | { readonly ok: true; readonly prepared: ImplementationLoopPrepared }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    };

export async function readPrepared(): Promise<PreparedRead> {
  const persisted = await globalState.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.prepared);
  if (persisted === undefined) {
    return {
      ok: false,
      failure: {
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.stateMissing,
        message:
          "Step prepare-loop is replaying a completed run, but its persisted prepared context is missing. Start a fresh run so prepare-loop can rebuild the context.",
        details: { stepId: "prepare-loop", missingKey: IMPLEMENTATION_LOOP_STATE_KEYS.prepared },
      },
    };
  }
  const validated = validatePersistedImplementationLoopPrepared(persisted);
  if (!validated.ok || validated.value === undefined) {
    return {
      ok: false,
      failure: {
        code: IMPLEMENTATION_LOOP_FAILURE_CODES.stateInvalid,
        message: `Step prepare-loop has a corrupt persisted prepared context (${validated.reason ?? "invalid"}). Start a fresh run so prepare-loop can rebuild the context.`,
        details: { stepId: "prepare-loop", reason: validated.reason },
      },
    };
  }
  return { ok: true, prepared: validated.value };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidationExecutionResult(value: unknown): value is ValidationExecutionResult {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isValidAgentCellChecks(value.checks) &&
    value.checks.every((check) => check.provenance === "runner") &&
    isValidAgentCellFindings(value.findings) &&
    Array.isArray(value.commands) &&
    Array.isArray(value.artifacts)
  );
}

export async function readLatestValidationResult(
  maxRound: number,
): Promise<ValidationExecutionResult | undefined> {
  for (let round = maxRound; round >= 1; round -= 1) {
    const persisted = await globalState.get<unknown>(
      IMPLEMENTATION_LOOP_STATE_KEYS.validation(round),
    );
    if (isValidationExecutionResult(persisted)) {
      return persisted;
    }
  }
  return undefined;
}

export async function readLatestReview(
  maxRound: number,
): Promise<ImplementationLoopReviewResult | undefined> {
  for (let round = maxRound; round >= 1; round -= 1) {
    const persisted = await state.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.review(round));
    const normalized = normalizeReviewResult(persisted);
    if (normalized !== undefined) {
      return normalized;
    }
  }
  return undefined;
}

export async function aggregateChangedFiles(
  planAttempt: number,
  fixAttemptsUsed: number,
): Promise<readonly string[]> {
  const values: string[] = [];
  const implement = normalizeImplementResult(
    await globalState.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.implement(planAttempt)),
  );
  values.push(...(implement?.changedFiles ?? []));
  for (let attempt = 1; attempt <= fixAttemptsUsed; attempt += 1) {
    const fix = normalizeImplementResult(
      await globalState.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.fix(attempt)),
    );
    values.push(...(fix?.changedFiles ?? []));
  }
  return normalizeChangedFiles(values);
}

export async function aggregateFindings(
  input: LoopDoneInput,
): Promise<readonly AgentCellFinding[]> {
  const collected: AgentCellFinding[] = [...(input.blockers ?? [])];
  for (let attempt = 1; attempt <= input.planAttempt; attempt += 1) {
    const planReview = normalizeReviewResult(
      await globalState.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.planReview(attempt)),
    );
    collected.push(...(planReview?.findings ?? []));
  }
  for (let round = 1; round <= input.validationRound; round += 1) {
    const validation = await globalState.get<unknown>(
      IMPLEMENTATION_LOOP_STATE_KEYS.validation(round),
    );
    if (isValidationExecutionResult(validation)) {
      collected.push(...normalizeValidationFindings(validation.findings));
    }
    const review = normalizeReviewResult(
      await state.get<unknown>(IMPLEMENTATION_LOOP_STATE_KEYS.review(round)),
    );
    collected.push(...(review?.findings ?? []));
  }

  const deduped: AgentCellFinding[] = [];
  const seen = new Set<string>();
  for (const finding of collected) {
    const key = JSON.stringify([
      finding.severity,
      finding.summary,
      finding.file ?? "",
      finding.requiredFix ?? "",
    ]);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(finding);
    if (deduped.length >= IMPLEMENTATION_LOOP_LIMITS.maxFindings) {
      break;
    }
  }

  if (input.status === "completed") {
    return deduped.filter((finding) => finding.severity !== "blocking");
  }
  if (!deduped.some((finding) => finding.severity === "blocking")) {
    const reason = boundSummary(
      input.reason ??
        input.summary ??
        "Implementation loop finished blocked without a recorded blocking finding.",
    );
    deduped.unshift({ severity: "blocking", summary: reason });
    return deduped.slice(0, IMPLEMENTATION_LOOP_LIMITS.maxFindings);
  }
  return deduped;
}
