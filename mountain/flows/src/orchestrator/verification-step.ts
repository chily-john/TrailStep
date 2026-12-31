import { globalState, state } from "@trailstep/authoring";
import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  type AgentCellCheck,
} from "../shared/agent-cell/agent-cell.js";
import {
  architectureContextIncompleteFailure,
  ORCHESTRATOR_ARCHITECTURE_REFS,
} from "../shared/architecture-context/architecture-context.js";
import {
  COMMAND_CHECK_LIMITS,
  runCommandCheck,
  truncateCommandOutput,
} from "../shared/command-checks/command-checks.js";
import {
  type PersistedProjectContractState,
  projectContractStateMissingFailure,
  resolveProjectContracts,
  validatePersistedProjectContractState,
} from "../shared/project-context/project-context.js";
import type { ResolvedVerificationContract } from "../shared/verification-contract/verification-contract.js";
import {
  clipEvidenceText,
  EVIDENCE_ID_LIMIT,
  EVIDENCE_SHORT_LIMIT,
  type OrchestratorEvidenceStore,
  type OrchestratorVerifyEvidenceEntry,
  readOrchestratorEvidence,
  recordOrchestratorEvidence,
} from "./evidence.js";
import { ORCHESTRATOR_FAILURE_CODES, ORCHESTRATOR_STATE_KEYS } from "./schema.js";

export type ResolvedProjectContractsRead =
  | { readonly ok: true; readonly state: PersistedProjectContractState }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
        readonly path?: string;
        readonly stepId?: string;
      };
    };

/**
 * Resolves the orchestrator's single project-contracts snapshot once at
 * `load-charter` (required architecture, then verification, then optional
 * surface in that failure-precedence order) and persists it under
 * `orchestrator.projectContracts` including rendered working sections.
 *
 * On completed-step replay it reads and closes-validates only that persisted
 * state, never re-reading `.mountain/`; missing state fails closed with
 * `project_contracts_state_missing`, corrupt state with
 * `project_contracts_state_invalid`, and missing architecture refs preserve the
 * typed `architecture_context_incomplete` failure.
 */
export async function readResolvedProjectContracts(): Promise<ResolvedProjectContractsRead> {
  if (state.isReplayingCompletedStep) {
    const persisted = await globalState.get<unknown>(ORCHESTRATOR_STATE_KEYS.projectContracts);
    if (persisted === undefined) {
      return {
        ok: false,
        failure: projectContractStateMissingFailure({
          stepId: "load-charter",
          missingKeys: [ORCHESTRATOR_STATE_KEYS.projectContracts],
        }),
      };
    }
    const validated = validatePersistedProjectContractState(
      persisted,
      "orchestrator",
      "load-charter",
    );
    if (!validated.ok) {
      return { ok: false, failure: validated.failure };
    }
    const contracts = validated.state;
    const architecture = contracts.snapshot.architecture;
    if (architecture.mode !== "required") {
      return {
        ok: false,
        failure: {
          code: "project_contracts_state_invalid",
          message:
            'Step "load-charter" has a corrupt persisted project contracts state (wrong architecture mode at snapshot.architecture.mode). Start a fresh run so project contracts can be resolved.',
          details: {
            stepId: "load-charter",
            reason: "wrong_mode",
            field: "snapshot.architecture.mode",
          },
          path: ".mountain",
          stepId: "load-charter",
        },
      };
    }
    if (!architecture.resolution.ok) {
      return { ok: false, failure: architecture.resolution.failure };
    }
    const persistedRefs = architecture.refs;
    const missingFromLoad = ORCHESTRATOR_ARCHITECTURE_REFS.filter(
      (ref) => !persistedRefs.includes(ref),
    );
    const resolvedRefs = new Set(architecture.resolution.context.refs.map((entry) => entry.ref));
    const missingFromContext = ORCHESTRATOR_ARCHITECTURE_REFS.filter(
      (ref) => !resolvedRefs.has(ref),
    );
    if (missingFromLoad.length > 0 || missingFromContext.length > 0) {
      return {
        ok: false,
        failure: architectureContextIncompleteFailure({
          stepId: "load-charter",
          refs: ORCHESTRATOR_ARCHITECTURE_REFS,
          missingFromLoad,
          missingFromContext,
          refMapName: "ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP",
        }),
      };
    }
    return { ok: true, state: contracts };
  }

  const resolved = await resolveProjectContracts({
    consumer: "orchestrator",
    projectDirectory: state.projectCwd ?? state.executionCwd,
    stepId: "load-charter",
  });
  if (!resolved.ok) {
    return { ok: false, failure: resolved.failure };
  }
  await globalState.set(ORCHESTRATOR_STATE_KEYS.projectContracts, resolved.state);
  return { ok: true, state: resolved.state };
}

