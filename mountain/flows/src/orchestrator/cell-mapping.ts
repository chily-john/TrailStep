import {
  type AgentCellArtifact,
  type AgentCellInput,
  type AgentCellOutput,
  MAX_AGENT_CELL_CHECKS,
  MAX_AGENT_CELL_FINDINGS,
  normalizeAgentCellChecks,
  normalizeAgentCellFindings,
  normalizeAgentCellInput,
} from "../shared/agent-cell/agent-cell.js";
import {
  clipEvidenceText,
  EVIDENCE_TEXT_LIMIT,
  type OrchestratorDispatchEvidenceEntry,
  type OrchestratorDoneGateVerdict,
  type OrchestratorEvidenceCellResult,
  type OrchestratorGateRejectionEvidenceEntry,
  orderUniqueGateReasons,
} from "./evidence.js";
import {
  clipOrchestratorText,
  ORCHESTRATOR_FAILURE_CODES,
  type OrchestratorAction,
  type OrchestratorCellResult,
  type OrchestratorDispatchTask,
  type OrchestratorOutput,
  type OrchestratorPreparedTask,
  type OrchestratorRunConfig,
} from "./schema.js";

export function prepareDispatchTasks(
  tasks: readonly OrchestratorDispatchTask[],
  dispatchSequence: number,
  runId: string,
): readonly OrchestratorPreparedTask[] {
  // Deterministic identities carry the durable run id, not the requested
  // runName: reusing a requested name creates a distinct run directory (for
  // example `<name>-2`) whose branch/worktree identity must not collide.
  const safeRunId = sanitizeRefSegment(runId, "run");
  return tasks.map((task, index) => {
    const slug = `${index + 1}-${sanitizeRefSegment(task.id, "task")}`;
    const worktree = task.worktree === true;
    return {
      id: task.id,
      profile: task.profile,
      task: task.task,
      ...(task.context === undefined ? {} : { context: task.context }),
      ...(task.cwd === undefined ? {} : { cwd: task.cwd }),
      worktree,
      branchId: `orchestrator-${safeRunId}-dispatch-${dispatchSequence}-${slug}`,
      ...(worktree
        ? {
            worktreePath: `.trailstep/worktrees/${safeRunId}/dispatch-${dispatchSequence}/${slug}`,
            worktreeBranch: `trailstep/orchestrator/${safeRunId}/dispatch-${dispatchSequence}/${slug}`,
          }
        : {}),
    };
  });
}

export function buildCellInput(
  run: OrchestratorRunConfig,
  task: OrchestratorPreparedTask,
): AgentCellInput {
  const raw: AgentCellInput = {
    task: task.task,
    profile: task.profile,
    architecture: run.architecture,
    verification: run.verification,
    ...(run.validation === undefined ? {} : { validation: run.validation }),
    ...(task.context === undefined ? {} : { context: task.context }),
    ...(task.cwd === undefined ? {} : { cwd: task.cwd }),
    ...(task.worktree
      ? {
          worktree: {
            enabled: true,
            path: task.worktreePath,
            branch: task.worktreeBranch,
          },
        }
      : {}),
  };
  const normalized = normalizeAgentCellInput(raw);
  return {
    task: normalized.task,
    profile: normalized.profile,
    ...(normalized.context === undefined ? {} : { context: normalized.context }),
    ...(normalized.architecture === undefined ? {} : { architecture: normalized.architecture }),
    ...(normalized.verification === undefined ? {} : { verification: normalized.verification }),
    ...(normalized.validation === undefined ? {} : { validation: normalized.validation }),
    mode: normalized.mode,
    ...(normalized.cwd === undefined ? {} : { cwd: normalized.cwd }),
    maxTurns: normalized.maxTurns,
    summarize: normalized.summarize,
    worktree: normalized.worktree,
  };
}

