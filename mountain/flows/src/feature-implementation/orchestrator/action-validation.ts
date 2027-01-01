import { isAgentCellProfileId } from "../../shared/agent-cell/agent-cell.js";
import { COMMAND_CHECK_LIMITS } from "../../shared/command-checks/command-checks.js";
import {
  isDeterministicVerificationCommandKey,
  isExcludedVerificationCommandKey,
  type ResolvedVerificationContract,
} from "../../shared/verification-contract/verification-contract.js";
import {
  clipEvidenceText,
  EVIDENCE_TEXT_LIMIT,
  type OrchestratorWaiverEvidenceEntry,
} from "./evidence.js";
import {
  MAX_ORCHESTRATOR_DISPATCH_TASKS,
  nonEmptyText,
  ORCHESTRATOR_FAILURE_CODES,
  type OrchestratorAction,
  type OrchestratorDispatchTask,
} from "./schema.js";

export type OrchestratorActionValidation =
  | { readonly ok: true; readonly action: OrchestratorAction }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    };

export interface ValidateOrchestratorActionOptions {
  readonly verificationContract?: ResolvedVerificationContract;
}

function invalidAction(reason: string, detail?: Readonly<Record<string, unknown>>) {
  return {
    ok: false as const,
    failure: {
      code: ORCHESTRATOR_FAILURE_CODES.actionInvalid,
      message: `orchestrator decision returned an invalid action: ${reason}`,
      details: { reason, ...detail },
    },
  };
}

/**
 * Semantic validation beyond the JSON shape: bounded fan-out, stable unique
 * task ids, profiles from the single cell catalog, non-empty text, the cell's
 * cwd/worktree mutual-exclusion contract, and the deterministic verify action
 * against the loaded verification contract.
 */
export function validateOrchestratorAction(
  action: OrchestratorAction,
  options: ValidateOrchestratorActionOptions = {},
): OrchestratorActionValidation {
  if (action.type === "dispatch") {
    const rawTasks = Array.isArray(action.tasks) ? action.tasks : [];
    if (rawTasks.length < 1) {
      return invalidAction("dispatch requires at least one task");
    }
    if (rawTasks.length > MAX_ORCHESTRATOR_DISPATCH_TASKS) {
      return invalidAction(
        `dispatch fans out ${rawTasks.length} tasks, exceeding the bound of ${MAX_ORCHESTRATOR_DISPATCH_TASKS}`,
        { taskCount: rawTasks.length, maxTasks: MAX_ORCHESTRATOR_DISPATCH_TASKS },
      );
    }

    const seenIds = new Set<string>();
    const tasks: OrchestratorDispatchTask[] = [];
    for (const task of rawTasks) {
      const id = nonEmptyText(task.id);
      if (id === undefined) {
        return invalidAction("every dispatch task requires a non-empty id");
      }
      if (seenIds.has(id)) {
        return invalidAction(`dispatch task id '${id}' is duplicated within the dispatch`, {
          taskId: id,
        });
      }
      seenIds.add(id);

      if (!isAgentCellProfileId(task.profile)) {
        return invalidAction(
          `dispatch task '${id}' names unknown profile ${JSON.stringify(task.profile)}; choose a profile from the catalog`,
          { taskId: id, profile: task.profile },
        );
      }
      const text = nonEmptyText(task.task);
      if (text === undefined) {
        return invalidAction(`dispatch task '${id}' requires a non-empty task description`, {
          taskId: id,
        });
      }
      const context = task.context === undefined ? undefined : nonEmptyText(task.context);
      if (task.context !== undefined && context === undefined) {
        return invalidAction(`dispatch task '${id}' has a blank context`, { taskId: id });
      }
      const cwd = task.cwd === undefined ? undefined : nonEmptyText(task.cwd);
      if (task.cwd !== undefined && cwd === undefined) {
        return invalidAction(`dispatch task '${id}' has a blank cwd`, { taskId: id });
      }
      const worktree = task.worktree === true;
      if (worktree && cwd !== undefined) {
        return invalidAction(
          `dispatch task '${id}' cannot request both worktree and cwd; choose one execution location`,
          { taskId: id },
        );
      }
      tasks.push({
        id,
        profile: task.profile,
        task: text,
        ...(context === undefined ? {} : { context }),
        ...(task.worktree === undefined ? {} : { worktree }),
        ...(cwd === undefined ? {} : { cwd }),
      });
    }
    return { ok: true, action: { type: "dispatch", tasks } };
  }

  if (action.type === "ask_human") {
    const question = nonEmptyText(action.question);
    if (question === undefined) {
      return invalidAction("ask_human requires a non-empty question");
    }
    if (action.waiver !== undefined && typeof action.waiver !== "boolean") {
      return invalidAction("ask_human waiver must be a boolean when provided");
    }
    return {
      ok: true,
      action: {
        type: "ask_human",
        question,
        ...(action.waiver === true ? { waiver: true } : {}),
      },
    };
  }

  if (action.type === "verify") {
    return validateVerifyAction(action, options.verificationContract);
  }

  if (action.type === "done") {
    if (action.status !== "completed" && action.status !== "blocked") {
      return invalidAction("done status must be completed or blocked");
    }
    const summary = nonEmptyText(action.summary);
    if (summary === undefined) {
      return invalidAction("done requires a non-empty summary");
    }
    const result = action.result === undefined ? undefined : nonEmptyText(action.result);
    if (action.result !== undefined && result === undefined) {
      return invalidAction("done result must be non-empty when provided");
    }
    return {
      ok: true,
      action: {
        type: "done",
        status: action.status,
        summary,
        ...(result === undefined ? {} : { result }),
      },
    };
  }

  return invalidAction(
    `unsupported action type ${JSON.stringify((action as { type?: unknown }).type)}`,
  );
}