export type ExecuteOrchestratorVerificationResult =
  | {
      readonly ok: true;
      readonly entry: OrchestratorVerifyEvidenceEntry;
      readonly store: OrchestratorEvidenceStore;
      readonly checks: readonly AgentCellCheck[];
      readonly allPassed: boolean;
    }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    };

export function createVerifyEvidenceEntry(options: {
  readonly actionSequence: number;
  readonly keys: readonly string[];
  readonly cwd?: string;
  readonly allPassed: boolean;
  readonly checks: readonly AgentCellCheck[];
}): OrchestratorVerifyEvidenceEntry {
  const keys = options.keys
    .map((key) => (typeof key === "string" ? key.trim() : ""))
    .filter((key) => key.length > 0)
    .slice(0, COMMAND_CHECK_LIMITS.maxCommands)
    .map((key) => clipEvidenceText(key, EVIDENCE_ID_LIMIT));
  const checks = options.checks.map((check) => ({
    command: clipEvidenceText(check.command, EVIDENCE_SHORT_LIMIT),
    passed: check.passed,
    provenance: check.provenance,
    ...(check.outputExcerpt === undefined
      ? {}
      : {
          outputExcerpt: clipEvidenceText(check.outputExcerpt, COMMAND_CHECK_LIMITS.excerptLimit),
        }),
  }));
  return {
    kind: "verify",
    actionSequence: options.actionSequence,
    keys,
    ...(options.cwd === undefined
      ? {}
      : { cwd: clipEvidenceText(options.cwd, EVIDENCE_SHORT_LIMIT) }),
    checks,
    allPassed: options.allPassed,
  };
}

/**
 * Executes the selected verification-contract commands in order, or on
 * completed-step replay reads the already-persisted verify evidence without
 * running commands or re-reading `.mountain/`.
 */
export async function executeOrchestratorVerification(options: {
  readonly actionSequence: number;
  readonly keys: readonly string[];
  readonly cwd: string;
  readonly contract: ResolvedVerificationContract;
}): Promise<ExecuteOrchestratorVerificationResult> {
  if (state.isReplayingCompletedStep) {
    const store = await readOrchestratorEvidence();
    const persisted = store.entries.find(
      (entry): entry is OrchestratorVerifyEvidenceEntry =>
        entry.kind === "verify" && entry.actionSequence === options.actionSequence,
    );
    if (persisted === undefined) {
      return {
        ok: false,
        failure: {
          code: ORCHESTRATOR_FAILURE_CODES.verifyReplayMissing,
          message: `orchestrator verify replay is missing persisted evidence for action ${options.actionSequence}.`,
          details: { actionSequence: options.actionSequence, stepId: "verify" },
        },
      };
    }
    return {
      ok: true,
      entry: persisted,
      store,
      checks: persisted.checks,
      allPassed: persisted.allPassed,
    };
  }

  const commands = options.contract.commands as Readonly<Record<string, string | undefined>>;
  const checks: AgentCellCheck[] = [];
  for (const key of options.keys) {
    const command = commands[key];
    if (command === undefined) {
      checks.push({
        command: clipCommand(key),
        passed: false,
        provenance: "runner",
        outputExcerpt: `verification command for key '${key}' is unavailable`,
      });
      continue;
    }
    const result = await runCommandCheck({
      command,
      cwd: options.cwd,
      timeoutMs: COMMAND_CHECK_LIMITS.verifyTimeoutMs,
    });
    const excerptSource = result.output ?? result.detail ?? result.reason ?? "";
    checks.push({
      command: clipCommand(command),
      passed: result.passed,
      provenance: "runner",
      ...(excerptSource.length === 0
        ? {}
        : {
            outputExcerpt: truncateCommandOutput(excerptSource, COMMAND_CHECK_LIMITS.excerptLimit),
          }),
    });
  }
  const allPassed = checks.length > 0 && checks.every((check) => check.passed === true);
  const entry = createVerifyEvidenceEntry({
    actionSequence: options.actionSequence,
    keys: options.keys,
    cwd: options.cwd,
    allPassed,
    checks,
  });
  const store = await recordOrchestratorEvidence(entry);
  return { ok: true, entry, store, checks: entry.checks, allPassed };
}

function clipCommand(command: string): string {
  return command.length <= AGENT_CELL_CHECK_COMMAND_MAX_LENGTH
    ? command
    : command.slice(0, AGENT_CELL_CHECK_COMMAND_MAX_LENGTH);
}
