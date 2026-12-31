import { validatePersistedVerificationContract } from "../../verification-contract/verification-contract.js";
import { validatePersistedSurfaceResolution } from "../surface-contract/surface-contract.js";
import {
  type PersistedProjectContractState,
  PROJECT_CONTEXT_LIMITS,
  PROJECT_CONTRACT_FAILURE_CODES,
  type ProjectContractArchitecture,
  type ProjectContractConsumer,
  type ProjectContractFailure,
  type ProjectContractSections,
  type ProjectContractSnapshot,
} from "./project-contracts.types.js";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function isNonEmptyBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

const ARCHITECTURE_RESOLUTION_FAILURE_KEYS: ReadonlySet<string> = new Set([
  "code",
  "message",
  "details",
]);

function stateInvalidFailure(
  stepId: string,
  reason: string,
  field?: string,
): ProjectContractFailure {
  return {
    code: PROJECT_CONTRACT_FAILURE_CODES.stateInvalid,
    message: `Step "${stepId}" has a corrupt persisted project contracts state (${reason}${field === undefined ? "" : ` at ${field}`}). Start a fresh run so project contracts can be resolved.`,
    details: { stepId, reason, path: ".mountain", ...(field === undefined ? {} : { field }) },
  };
}

export function projectContractStateMissingFailure(options: {
  readonly stepId: string;
  readonly missingKeys?: readonly string[];
}): ProjectContractFailure {
  const missing = options.missingKeys ?? [];
  const missingSuffix = missing.length > 0 ? ` Missing persisted keys: ${missing.join(", ")}.` : "";
  return {
    code: PROJECT_CONTRACT_FAILURE_CODES.stateMissing,
    message: `Step "${options.stepId}" requires the project contracts state persisted by its loading step, but this run has none.${missingSuffix} Start a fresh run so project contracts can be resolved.`,
    details: {
      stepId: options.stepId,
      path: ".mountain",
      ...(options.missingKeys === undefined ? {} : { missingKeys: options.missingKeys }),
    },
  };
}

function validateArchitectureResolutionFailure(
  value: unknown,
  stepId: string,
  field: string,
): ProjectContractFailure | undefined {
  if (!isPlainRecord(value)) {
    return stateInvalidFailure(stepId, "not_an_object", field);
  }
  if (!hasOnlyKeys(value, ARCHITECTURE_RESOLUTION_FAILURE_KEYS)) {
    return stateInvalidFailure(stepId, "unknown_field", field);
  }
  for (const key of ["code", "message"] as const) {
    if (!isNonEmptyBoundedString(value[key], 1_000)) {
      return stateInvalidFailure(stepId, "wrong_type", `${field}.${key}`);
    }
  }
  if (value.details !== undefined && !isPlainRecord(value.details)) {
    return stateInvalidFailure(stepId, "wrong_type", `${field}.details`);
  }
  return undefined;
}

function validateResolvedArchitectureRef(value: unknown): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!hasOnlyKeys(value, new Set(["ref", "heading", "sourcePath", "content"]))) {
    return false;
  }
  return (
    isNonEmptyBoundedString(value.ref, 500) &&
    isNonEmptyBoundedString(value.heading, 2_000) &&
    isNonEmptyBoundedString(value.sourcePath, 1_000) &&
    typeof value.content === "string"
  );
}

function validateRequiredArchitecture(
  value: unknown,
  stepId: string,
): ProjectContractFailure | undefined {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, new Set(["mode", "refs", "resolution"]))) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture");
  }
  if (!Array.isArray(value.refs) || value.refs.length === 0) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.refs");
  }
  if (!value.refs.every((ref) => isNonEmptyBoundedString(ref, 500))) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.refs");
  }
  const resolution = value.resolution;
  if (!isPlainRecord(resolution) || typeof resolution.ok !== "boolean") {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.resolution");
  }
  if (resolution.ok === false) {
    if (!hasOnlyKeys(resolution, new Set(["ok", "failure"]))) {
      return stateInvalidFailure(stepId, "unknown_field", "snapshot.architecture.resolution");
    }
    return validateArchitectureResolutionFailure(
      resolution.failure,
      stepId,
      "snapshot.architecture.resolution.failure",
    );
  }
  if (!hasOnlyKeys(resolution, new Set(["ok", "context"]))) {
    return stateInvalidFailure(stepId, "unknown_field", "snapshot.architecture.resolution");
  }
  const context = resolution.context;
  if (
    !isPlainRecord(context) ||
    !hasOnlyKeys(context, new Set(["refs", "mechanicalRulesDeclared"]))
  ) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.resolution.context");
  }
  if (
    !Array.isArray(context.refs) ||
    !context.refs.every((ref) => validateResolvedArchitectureRef(ref))
  ) {
    return stateInvalidFailure(
      stepId,
      "wrong_type",
      "snapshot.architecture.resolution.context.refs",
    );
  }
  if (
    context.mechanicalRulesDeclared !== undefined &&
    typeof context.mechanicalRulesDeclared !== "boolean"
  ) {
    return stateInvalidFailure(
      stepId,
      "wrong_type",
      "snapshot.architecture.resolution.context.mechanicalRulesDeclared",
    );
  }
  return undefined;
}

