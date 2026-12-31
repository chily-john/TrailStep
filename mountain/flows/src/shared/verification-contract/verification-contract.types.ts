export const VERIFICATION_COMMAND_KEYS = [
  "edit",
  "focusedTests",
  "fullGate",
  "realSurface",
  "generatedSync",
] as const;

export type VerificationCommandKey = (typeof VERIFICATION_COMMAND_KEYS)[number];

/**
 * Deterministic verification keys may be run by `orchestrator.verify` and the
 * `validation` workflow and may satisfy the structural verify gate. Writing
 * keys (`generatedSync`) remain required in the closed schemaVersion-1 file
 * contract but are excluded from deterministic execution and gate evidence.
 */
export const DETERMINISTIC_VERIFICATION_COMMAND_KEYS = [
  "edit",
  "focusedTests",
  "fullGate",
  "realSurface",
] as const;

export type DeterministicVerificationCommandKey =
  (typeof DETERMINISTIC_VERIFICATION_COMMAND_KEYS)[number];

export const EXCLUDED_VERIFICATION_COMMAND_KEYS = ["generatedSync"] as const;

export type ExcludedVerificationCommandKey = (typeof EXCLUDED_VERIFICATION_COMMAND_KEYS)[number];

export function isDeterministicVerificationCommandKey(
  key: string,
): key is DeterministicVerificationCommandKey {
  return (DETERMINISTIC_VERIFICATION_COMMAND_KEYS as readonly string[]).includes(key);
}

export function isExcludedVerificationCommandKey(
  key: string,
): key is ExcludedVerificationCommandKey {
  return (EXCLUDED_VERIFICATION_COMMAND_KEYS as readonly string[]).includes(key);
}

export const VERIFICATION_CONTRACT_SCHEMA_VERSION = 1;
export const VERIFICATION_CONTRACT_SUPPORTED_VERSIONS = [1] as const;
export const VERIFICATION_CONTRACT_PATH = ".mountain/verification.json";
export const VERIFICATION_COMMAND_MAX_LENGTH = 1_000;
export const VERIFICATION_GUIDANCE_MAX_LENGTH = 4_000;

export const VERIFICATION_CONTRACT_FAILURE_CODES = {
  invalid: "verification_contract_invalid",
  unsupportedVersion: "verification_contract_unsupported_version",
  stateMissing: "verification_contract_state_missing",
  stateInvalid: "verification_contract_state_invalid",
} as const;

export type VerificationContractFailureCode =
  (typeof VERIFICATION_CONTRACT_FAILURE_CODES)[keyof typeof VERIFICATION_CONTRACT_FAILURE_CODES];

export interface VerificationContractFailure {
  readonly code: VerificationContractFailureCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly path: string;
  readonly stepId: string;
}

export type VerificationContractSource = "file" | "package_json_fallback" | "none";

/** Validated `.mountain/verification.json` document, before resolution adds source. */
export interface VerificationContractDocument {
  readonly schemaVersion: 1;
  readonly commands: Readonly<Record<VerificationCommandKey, string>>;
  readonly guidance?: string;
}

/**
 * JSON-serializable persisted value: run replay reads this instead of re-reading
 * `.mountain/verification.json` or `package.json`.
 */
export interface ResolvedVerificationContract {
  readonly schemaVersion: 1;
  readonly source: VerificationContractSource;
  readonly commands: Readonly<Partial<Record<VerificationCommandKey, string>>>;
  readonly guidance?: string;
}

export type VerificationContractResolution =
  | { readonly ok: true; readonly contract: ResolvedVerificationContract }
  | { readonly ok: false; readonly failure: VerificationContractFailure };
