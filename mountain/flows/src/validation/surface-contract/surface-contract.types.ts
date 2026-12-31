import type { VerificationContractFailure } from "../../shared/verification-contract/verification-contract.js";

export const SURFACE_CONTRACT_PATH = ".mountain/validation.json";
export const SURFACE_CONTRACT_SCHEMA_VERSION = 1;
export const SURFACE_CONTRACT_SUPPORTED_VERSIONS = [1] as const;

/** Fixed contract and runner limits (never configurable from the contract file). */
export const SURFACE_CONTRACT_LIMITS = {
  maxSurfaces: 5,
  maxDriveScenarios: 10,
  maxSimulations: 5,
  maxSimulationSizes: 3,
  maxArtifactExpectations: 10,
  maxArgvLength: 64,
  maxArgLength: 4_096,
  maxEnvEntries: 32,
  maxPatternLength: 1_000,
  defaultTimeoutMs: 120_000,
  maxTimeoutMs: 600_000,
  outputExcerptLimit: 4_096,
  maxChecks: 20,
  maxFindings: 20,
} as const;

export const SURFACE_KINDS = ["web", "cli", "desktop", "service", "simulation"] as const;
export type SurfaceKind = (typeof SURFACE_KINDS)[number];

export const READINESS_KINDS = ["http", "tcp", "stdout", "file", "exit"] as const;
export type ReadinessKind = (typeof READINESS_KINDS)[number];

export const ARTIFACT_KINDS = [
  "screenshot",
  "recording",
  "dom",
  "log",
  "metrics",
  "report",
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const SURFACE_CONTRACT_FAILURE_CODES = {
  invalid: "surface_contract_invalid",
  unsupportedVersion: "surface_contract_unsupported_version",
  stateMissing: "surface_contract_state_missing",
  stateInvalid: "surface_contract_state_invalid",
} as const;

export type SurfaceContractFailureCode =
  (typeof SURFACE_CONTRACT_FAILURE_CODES)[keyof typeof SURFACE_CONTRACT_FAILURE_CODES];

/** Shares the project contract failure shape; only the code vocabulary is surface-specific. */
export type SurfaceContractFailure = Omit<VerificationContractFailure, "code"> & {
  readonly code: SurfaceContractFailureCode;
};

export interface SurfaceLaunch {
  readonly command: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface SurfaceReadiness {
  readonly kind: ReadinessKind;
  readonly url?: string;
  readonly pattern?: string;
  readonly timeoutMs?: number;
}

export interface SurfaceDriveExpectation {
  readonly exitCode?: number;
  readonly stdoutPattern?: string;
}

export interface SurfaceDriveScenario {
  readonly id: string;
  readonly command: readonly string[];
  readonly timeoutMs?: number;
  readonly expect?: SurfaceDriveExpectation;
}

export interface SurfaceSimulation {
  readonly id: string;
  readonly command: readonly string[];
  readonly sizes: readonly number[];
  readonly seedFlag?: string;
  readonly seed?: number;
  readonly metricsPath?: string;
  readonly timeoutMs?: number;
}

export interface SurfaceArtifactExpectation {
  readonly kind: ArtifactKind;
  readonly glob: string;
  readonly mediaType?: string;
  readonly required: boolean;
}

export interface SurfaceArtifactsSpec {
  readonly dir?: string;
  readonly expect: readonly SurfaceArtifactExpectation[];
}

export interface SurfaceDefinition {
  readonly kind: SurfaceKind;
  readonly cwd: string;
  readonly launch?: SurfaceLaunch;
  readonly readiness?: SurfaceReadiness;
  readonly drive?: readonly SurfaceDriveScenario[];
  readonly simulations?: readonly SurfaceSimulation[];
  readonly artifacts?: SurfaceArtifactsSpec;
  readonly timeoutMs?: number;
}

/** Validated `.mountain/validation.json` schemaVersion-1 document. */
export interface SurfaceContractDocument {
  readonly schemaVersion: 1;
  readonly surfaces: Readonly<Record<string, SurfaceDefinition>>;
}

export type SurfaceContractResolution =
  | { readonly ok: true; readonly present: false }
  | {
      readonly ok: true;
      readonly present: true;
      readonly contract: SurfaceContractDocument;
    }
  | { readonly ok: false; readonly failure: SurfaceContractFailure };