function validateOptionalArchitecture(
  value: unknown,
  stepId: string,
): ProjectContractFailure | undefined {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, new Set(["mode", "context"]))) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture");
  }
  const context = value.context;
  if (
    !isPlainRecord(context) ||
    !hasOnlyKeys(context, new Set(["availability", "section", "notes"]))
  ) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.context");
  }
  if (
    context.availability !== "present" &&
    context.availability !== "absent" &&
    context.availability !== "degraded"
  ) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.context.availability");
  }
  if (
    context.section !== undefined &&
    !isNonEmptyBoundedString(context.section, PROJECT_CONTEXT_LIMITS.maxArchitectureSectionLength)
  ) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.context.section");
  }
  if (context.notes !== undefined) {
    if (
      !Array.isArray(context.notes) ||
      context.notes.length > PROJECT_CONTEXT_LIMITS.maxNotes ||
      !context.notes.every((note) =>
        isNonEmptyBoundedString(note, PROJECT_CONTEXT_LIMITS.maxNoteLength),
      )
    ) {
      return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture.context.notes");
    }
  }
  return undefined;
}

function validateArchitecture(
  value: unknown,
  stepId: string,
  consumer: ProjectContractConsumer,
): ProjectContractFailure | undefined {
  if (!isPlainRecord(value)) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.architecture");
  }
  const mode = value.mode;
  const expectedMode =
    consumer === "orchestrator" ? "required" : consumer === "validation" ? "skipped" : "optional";
  if (mode !== expectedMode) {
    return stateInvalidFailure(stepId, "wrong_mode", "snapshot.architecture.mode");
  }
  if (mode === "required") {
    return validateRequiredArchitecture(value, stepId);
  }
  if (mode === "optional") {
    return validateOptionalArchitecture(value, stepId);
  }
  if (hasOnlyKeys(value, new Set(["mode"]))) {
    return undefined;
  }
  return stateInvalidFailure(stepId, "unknown_field", "snapshot.architecture");
}

function validateVerification(value: unknown, stepId: string): ProjectContractFailure | undefined {
  if (!isPlainRecord(value) || typeof value.ok !== "boolean") {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.verification");
  }
  if (value.ok === true) {
    if (!hasOnlyKeys(value, new Set(["ok", "contract"]))) {
      return stateInvalidFailure(stepId, "unknown_field", "snapshot.verification");
    }
    if (!Object.hasOwn(value, "contract")) {
      return stateInvalidFailure(stepId, "missing_required_key", "snapshot.verification.contract");
    }
    const validated = validatePersistedVerificationContract(value.contract, stepId);
    if (!validated.ok) {
      const reason = stringDetail(validated.failure.details?.reason, "invalid_contract");
      const field = stringDetail(validated.failure.details?.field, "contract");
      return stateInvalidFailure(
        stepId,
        reason,
        `snapshot.verification.contract${field === "contract" ? "" : `.${field}`}`,
      );
    }
    return undefined;
  }
  if (!hasOnlyKeys(value, new Set(["ok", "failure"]))) {
    return stateInvalidFailure(stepId, "unknown_field", "snapshot.verification");
  }
  const failure = value.failure;
  if (!isPlainRecord(failure)) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.verification.failure");
  }
  if (!hasOnlyKeys(failure, new Set(["code", "message", "details", "path", "stepId"]))) {
    return stateInvalidFailure(stepId, "unknown_field", "snapshot.verification.failure");
  }
  for (const key of ["code", "message", "path", "stepId"] as const) {
    if (!isNonEmptyBoundedString(failure[key], 1_000)) {
      return stateInvalidFailure(stepId, "wrong_type", `snapshot.verification.failure.${key}`);
    }
  }
  if (failure.details !== undefined && !isPlainRecord(failure.details)) {
    return stateInvalidFailure(stepId, "wrong_type", "snapshot.verification.failure.details");
  }
  return undefined;
}

function validateSurface(value: unknown, stepId: string): ProjectContractFailure | undefined {
  const validated = validatePersistedSurfaceResolution(value, stepId);
  if (!validated.ok) {
    const reason = stringDetail(validated.failure.details?.reason, "invalid_resolution");
    const field = stringDetail(validated.failure.details?.field, "resolution");
    return stateInvalidFailure(stepId, reason, `snapshot.surface.${field}`);
  }
  return undefined;
}

