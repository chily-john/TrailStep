import {
  SURFACE_CONTRACT_FAILURE_CODES,
  SURFACE_CONTRACT_LIMITS,
  SURFACE_CONTRACT_PATH,
  SURFACE_CONTRACT_SCHEMA_VERSION,
  SURFACE_CONTRACT_SUPPORTED_VERSIONS,
  type SurfaceContractDocument,
  type SurfaceContractFailure,
  type SurfaceContractResolution,
  type SurfaceDefinition,
} from "./surface-contract.types.js";
import {
  SURFACE_CONTRACT_TOP_LEVEL_KEYS,
  SURFACE_ID_PATTERN,
  SurfaceFieldError,
  validateSurfaceDefinition,
} from "./surface-definition.js";

export type SurfaceContractDocumentValidation =
  | { readonly ok: true; readonly document: SurfaceContractDocument }
  | { readonly ok: false; readonly failure: SurfaceContractFailure };

function invalid(
  stepId: string,
  details: Readonly<Record<string, unknown>>,
  summary: string,
): SurfaceContractDocumentValidation {
  const failure: SurfaceContractFailure = {
    code: SURFACE_CONTRACT_FAILURE_CODES.invalid,
    message: `Invalid project surface contract: ${summary} (${SURFACE_CONTRACT_PATH}, step "${stepId}")`,
    details: { path: SURFACE_CONTRACT_PATH, stepId, ...details },
    path: SURFACE_CONTRACT_PATH,
    stepId,
  };
  return { ok: false, failure };
}

/**
 * Validates an already-parsed JSON value against the closed schemaVersion-1
 * surface contract shape. Throws nothing; every invalid value returns a typed
 * failure with a stable code.
 */
export function validateSurfaceContractDocument(
  value: unknown,
  stepId: string,
): SurfaceContractDocumentValidation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid(stepId, { reason: "not_an_object" }, "document is not an object.");
  }
  const record = value as Record<string, unknown>;
  try {
    for (const key of Object.keys(record)) {
      if (!SURFACE_CONTRACT_TOP_LEVEL_KEYS.has(key)) {
        return invalid(stepId, { field: key, reason: "unknown_field" }, `unknown field "${key}".`);
      }
    }
    if (!Object.hasOwn(record, "schemaVersion")) {
      return invalid(
        stepId,
        { field: "schemaVersion", reason: "missing_required_key" },
        'field "schemaVersion" is missing.',
      );
    }
    const schemaVersion = record.schemaVersion;
    if (typeof schemaVersion !== "number" || !Number.isFinite(schemaVersion)) {
      return invalid(
        stepId,
        { field: "schemaVersion", reason: "wrong_type" },
        'field "schemaVersion" must be the number 1.',
      );
    }
    if (schemaVersion !== SURFACE_CONTRACT_SCHEMA_VERSION) {
      const failure: SurfaceContractFailure = {
        code: SURFACE_CONTRACT_FAILURE_CODES.unsupportedVersion,
        message: `Unsupported surface contract schemaVersion ${schemaVersion}; supported version: ${SURFACE_CONTRACT_SCHEMA_VERSION}. (${SURFACE_CONTRACT_PATH}, step "${stepId}")`,
        details: {
          path: SURFACE_CONTRACT_PATH,
          stepId,
          field: "schemaVersion",
          schemaVersion,
          supportedVersions: SURFACE_CONTRACT_SUPPORTED_VERSIONS,
        },
        path: SURFACE_CONTRACT_PATH,
        stepId,
      };
      return { ok: false, failure };
    }
    if (!Object.hasOwn(record, "surfaces")) {
      return invalid(
        stepId,
        { field: "surfaces", reason: "missing_required_key" },
        'field "surfaces" is missing.',
      );
    }
    const surfacesRecord = record.surfaces;
    if (
      typeof surfacesRecord !== "object" ||
      surfacesRecord === null ||
      Array.isArray(surfacesRecord)
    ) {
      return invalid(
        stepId,
        { field: "surfaces", reason: "wrong_type" },
        'field "surfaces" must be an object.',
      );
    }
    const entries = Object.entries(surfacesRecord as Record<string, unknown>);
    if (entries.length === 0) {
      return invalid(
        stepId,
        { field: "surfaces", reason: "empty_object" },
        'field "surfaces" must declare at least one surface.',
      );
    }
    if (entries.length > SURFACE_CONTRACT_LIMITS.maxSurfaces) {
      return invalid(
        stepId,
        { field: "surfaces", reason: "above_limit" },
        `field "surfaces" exceeds the limit of ${SURFACE_CONTRACT_LIMITS.maxSurfaces}.`,
      );
    }
    const surfaces: Record<string, SurfaceDefinition> = {};
    for (const [id, rawSurface] of entries) {
      if (!SURFACE_ID_PATTERN.test(id)) {
        return invalid(
          stepId,
          { field: `surfaces.${id}`, reason: "invalid_id" },
          `surface id "${id}" is not allowed.`,
        );
      }
      surfaces[id] = validateSurfaceDefinition(rawSurface, `surfaces.${id}`);
    }
    return {
      ok: true,
      document: { schemaVersion: SURFACE_CONTRACT_SCHEMA_VERSION, surfaces },
    };
  } catch (error) {
    if (error instanceof SurfaceFieldError) {
      return invalid(stepId, error.details, error.message);
    }
    throw error;
  }
}