function validateVerifyAction(
  action: Extract<OrchestratorAction, { readonly type: "verify" }>,
  verificationContract: ResolvedVerificationContract | undefined,
): OrchestratorActionValidation {
  if (!Array.isArray(action.keys)) {
    return invalidAction("verify requires a keys array", {
      reason: "invalid_verify_keys",
      keys: action.keys ?? null,
    });
  }
  const rawKeys = action.keys;
  if (rawKeys.length < 1) {
    return invalidAction("verify requires at least one key", {
      reason: "empty_verify_keys",
      keys: rawKeys,
    });
  }
  if (rawKeys.length > COMMAND_CHECK_LIMITS.maxCommands) {
    return invalidAction(
      `verify selects ${rawKeys.length} keys, exceeding the bound of ${COMMAND_CHECK_LIMITS.maxCommands}`,
      {
        reason: "too_many_verify_keys",
        keys: rawKeys,
        maxKeys: COMMAND_CHECK_LIMITS.maxCommands,
      },
    );
  }
  const keys: string[] = [];
  for (const rawKey of rawKeys) {
    const key = nonEmptyText(rawKey);
    if (key === undefined) {
      return invalidAction("verify keys must be non-empty trimmed strings", {
        reason: "blank_verify_key",
        keys: rawKeys,
      });
    }
    keys.push(key);
  }
  if (new Set(keys).size !== keys.length) {
    return invalidAction("verify keys must be unique", {
      reason: "duplicate_verify_keys",
      keys,
    });
  }
  const cwd = action.cwd === undefined ? undefined : nonEmptyText(action.cwd);
  if (action.cwd !== undefined && cwd === undefined) {
    return invalidAction("verify cwd must be non-blank when provided", {
      reason: "blank_verify_cwd",
      cwd: action.cwd,
    });
  }

  const commands = verificationContract?.commands;
  const declaredKeys =
    commands === undefined
      ? []
      : Object.entries(commands)
          .filter(([, command]) => typeof command === "string")
          .map(([key]) => key);
  const availableKeys = declaredKeys.filter((key) => isDeterministicVerificationCommandKey(key));
  if (verificationContract === undefined || availableKeys.length === 0) {
    return {
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.verificationContractUnavailable,
        message:
          "orchestrator verify action requires a loaded project verification contract with at least one declared deterministic command; none is available for this run.",
        details: { keys, availableKeys: [] },
      },
    };
  }
  const excludedKeys = keys.filter(
    (key) => declaredKeys.includes(key) && isExcludedVerificationCommandKey(key),
  );
  if (excludedKeys.length > 0) {
    return invalidAction(
      `verify keys [${excludedKeys.join(", ")}] are excluded writing keys and cannot be used for deterministic verification; available keys: [${availableKeys.join(", ")}]`,
      {
        reason: "excluded_verify_keys",
        keys,
        excludedKeys,
        availableKeys,
      },
    );
  }
  const missingKeys = keys.filter((key) => !declaredKeys.includes(key));
  if (missingKeys.length > 0) {
    return invalidAction(
      `verify keys [${missingKeys.join(", ")}] are not declared in the project verification contract; available keys: [${availableKeys.join(", ")}]`,
      {
        reason: "unknown_verify_keys",
        keys,
        missingKeys,
        availableKeys,
      },
    );
  }
  return {
    ok: true,
    action: { type: "verify", keys, ...(cwd === undefined ? {} : { cwd }) },
  };
}

export function createWaiverEvidenceEntry(options: {
  readonly actionSequence: number;
  readonly question: string;
  readonly approve: boolean;
  readonly reason: string;
}): OrchestratorWaiverEvidenceEntry {
  return {
    kind: "waiver",
    actionSequence: options.actionSequence,
    question: clipEvidenceText(options.question, EVIDENCE_TEXT_LIMIT),
    approve: options.approve,
    reason: clipEvidenceText(options.reason, EVIDENCE_TEXT_LIMIT),
  };
}

export type ParsedOwnerWaiverAnswer =
  | { readonly ok: true; readonly approve: boolean; readonly reason: string }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details: { readonly received: unknown };
      };
    };

/**
 * Typed parser for the owner waiver wait answer (`{ approve, reason }`). The
 * wait schema already rejects wrong shapes before `.do`; this re-validates the
 * answer reaching `.do` and rejects blank/whitespace or non-string reasons.
 */
export function parseOwnerWaiverAnswer(raw: unknown): ParsedOwnerWaiverAnswer {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;
  const keys = record === undefined ? [] : Object.keys(record);
  const validShape =
    record !== undefined &&
    typeof record.approve === "boolean" &&
    typeof record.reason === "string" &&
    record.reason.trim().length > 0 &&
    keys.length === 2 &&
    keys.every((key) => key === "approve" || key === "reason");
  if (!validShape) {
    return {
      ok: false,
      failure: {
        code: ORCHESTRATOR_FAILURE_CODES.ownerWaiverAnswerInvalid,
        message:
          "The orchestrator owner waiver wait resumed without a typed { approve: boolean, reason: non-empty string } response.",
        details: { received: raw ?? null },
      },
    };
  }
  return {
    ok: true,
    approve: record.approve as boolean,
    reason: (record.reason as string).trim(),
  };
}