function stringDetail(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function validateSnapshot(
  value: unknown,
  stepId: string,
  consumer: ProjectContractConsumer,
): { readonly snapshot?: ProjectContractSnapshot; readonly failure?: ProjectContractFailure } {
  if (!isPlainRecord(value)) {
    return { failure: stateInvalidFailure(stepId, "wrong_type", "snapshot") };
  }
  if (
    !hasOnlyKeys(
      value,
      new Set(["schemaVersion", "consumer", "architecture", "verification", "surface"]),
    )
  ) {
    return { failure: stateInvalidFailure(stepId, "unknown_field", "snapshot") };
  }
  if (value.schemaVersion !== 1) {
    return {
      failure: stateInvalidFailure(stepId, "unsupported_schema_version", "snapshot.schemaVersion"),
    };
  }
  if (value.consumer !== consumer) {
    return { failure: stateInvalidFailure(stepId, "wrong_consumer", "snapshot.consumer") };
  }
  const architectureFailure = validateArchitecture(value.architecture, stepId, consumer);
  if (architectureFailure !== undefined) {
    return { failure: architectureFailure };
  }
  const verificationFailure = validateVerification(value.verification, stepId);
  if (verificationFailure !== undefined) {
    return { failure: verificationFailure };
  }
  const surfaceFailure = validateSurface(value.surface, stepId);
  if (surfaceFailure !== undefined) {
    return { failure: surfaceFailure };
  }
  return { snapshot: value as unknown as ProjectContractSnapshot };
}

function validateSections(
  value: unknown,
  stepId: string,
  architectureMode: ProjectContractArchitecture["mode"],
): { readonly sections?: ProjectContractSections; readonly failure?: ProjectContractFailure } {
  if (!isPlainRecord(value)) {
    return { failure: stateInvalidFailure(stepId, "wrong_type", "sections") };
  }
  if (!hasOnlyKeys(value, new Set(["architecture", "verification", "surface"]))) {
    return { failure: stateInvalidFailure(stepId, "unknown_field", "sections") };
  }
  if (value.architecture === undefined) {
    if (architectureMode === "required") {
      return {
        failure: stateInvalidFailure(stepId, "missing_required_key", "sections.architecture"),
      };
    }
  } else if (
    !isNonEmptyBoundedString(
      value.architecture,
      PROJECT_CONTEXT_LIMITS.maxArchitectureSectionLength,
    )
  ) {
    return { failure: stateInvalidFailure(stepId, "wrong_type", "sections.architecture") };
  }
  if (
    !isNonEmptyBoundedString(
      value.verification,
      PROJECT_CONTEXT_LIMITS.maxVerificationSectionLength,
    )
  ) {
    return { failure: stateInvalidFailure(stepId, "wrong_type", "sections.verification") };
  }
  if (!isNonEmptyBoundedString(value.surface, PROJECT_CONTEXT_LIMITS.maxSurfaceSectionLength)) {
    return { failure: stateInvalidFailure(stepId, "wrong_type", "sections.surface") };
  }
  return { sections: value as unknown as ProjectContractSections };
}

/**
 * Single closed validator for the persisted project-contracts state read on
 * completed-step replay. Validates the consumer, nested snapshot resolutions
 * (architecture/verification/surface) and rendered sections; throws nothing and
 * returns a typed `project_contracts_state_invalid` failure for any corruption.
 */
export function validatePersistedProjectContractState(
  value: unknown,
  consumer: ProjectContractConsumer,
  stepId: string,
):
  | { readonly ok: true; readonly state: PersistedProjectContractState }
  | { readonly ok: false; readonly failure: ProjectContractFailure } {
  if (!isPlainRecord(value)) {
    return { ok: false, failure: stateInvalidFailure(stepId, "not_an_object") };
  }
  if (!hasOnlyKeys(value, new Set(["schemaVersion", "consumer", "snapshot", "sections"]))) {
    return { ok: false, failure: stateInvalidFailure(stepId, "unknown_field") };
  }
  if (value.schemaVersion !== 1) {
    return {
      ok: false,
      failure: stateInvalidFailure(stepId, "unsupported_schema_version", "schemaVersion"),
    };
  }
  if (value.consumer !== consumer) {
    return { ok: false, failure: stateInvalidFailure(stepId, "wrong_consumer", "consumer") };
  }
  const snapshotResult = validateSnapshot(value.snapshot, stepId, consumer);
  if (snapshotResult.failure !== undefined || snapshotResult.snapshot === undefined) {
    return {
      ok: false,
      failure: snapshotResult.failure ?? stateInvalidFailure(stepId, "wrong_type", "snapshot"),
    };
  }
  const sectionsResult = validateSections(
    value.sections,
    stepId,
    snapshotResult.snapshot.architecture.mode,
  );
  if (sectionsResult.failure !== undefined || sectionsResult.sections === undefined) {
    return {
      ok: false,
      failure: sectionsResult.failure ?? stateInvalidFailure(stepId, "wrong_type", "sections"),
    };
  }
  return {
    ok: true,
    state: value as unknown as PersistedProjectContractState,
  };
}
