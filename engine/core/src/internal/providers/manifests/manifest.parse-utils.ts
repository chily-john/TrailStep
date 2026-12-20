import type {
  TrailStepProviderEnvironmentManifest,
  WorkflowAgentThinking,
} from "../../../contracts/agents/agents.types.js";
import { TrailStepFailureError, validationFailure } from "../../../contracts/failures/failures.js";
import { TRAILSTEP_DIR_NAME } from "../../../contracts/trailstep/trailstep.js";
import { isRecord } from "../../../json/json.js";

export function throwValidationFailure(diagnostics: readonly string[]): never {
  throw new TrailStepFailureError(
    validationFailure(`Invalid ${TRAILSTEP_DIR_NAME}/config.json.`, { diagnostics }),
  );
}

export interface ProviderManifestParseOptions {
  /**
   * Preserve the legacy CLI's leniency for stored `environment` metadata
   * (invalid declarations are ignored instead of diagnosed). Core config
   * parsing keeps strict diagnostics.
   */
  readonly storedCliCompatibility?: boolean;
}

export function parseStoredEnvironmentDeclarations(
  path: string,
  value: unknown,
  diagnostics: string[],
  storedCliCompatibility: boolean,
): TrailStepProviderEnvironmentManifest | undefined | null {
  if (!storedCliCompatibility) {
    return parseEnvironmentDeclarations(path, value, diagnostics);
  }
  return parseLenientStoredEnvironment(value);
}

/** Legacy CLI accepted invalid stored environment declarations by ignoring them. */
function parseLenientStoredEnvironment(
  value: unknown,
): TrailStepProviderEnvironmentManifest | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const required = lenientStringArray(value.required);
  const optional = lenientStringArray(value.optional);
  if (required === undefined && optional === undefined) {
    return undefined;
  }
  return {
    ...(required === undefined ? {} : { required }),
    ...(optional === undefined ? {} : { optional }),
  };
}

function lenientStringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;
}

function parseEnvironmentDeclarations(
  path: string,
  value: unknown,
  diagnostics: string[],
): TrailStepProviderEnvironmentManifest | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object when present.`);
    return null;
  }
  const start = diagnostics.length;
  const required = parseOptionalStringArray(`${path}.required`, value.required, diagnostics);
  const optional = parseOptionalStringArray(`${path}.optional`, value.optional, diagnostics);
  if (diagnostics.length > start) {
    return null;
  }
  if (required === undefined && optional === undefined) {
    return undefined;
  }
  return {
    ...(required === undefined ? {} : { required }),
    ...(optional === undefined ? {} : { optional }),
  };
}

export function parseOptionalStringArray(
  path: string,
  value: unknown,
  diagnostics: string[],
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    diagnostics.push(`${path} must be an array of strings when present.`);
    return undefined;
  }

  return value;
}

export function parseOptionalStringRecord(
  path: string,
  value: unknown,
  diagnostics: string[],
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object when present.`);
    return undefined;
  }

  const env: Record<string, string> = {};
  for (const [key, envValue] of Object.entries(value)) {
    if (typeof envValue !== "string") {
      diagnostics.push(`${path}.${key} must be a string.`);
    } else {
      env[key] = envValue;
    }
  }

  return env;
}

export const THINKING_LEVELS = new Set<WorkflowAgentThinking>([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export function parseSupportedObject(
  path: string,
  value: unknown,
  diagnostics: string[],
): { readonly supported: boolean; readonly reason?: string } | undefined {
  if (!isRecord(value) || typeof value.supported !== "boolean") {
    diagnostics.push(`${path} must be an object with a boolean supported field.`);
    return undefined;
  }
  return {
    supported: value.supported,
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
  };
}

export function parseRequiredString(
  path: string,
  value: unknown,
  diagnostics: string[],
): string | undefined {
  if (typeof value !== "string" || value.length === 0) {
    diagnostics.push(`${path} must be a non-empty string.`);
    return undefined;
  }
  return value;
}

export function parseRequiredStringArray(
  path: string,
  value: unknown,
  diagnostics: string[],
): readonly string[] | undefined {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    diagnostics.push(`${path} must be an array of strings.`);
    return undefined;
  }
  return value;
}

export function parseOptionalNonEmptyString(
  path: string,
  value: unknown,
  diagnostics: string[],
): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.length === 0) {
    diagnostics.push(`${path} must be a non-empty string when present.`);
    return null;
  }
  return value;
}
