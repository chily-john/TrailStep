import {
  parseTrailStepProviderRegistration,
  type TrailStepProviderManifest,
  type TrailStepProviderRegistration,
} from "@trailstep/core";

export function readRegistration(
  value: unknown,
  diagnostics: string[] = [],
): TrailStepProviderRegistration | undefined {
  const registration = parseTrailStepProviderRegistration("", value, diagnostics);
  if (registration === undefined || diagnostics.length > 0) {
    return undefined;
  }
  return registration;
}

export function formatProviderSource(source: TrailStepProviderRegistration["source"]): string {
  if (source.type === "local-manifest") {
    return `${source.type} ${source.path}`;
  }
  if (source.type === "legacy-custom-provider") {
    return source.type;
  }
  return `${source.type} ${source.packageName}`;
}

export function requiredEnvironmentVariables(
  manifest: TrailStepProviderManifest,
): readonly string[] {
  return [...(manifest.environment?.required ?? []), ...(manifest.env?.required ?? [])];
}