export function surfaceContractStateMissingFailure(options: {
  readonly stepId: string;
  readonly missingKeys?: readonly string[];
}): SurfaceContractFailure {
  const missing = options.missingKeys ?? [];
  const missingSuffix = missing.length > 0 ? ` Missing persisted keys: ${missing.join(", ")}.` : "";
  return {
    code: SURFACE_CONTRACT_FAILURE_CODES.stateMissing,
    message: `Step "${options.stepId}" requires the surface contract resolution persisted by load-surface-contract, but this run has none.${missingSuffix} Start a fresh run so the surface contract can be resolved.`,
    details: {
      stepId: options.stepId,
      ...(options.missingKeys === undefined ? {} : { missingKeys: options.missingKeys }),
    },
    path: SURFACE_CONTRACT_PATH,
    stepId: options.stepId,
  };
}

export function surfaceContractStateInvalidFailure(
  stepId: string,
  reason: string,
  field?: string,
): SurfaceContractFailure {
  return {
    code: SURFACE_CONTRACT_FAILURE_CODES.stateInvalid,
    message: `Step "${stepId}" has a corrupt persisted surface contract resolution (${reason}${field === undefined ? "" : ` at ${field}`}). Start a fresh run so the surface contract can be resolved.`,
    details: { stepId, reason, ...(field === undefined ? {} : { field }) },
    path: SURFACE_CONTRACT_PATH,
    stepId,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const RESOLUTION_FAILURE_KEYS = new Set(["code", "message", "details", "path", "stepId"]);
const RESOLUTION_SUCCESS_KEYS = new Set(["ok", "present", "contract"]);

function validatePersistedSurfaceFailure(
  value: unknown,
  stepId: string,
): SurfaceContractFailure | undefined {
  if (!isPlainRecord(value)) {
    return surfaceContractStateInvalidFailure(stepId, "not_an_object", "failure");
  }
  for (const key of Object.keys(value)) {
    if (!RESOLUTION_FAILURE_KEYS.has(key)) {
      return surfaceContractStateInvalidFailure(stepId, "unknown_field", `failure.${key}`);
    }
  }
  for (const key of ["code", "message", "path", "stepId"] as const) {
    if (typeof value[key] !== "string" || (value[key] as string).length === 0) {
      return surfaceContractStateInvalidFailure(stepId, "wrong_type", `failure.${key}`);
    }
  }
  if (value.details !== undefined && !isPlainRecord(value.details)) {
    return surfaceContractStateInvalidFailure(stepId, "wrong_type", "failure.details");
  }
  return undefined;
}

export type PersistedSurfaceResolutionValidation =
  | { readonly ok: true; readonly resolution: SurfaceContractResolution }
  | { readonly ok: false; readonly failure: SurfaceContractFailure };

/**
 * Validates the persisted surface resolution read on replay, symmetric with
 * the verification contract's replay validation. Corrupt persisted state fails
 * closed with `surface_contract_state_invalid` instead of flowing into plans.
 */
export function validatePersistedSurfaceResolution(
  value: unknown,
  stepId: string,
): PersistedSurfaceResolutionValidation {
  if (!isPlainRecord(value)) {
    return {
      ok: false,
      failure: surfaceContractStateInvalidFailure(stepId, "not_an_object"),
    };
  }
  if (!Object.hasOwn(value, "ok") || typeof value.ok !== "boolean") {
    return {
      ok: false,
      failure: surfaceContractStateInvalidFailure(stepId, "wrong_type", "ok"),
    };
  }
  if (value.ok === false) {
    for (const key of Object.keys(value)) {
      if (key !== "ok" && key !== "failure") {
        return {
          ok: false,
          failure: surfaceContractStateInvalidFailure(stepId, "unknown_field", key),
        };
      }
    }
    const failure = validatePersistedSurfaceFailure(value.failure, stepId);
    if (failure !== undefined) {
      return { ok: false, failure };
    }
    return {
      ok: true,
      resolution: {
        ok: false,
        failure: value.failure as SurfaceContractFailure,
      },
    };
  }
  for (const key of Object.keys(value)) {
    if (!RESOLUTION_SUCCESS_KEYS.has(key)) {
      return {
        ok: false,
        failure: surfaceContractStateInvalidFailure(stepId, "unknown_field", key),
      };
    }
  }
  if (typeof value.present !== "boolean") {
    return {
      ok: false,
      failure: surfaceContractStateInvalidFailure(stepId, "wrong_type", "present"),
    };
  }
  if (!value.present) {
    if (Object.hasOwn(value, "contract")) {
      return {
        ok: false,
        failure: surfaceContractStateInvalidFailure(stepId, "unexpected_contract", "contract"),
      };
    }
    return { ok: true, resolution: { ok: true, present: false } };
  }
  if (!Object.hasOwn(value, "contract")) {
    return {
      ok: false,
      failure: surfaceContractStateInvalidFailure(stepId, "missing_required_key", "contract"),
    };
  }
  const validated = validateSurfaceContractDocument(value.contract, stepId);
  if (!validated.ok) {
    const field = validated.failure.details?.field;
    const reason = validated.failure.details?.reason;
    return {
      ok: false,
      failure: surfaceContractStateInvalidFailure(
        stepId,
        typeof reason === "string" ? reason : "invalid_contract",
        typeof field === "string" ? `contract.${field}` : "contract",
      ),
    };
  }
  return {
    ok: true,
    resolution: {
      ok: true,
      present: true,
      contract: validated.document,
    },
  };
}