export function mapCellResult(
  task: OrchestratorPreparedTask,
  rawSettlement: unknown,
): OrchestratorCellResult {
  const settlement = asRecord(rawSettlement);
  if (settlement === undefined) {
    return {
      taskId: task.id,
      profile: task.profile,
      branchId: task.branchId,
      outcome: "failed",
      failure: {
        code: "orchestrator_cell_missing_settlement",
        message: `Agent cell branch ${task.branchId} did not settle with a recorded result.`,
      },
    };
  }

  const settlementStatus = typeof settlement.status === "string" ? settlement.status : undefined;
  if (settlementStatus === "failed") {
    const failure = asRecord(settlement.failure);
    const message =
      typeof failure?.message === "string"
        ? failure.message
        : typeof settlement.message === "string"
          ? settlement.message
          : "Agent cell branch failed without a recorded reason.";
    return {
      taskId: task.id,
      profile: task.profile,
      branchId: task.branchId,
      outcome: "failed",
      failure: {
        ...(typeof failure?.code === "string" ? { code: failure.code } : {}),
        message: clipOrchestratorText(message),
      },
    };
  }
  if (settlementStatus === "cancelled") {
    const message =
      typeof settlement.message === "string"
        ? settlement.message
        : "Agent cell branch was cancelled before completing.";
    return {
      taskId: task.id,
      profile: task.profile,
      branchId: task.branchId,
      outcome: "cancelled",
      output: {
        status: "cancelled",
        summary: clipOrchestratorText(message),
        questionsAsked: 0,
        turns: 0,
      },
    };
  }

  const rawOutput = asRecord(settlement.output) ?? settlement;
  const status =
    rawOutput.status === "completed" ||
    rawOutput.status === "blocked" ||
    rawOutput.status === "cancelled"
      ? rawOutput.status
      : undefined;
  if (status === undefined) {
    return {
      taskId: task.id,
      profile: task.profile,
      branchId: task.branchId,
      outcome: "failed",
      failure: {
        code: "orchestrator_cell_output_invalid",
        message: "Agent cell output did not carry a supported completed/blocked/cancelled status.",
      },
    };
  }

  const output: AgentCellOutput = {
    status,
    summary: typeof rawOutput.summary === "string" ? clipOrchestratorText(rawOutput.summary) : "",
    ...(typeof rawOutput.result === "string"
      ? { result: clipOrchestratorText(rawOutput.result) }
      : {}),
    ...(stringArray(rawOutput.changedFiles).length === 0
      ? {}
      : { changedFiles: stringArray(rawOutput.changedFiles) }),
    ...(artifactArray(rawOutput.artifacts).length === 0
      ? {}
      : { artifacts: artifactArray(rawOutput.artifacts) }),
    ...(rawOutput.findings === undefined
      ? {}
      : { findings: normalizeAgentCellFindings(rawOutput.findings) }),
    ...(rawOutput.checks === undefined
      ? {}
      : { checks: normalizeAgentCellChecks(rawOutput.checks) }),
    ...(typeof rawOutput.worktreePath === "string"
      ? { worktreePath: clipOrchestratorText(rawOutput.worktreePath, 500) }
      : {}),
    ...(typeof rawOutput.worktreeBranch === "string"
      ? { worktreeBranch: clipOrchestratorText(rawOutput.worktreeBranch, 500) }
      : {}),
    ...(formatWorktreeCleanup(rawOutput.worktreeCleanup) === undefined
      ? {}
      : { worktreeCleanup: normalizeWorktreeCleanup(rawOutput.worktreeCleanup) }),
    questionsAsked: typeof rawOutput.questionsAsked === "number" ? rawOutput.questionsAsked : 0,
    turns: typeof rawOutput.turns === "number" ? rawOutput.turns : 0,
  };
  return {
    taskId: task.id,
    profile: task.profile,
    branchId: task.branchId,
    outcome: status,
    output,
  };
}

export function dispatchEvidenceEntry(
  actionSequence: number,
  dispatchSequence: number,
  results: readonly OrchestratorCellResult[],
): OrchestratorDispatchEvidenceEntry {
  return {
    kind: "dispatch_result",
    actionSequence,
    dispatchRound: dispatchSequence,
    cells: results.map((result) => evidenceCellResult(result)),
  };
}

/**
 * One constructor computes the deterministic gate-rejection entry and history
 * summary from the same time-scoped verdict, so replay renders identical text.
 */
export function createGateRejectionEvidenceEntry(
  actionSequence: number,
  verdict: OrchestratorDoneGateVerdict,
): { readonly entry: OrchestratorGateRejectionEvidenceEntry; readonly summary: string } {
  const reasons = orderUniqueGateReasons(verdict.reasons);
  const summary = clipEvidenceText(
    `Rejected done completed: ${reasons.join(", ")}; last change sequence ${verdict.lastChangeSequence}.`,
    EVIDENCE_TEXT_LIMIT,
  );
  const entry: OrchestratorGateRejectionEvidenceEntry = {
    kind: "gate_rejection",
    actionSequence,
    reasons,
    lastChangeSequence: verdict.lastChangeSequence,
    summary,
  };
  return { entry, summary };
}

function boundEvidenceText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function evidenceCellResult(result: OrchestratorCellResult): OrchestratorEvidenceCellResult {
  const output = result.output;
  return {
    taskId: boundEvidenceText(result.taskId, 200),
    profile: result.profile,
    branchId: boundEvidenceText(result.branchId, 300),
    outcome: result.outcome,
    ...(output === undefined ? {} : { outputStatus: output.status }),
    ...(result.failure?.code === undefined
      ? {}
      : { failureCode: boundEvidenceText(result.failure.code, 200) }),
    ...(output?.findings === undefined
      ? {}
      : {
          findings: normalizeAgentCellFindings(output.findings).slice(0, MAX_AGENT_CELL_FINDINGS),
        }),
    ...(output?.checks === undefined
      ? {}
      : { checks: normalizeAgentCellChecks(output.checks).slice(0, MAX_AGENT_CELL_CHECKS) }),
    changedFiles: (output?.changedFiles ?? [])
      .slice(0, 50)
      .map((file) => boundEvidenceText(file, 500)),
    ...(output?.worktreePath === undefined
      ? {}
      : { worktreePath: boundEvidenceText(output.worktreePath, 500) }),
  };
}

