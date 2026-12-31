/**
 * Deterministic validation workflow front door.
 *
 * The folder is one capability: `schema.ts` owns input/output shapes and
 * durable state keys, `contracts.ts` resolves the verification and optional
 * surface contracts (replay reads only persisted state), `plan.ts` resolves the
 * tier plan, `execute.ts` runs commands/surfaces with runner provenance, and
 * `steps.ts` composes the five literal-id steps. Callers import this door and
 * never a sibling file.
 */
import { defineWorkflow } from "@trailstep/authoring";
import {
  type ValidationInput,
  type ValidationOutput,
  validationInputShape,
  validationOutputShape,
} from "./schema.js";
import { loadVerificationStep } from "./steps.js";

export {
  normalizeValidationInput,
  resolveValidationSurfaceContract,
  resolveValidationVerification,
} from "./contracts.js";
export { executeValidationPlan } from "./execute.js";
export { buildValidationPlan } from "./plan.js";
export type {
  PersistedSurfaceResolution,
  PersistedVerificationResolution,
  ValidationCheck,
  ValidationExecutionResult,
  ValidationFinding,
  ValidationInput,
  ValidationOutput,
  ValidationTier,
} from "./schema.js";
export { VALIDATION_FAILURE_CODES, validationFinding } from "./schema.js";
export { surfaceContractSection } from "./surface-contract/surface-contract.js";

const VALIDATION_DESCRIPTION =
  "Runs deterministic project validation with no agent or model in the loop. Input `{ targetCwd?, tier, artifactsDir?, timeoutMs? }`: `tier` is focused (focusedTests), gate (fullGate), surface (the optional .mountain/validation.json surface contract, else the realSurface verification command), or preflight (fullGate plus the surface contract when present, else fullGate plus realSurface). Malformed contracts and empty contracts fail closed as blocked, never vacuous passes. Verification commands run through the shared runner with runner-provenance checks; surface tests launch, wait for readiness, drive, run bounded simulations and scan artifacts inside the run tmpDir, notify artifacts, and clean up temp dirs with bounded cleanup. The workflow writes only under the run tmpDir (or a contained artifactsDir override) and never writes product source.";

export const validation = defineWorkflow<ValidationInput, ValidationOutput>({
  id: "validation",
  description: VALIDATION_DESCRIPTION,
  inputShape: validationInputShape,
  outputShape: validationOutputShape,
  start(input) {
    return loadVerificationStep(input);
  },
});
