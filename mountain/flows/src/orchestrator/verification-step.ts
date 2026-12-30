import { globalState, state } from "@trailstep/authoring";
import {
  loadVerificationContract,
  type ResolvedVerificationContract,
  validatePersistedVerificationContract,
  verificationContractSection,
  verificationContractStateMissingFailure,
} from "../shared/verification-contract/verification-contract.js";
import { ORCHESTRATOR_STATE_KEYS } from "./schema.js";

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