export function boundActionForHistory(action: OrchestratorAction): OrchestratorAction {
  if (action.type === "dispatch") {
    return {
      type: "dispatch",
      tasks: action.tasks.map((task) => ({
        id: clipOrchestratorText(task.id, 200),
        profile: task.profile,
        task: clipOrchestratorText(task.task),
        ...(task.context === undefined ? {} : { context: clipOrchestratorText(task.context) }),
        ...(task.worktree === undefined ? {} : { worktree: task.worktree }),
        ...(task.cwd === undefined ? {} : { cwd: clipOrchestratorText(task.cwd, 500) }),
      })),
    };
  }
  if (action.type === "ask_human") {
    return {
      type: "ask_human",
      question: clipOrchestratorText(action.question),
      ...(action.waiver === true ? { waiver: true } : {}),
    };
  }
  if (action.type === "verify") {
    return {
      type: "verify",
      keys: action.keys.map((key) => clipOrchestratorText(key, 200)),
      ...(action.cwd === undefined ? {} : { cwd: clipOrchestratorText(action.cwd, 500) }),
    };
  }
  return {
    type: "done",
    status: action.status,
    summary: clipOrchestratorText(action.summary),
    ...(action.result === undefined ? {} : { result: clipOrchestratorText(action.result) }),
  };
}

export function describeAction(action: OrchestratorAction): string {
  switch (action.type) {
    case "dispatch":
      return `Dispatch action: ${action.tasks.length} task(s)`;
    case "ask_human":
      return `Ask owner${action.waiver === true ? " (waiver)" : ""}: ${action.question}`;
    case "verify":
      return `Verify action: ${action.keys.join(", ")}${action.cwd ? ` in ${action.cwd}` : ""}`;
    case "done":
      return `Done (${action.status}): ${action.summary}`;
  }
}

export function actionBudgetExhaustedFailure(
  maxActions: number,
  actionsTaken: number,
  attemptedAction: string,
) {
  return {
    code: ORCHESTRATOR_FAILURE_CODES.actionBudgetExhausted,
    message: `Orchestrator exhausted its action budget: ${actionsTaken} action(s) taken against maxActions ${maxActions} while routing ${attemptedAction}. Increase maxActions or start a new run with a narrower request.`,
    details: { maxActions, actionsTaken, attemptedAction },
  };
}

export function orchestratorTerminalMessage(output: OrchestratorOutput): string {
  const lines = [
    `Orchestrator ${output.status}: ${output.summary}`,
    `Actions taken: ${output.actionsTaken}; dispatch rounds: ${output.dispatchRounds}; cells dispatched: ${output.dispatchedCells}`,
  ];
  if (output.result?.trim()) {
    lines.push("", output.result.trim());
  }
  return lines.join("\n");
}

function sanitizeRefSegment(value: string, fallback: string): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return sanitized.length > 0 ? sanitized : fallback;
}

function formatWorktreeCleanup(value: unknown): string | undefined {
  const cleanup = asRecord(value);
  if (cleanup === undefined) {
    return undefined;
  }
  const status = typeof cleanup.status === "string" ? cleanup.status : undefined;
  if (status === undefined) {
    return undefined;
  }
  const requested = typeof cleanup.requested === "string" ? ` (${cleanup.requested})` : "";
  const reason = typeof cleanup.reason === "string" ? `: ${cleanup.reason}` : "";
  return `${status}${requested}${reason}`;
}

function normalizeWorktreeCleanup(value: unknown): NonNullable<AgentCellOutput["worktreeCleanup"]> {
  const cleanup = asRecord(value) ?? {};
  const requested =
    cleanup.requested === "auto" || cleanup.requested === "never" || cleanup.requested === "always"
      ? cleanup.requested
      : "auto";
  const status =
    cleanup.status === "not-managed" ||
    cleanup.status === "kept" ||
    cleanup.status === "removed" ||
    cleanup.status === "kept-dirty" ||
    cleanup.status === "failed"
      ? cleanup.status
      : "failed";
  return {
    requested,
    status,
    ...(typeof cleanup.reason === "string"
      ? { reason: clipOrchestratorText(cleanup.reason, 500) }
      : {}),
  };
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .slice(0, 50)
    .map((item) => clipOrchestratorText(item, 500));
}

function artifactArray(value: unknown): readonly AgentCellArtifact[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const artifacts: AgentCellArtifact[] = [];
  for (const item of value.slice(0, 20)) {
    const artifact = asRecord(item);
    if (artifact === undefined) {
      continue;
    }
    if (typeof artifact.name !== "string" || typeof artifact.path !== "string") {
      continue;
    }
    artifacts.push({
      name: clipOrchestratorText(artifact.name, 200),
      path: clipOrchestratorText(artifact.path, 500),
      ...(typeof artifact.mediaType === "string"
        ? { mediaType: clipOrchestratorText(artifact.mediaType, 200) }
        : {}),
    });
  }
  return artifacts;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
