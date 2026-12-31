import type {
  ArchitectureContextFailure,
  ArchitectureRef,
  ArchitectureResolution,
} from "../../architecture-context/architecture-context.js";
import type { VerificationContractResolution } from "../../verification-contract/verification-contract.js";
import type { SurfaceContractResolution } from "../surface-contract/surface-contract.js";

/** The five consumers that resolve project contracts through one snapshot resolver. */
export type ProjectContractConsumer =
  | "orchestrator"
  | "validation"
  | "implementationLoop"
  | "projectReview"
  | "retro";

/** Working prompts keep role guidance; read-only review/retro omits imperatives. */
export type ProjectContractRenderMode = "working" | "readonly";

/** How much of the optional project context was available for a review/retro prompt. */
export type OptionalContextAvailability = "present" | "absent" | "degraded";

/** Optional `.mountain/` architecture context rendered for a review/retro prompt. */
export interface OptionalArchitectureContext extends Record<string, unknown> {
  readonly availability: OptionalContextAvailability;
  readonly section?: string;
  readonly notes?: readonly string[];
}

/** One bounded published architecture document included in the optional context section. */
export interface OptionalArchitectureDocument {
  readonly relativePath: string;
  readonly content: string;
}

/** Bounded reads for the optional architecture context published under `.mountain/`. */
export const PROJECT_CONTEXT_LIMITS = {
  /** Maximum characters read from one published architecture document. */
  maxDocumentCharacters: 12_000,
  /** Maximum combined characters of published architecture documents included in a prompt. */
  maxTotalCharacters: 32_000,
  /** Maximum decision documents included from `.mountain/decisions/`. */
  maxDecisionFiles: 20,
  /** Maximum bounded notes attached to one optional context result. */
  maxNotes: 8,
  /** Maximum characters kept in one bounded note. */
  maxNoteLength: 300,
  /** Maximum rendered architecture section characters persisted for replay. */
  maxArchitectureSectionLength: 40_000,
  /** Maximum rendered verification section characters persisted for replay. */
  maxVerificationSectionLength: 12_000,
  /** Maximum rendered surface section characters persisted for replay. */
  maxSurfaceSectionLength: 12_000,
} as const;

/**
 * Consumer-specific architecture state:
 * - `required` captures the strict published-architecture resolution (orchestrator);
 * - `optional` captures bounded optional context that degrades instead of failing;
 * - `skipped` records that validation does not load architecture at all.
 */
export type ProjectContractArchitecture =
  | {
      readonly mode: "required";
      readonly refs: readonly ArchitectureRef[];
      readonly resolution: ArchitectureResolution;
    }
  | {
      readonly mode: "optional";
      readonly context: OptionalArchitectureContext;
    }
  | { readonly mode: "skipped" };

/** One JSON-serializable resolution snapshot shared by every consumer. */
export interface ProjectContractSnapshot extends Record<string, unknown> {
  readonly schemaVersion: 1;
  readonly consumer: ProjectContractConsumer;
  readonly architecture: ProjectContractArchitecture;
  readonly verification: VerificationContractResolution;
  readonly surface: SurfaceContractResolution;
}

/** Rendered prompt sections persisted beside the snapshot so replay never re-reads disk. */
export interface ProjectContractSections extends Record<string, unknown> {
  readonly architecture?: string;
  readonly verification: string;
  readonly surface: string;
}

/** Single persisted state written and validated under each consumer's own run state key. */
export interface PersistedProjectContractState extends Record<string, unknown> {
  readonly schemaVersion: 1;
  readonly consumer: ProjectContractConsumer;
  readonly snapshot: ProjectContractSnapshot;
  readonly sections: ProjectContractSections;
}

export const PROJECT_CONTRACT_FAILURE_CODES = {
  stateMissing: "project_contracts_state_missing",
  stateInvalid: "project_contracts_state_invalid",
} as const;

/** Shared failure shape with the broad project-contract code vocabulary. */
export type ProjectContractFailure = Omit<ArchitectureContextFailure, "code"> & {
  readonly code: string;
};

export type ResolveProjectContractsResult =
  | { readonly ok: true; readonly state: PersistedProjectContractState }
  | { readonly ok: false; readonly failure: ProjectContractFailure };

export interface ResolveProjectContractsOptions {
  readonly consumer: ProjectContractConsumer;
  /** `state.projectCwd`, falling back to `state.executionCwd`; passed in, never read ambiently. */
  readonly projectDirectory: string | undefined;
  readonly stepId: string;
  /** Required-architecture refs; defaults to the orchestrator's fixed ref set. */
  readonly architectureRefs?: readonly ArchitectureRef[];
}
