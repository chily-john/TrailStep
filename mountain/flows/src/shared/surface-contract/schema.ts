import {
  SURFACE_CONTRACT_FAILURE_CODES,
  SURFACE_CONTRACT_LIMITS,
  SURFACE_CONTRACT_PATH,
  SURFACE_CONTRACT_SCHEMA_VERSION,
  SURFACE_CONTRACT_SUPPORTED_VERSIONS,
  type SurfaceContractDocument,
  type SurfaceContractFailure,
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
