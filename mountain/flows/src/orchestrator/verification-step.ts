import { globalState, state } from "@trailstep/authoring";
import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  type AgentCellCheck,
} from "../shared/agent-cell/agent-cell.js";
import {
  COMMAND_CHECK_LIMITS,
  runCommandCheck,
  truncateCommandOutput,
} from "../shared/command-checks/command-checks.js";
import {
  loadVerificationContract,
  type ResolvedVerificationContract,
  validatePersistedVerificationContract,
  verificationContractSection,
  verificationContractStateMissingFailure,
} from "../shared/verification-contract/verification-contract.js";
import {
  loadSurfaceContract,
  type SurfaceContractDocument,
  type SurfaceContractResolution,
  surfaceContractSection,
  surfaceContractStateMissingFailure,
  validatePersistedSurfaceResolution,
} from "../validation/surface-contract/surface-contract.js";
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

export type ResolvedVerificationRead =
  | {
      readonly ok: true;
      readonly contract: ResolvedVerificationContract;
      readonly verification: string;
    }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    };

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

/**
 * Resolves the project verification contract once at `load-charter` from the
 * target project's `.mountain/verification.json` (or the generic root
 * `package.json` fallback) and persists both the resolved contract and its
 * rendered `## Project verification contract` section.
 *
 * On completed-step replay it reads only those persisted values and never
 * re-reads `.mountain/`; a run that lacks either persisted key fails closed
 * with the typed `verification_contract_state_missing` failure.
 */
export async function readResolvedVerificationContract(): Promise<ResolvedVerificationRead> {
  if (state.isReplayingCompletedStep) {
    const persistedContract = await globalState.get<ResolvedVerificationContract>(
      ORCHESTRATOR_STATE_KEYS.verificationContract,
    );
    const persistedSection = await globalState.get<string>(
      ORCHESTRATOR_STATE_KEYS.verificationSection,
    );
    const missingKeys: string[] = [];
    if (persistedContract === undefined) {
      missingKeys.push(ORCHESTRATOR_STATE_KEYS.verificationContract);
    }
    if (typeof persistedSection !== "string" || persistedSection.trim().length === 0) {
      missingKeys.push(ORCHESTRATOR_STATE_KEYS.verificationSection);
    }
    if (
      persistedContract === undefined ||
      typeof persistedSection !== "string" ||
      persistedSection.trim().length === 0
    ) {
      return {
        ok: false,
        failure: verificationContractStateMissingFailure({
          stepId: "load-charter",
          missingKeys,
        }),
      };
    }
    const validatedPersisted = validatePersistedVerificationContract(
      persistedContract,
      "load-charter",
    );
    if (!validatedPersisted.ok) {
      return { ok: false, failure: validatedPersisted.failure };
    }
    return {
      ok: true,
      contract: validatedPersisted.contract,
      verification: persistedSection,
    };
  }

  const resolved = await loadVerificationContract({
    projectDirectory: state.projectCwd ?? state.executionCwd,
    stepId: "load-charter",
  });
  if (!resolved.ok) {
    return { ok: false, failure: resolved.failure };
  }

  const verification = verificationContractSection(resolved.contract);
  await globalState.set(ORCHESTRATOR_STATE_KEYS.verificationContract, resolved.contract);
  await globalState.set(ORCHESTRATOR_STATE_KEYS.verificationSection, verification);
  return { ok: true, contract: resolved.contract, verification };
}

export type ResolvedSurfaceRead =
  | {
      readonly ok: true;
      readonly present: boolean;
      readonly contract?: SurfaceContractDocument;
      readonly section: string;
    }
  | {
      readonly ok: false;
      readonly failure: {
        readonly code: string;
        readonly message: string;
        readonly details?: Readonly<Record<string, unknown>>;
      };
    };

type PersistedSurfaceResolution = Extract<SurfaceContractResolution, { readonly ok: true }>;

/**
 * Resolves the optional project surface contract at `load-charter` from
 * `.mountain/validation.json` and persists the resolution plus its rendered
 * `## Project surface contract` section. A missing file is not an error; a
 * malformed contract fails closed with the loader failure. On completed-step
 * replay it reads only the persisted values and never re-reads `.mountain/`.
 */
export async function readResolvedSurfaceContract(): Promise<ResolvedSurfaceRead> {
  if (state.isReplayingCompletedStep) {
    const persistedResolution = await globalState.get<unknown>(
      ORCHESTRATOR_STATE_KEYS.validationContract,
    );
    const persistedSection = await globalState.get<string>(
      ORCHESTRATOR_STATE_KEYS.validationSection,
    );
    const missingKeys: string[] = [];
    if (persistedResolution === undefined) {
      missingKeys.push(ORCHESTRATOR_STATE_KEYS.validationContract);
    }
    if (typeof persistedSection !== "string" || persistedSection.trim().length === 0) {
      missingKeys.push(ORCHESTRATOR_STATE_KEYS.validationSection);
    }
    if (
      persistedResolution === undefined ||
      typeof persistedSection !== "string" ||
      persistedSection.trim().length === 0
    ) {
      return {
        ok: false,
        failure: surfaceContractStateMissingFailure({
          stepId: "load-charter",
          missingKeys,
        }),
      };
    }
    const validated = validatePersistedSurfaceResolution(persistedResolution, "load-charter");
    if (!validated.ok) {
      return { ok: false, failure: validated.failure };
    }
    if (!validated.resolution.ok) {
      return { ok: false, failure: validated.resolution.failure };
    }
    return validated.resolution.present
      ? {
          ok: true,
          present: true,
          contract: validated.resolution.contract,
          section: persistedSection,
        }
      : { ok: true, present: false, section: persistedSection };
  }

  const resolved = await loadSurfaceContract({
    projectDirectory: state.projectCwd ?? state.executionCwd,
    stepId: "load-charter",
  });
  if (!resolved.ok) {
    return { ok: false, failure: resolved.failure };
  }
  const persisted: PersistedSurfaceResolution = resolved.present
    ? { ok: true, present: true, contract: resolved.contract }
    : { ok: true, present: false };
  const section = surfaceContractSection(resolved.present ? resolved.contract : undefined);
  await globalState.set(ORCHESTRATOR_STATE_KEYS.validationContract, persisted);
  await globalState.set(ORCHESTRATOR_STATE_KEYS.validationSection, section);
  return resolved.present
    ? { ok: true, present: true, contract: resolved.contract, section }
    : { ok: true, present: false, section };
}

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
