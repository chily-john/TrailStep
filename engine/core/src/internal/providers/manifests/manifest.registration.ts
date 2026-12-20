import type { TrailStepProviderRegistration } from "../../../contracts/agents/agents.types.js";
import { isRecord } from "../../../json/json.js";
import { parseLegacyProviderManifest } from "./manifest.legacy.js";
import { parseTrailStepProviderManifest, throwIfNewDiagnostics } from "./manifest.parse.js";

export function parseTrailStepProviderRegistrations(
  path: string,
  value: unknown,
  diagnostics: string[],
): Record<string, TrailStepProviderRegistration> {
  const start = diagnostics.length;
  const providers: Record<string, TrailStepProviderRegistration> = {};

  if (value === undefined) {
    return providers;
  }

  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object when present.`);
    throwIfNewDiagnostics(diagnostics, start);
    return providers;
  }

  for (const [name, registration] of Object.entries(value)) {
    const parsed = parseTrailStepProviderRegistration(`${path}.${name}`, registration, diagnostics);
    if (parsed !== undefined) {
      providers[name] = parsed;
    }
  }

  throwIfNewDiagnostics(diagnostics, start);
  return providers;
}

/**
 * Parses one stored provider registration (modern, legacy or package source).
 * The CLI reads registrations through this same core seam; an empty `path`
 * keeps the CLI-facing `registration`/`manifest` diagnostic labels.
 */
export function parseTrailStepProviderRegistration(
  path: string,
  value: unknown,
  diagnostics: string[],
): TrailStepProviderRegistration | undefined {
  const storedCliCompatibility = path.length === 0;
  const registrationLabel = storedCliCompatibility ? "registration" : path;
  if (
    path.length === 0 &&
    (!isRecord(value) || !isRecord(value.source) || !isRecord(value.manifest))
  ) {
    diagnostics.push("registration must include source and manifest objects.");
    return undefined;
  }
  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object.`);
    return undefined;
  }

  const manifestPath = storedCliCompatibility ? "manifest" : `${path}.manifest`;
  const source = parseSource(
    `${registrationLabel}.source`,
    value.source,
    diagnostics,
    storedCliCompatibility,
  );
  const manifestOptions = storedCliCompatibility ? { storedCliCompatibility: true } : {};
  const manifest =
    source?.type === "legacy-custom-provider"
      ? parseLegacyProviderManifest(manifestPath, value.manifest, diagnostics, manifestOptions)
      : parseTrailStepProviderManifest(manifestPath, value.manifest, diagnostics, manifestOptions);

  if (source === undefined || manifest === undefined) {
    return undefined;
  }

  return { source, manifest };
}

function parseSource(
  path: string,
  value: unknown,
  diagnostics: string[],
  storedCliCompatibility: boolean,
): TrailStepProviderRegistration["source"] | undefined {
  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object.`);
    return undefined;
  }

  if (storedCliCompatibility) {
    return parseStoredCliSource(path, value, diagnostics);
  }

  if (value.type === "local-manifest") {
    if (typeof value.path !== "string" || value.path.length === 0) {
      diagnostics.push(`${path}.path must be a non-empty string.`);
      return undefined;
    }
    return { type: "local-manifest", path: value.path };
  }

  if (value.type === "legacy-custom-provider") {
    return { type: "legacy-custom-provider" };
  }

  if (value.type === "npm" || value.type === "github" || value.type === "local-package") {
    if (typeof value.packageName !== "string" || value.packageName.length === 0) {
      diagnostics.push(`${path}.packageName must be a non-empty string.`);
    }
    if (typeof value.spec !== "string" || value.spec.length === 0) {
      diagnostics.push(`${path}.spec must be a non-empty string.`);
    }
    if (
      typeof value.packageName !== "string" ||
      value.packageName.length === 0 ||
      typeof value.spec !== "string" ||
      value.spec.length === 0
    ) {
      return undefined;
    }
    return {
      type: value.type,
      packageName: value.packageName,
      spec: value.spec,
      ...(typeof value.resolvedVersion === "string" && value.resolvedVersion.length > 0
        ? { resolvedVersion: value.resolvedVersion }
        : {}),
    };
  }

  diagnostics.push(
    `${path}.type must be local-manifest, legacy-custom-provider, npm, github, or local-package.`,
  );
  return undefined;
}

/**
 * Preserves the legacy CLI's source acceptance and generic diagnostic for
 * stored configs: empty path/packageName/spec strings were accepted and any
 * unsupported source produced the single `registration.source` message.
 */
function parseStoredCliSource(
  path: string,
  source: Record<string, unknown>,
  diagnostics: string[],
): TrailStepProviderRegistration["source"] | undefined {
  if (source.type === "local-manifest" && typeof source.path === "string") {
    return { type: "local-manifest", path: source.path };
  }
  if (source.type === "legacy-custom-provider") {
    return { type: "legacy-custom-provider" };
  }
  if (
    (source.type === "npm" || source.type === "github" || source.type === "local-package") &&
    typeof source.packageName === "string" &&
    typeof source.spec === "string"
  ) {
    return {
      type: source.type,
      packageName: source.packageName,
      spec: source.spec,
      ...(typeof source.resolvedVersion === "string"
        ? { resolvedVersion: source.resolvedVersion }
        : {}),
    };
  }
  diagnostics.push(`${path} must be a supported provider source.`);
  return undefined;
}
