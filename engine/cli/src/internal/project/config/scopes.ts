import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { isRecord } from "@trailstep/core";

import { hasErrorCode } from "./records.js";

/**
 * The one path/read implementation for the three config scopes.
 *
 * `project/config/config.ts` owns the merged public config load, the transaction
 * owns writes, and every command flow reads through `loadConfigScope` here. A
 * malformed or unreadable scope is reported on the returned snapshot instead of
 * thrown, so one broken scope cannot crash an otherwise usable command
 * (AS6-11).
 */
export class CliConfigError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CliConfigError";
  }
}

export type ConfigScope = "global" | "project" | "local";

/** Lowest precedence first: the order merged into the effective config. */
export const CONFIG_SCOPES_BY_PRECEDENCE: readonly ConfigScope[] = ["global", "project", "local"];

/** Highest-to-lowest listing order used by referrer scans and listing output. */
export const CONFIG_SCOPES_FOR_SCAN: readonly ConfigScope[] = ["local", "project", "global"];

/** A scope config file that could not be read or parsed. */
export interface ConfigScopeError {
  readonly scope: ConfigScope;
  readonly path: string;
  readonly message: string;
}

export interface ConfigScopeLocation {
  readonly projectRoot: string;
  readonly homeDir?: string;
}

export interface LoadedConfigScope {
  readonly scope: ConfigScope;
  readonly path: string;
  /** Parsed object, or undefined when the file is missing or unreadable. */
  readonly value: Record<string, unknown> | undefined;
  /** Bytes captured for rollback; undefined when the file did not exist or could not be read. */
  readonly rawBytes: string | undefined;
  readonly error?: ConfigScopeError;
}

export function configScopeDirectory(scope: ConfigScope, location: ConfigScopeLocation): string {
  if (scope === "global") {
    return join(location.homeDir ?? homedir(), ".trailstep");
  }
  return join(location.projectRoot, ".trailstep");
}

export function configScopePath(scope: ConfigScope, location: ConfigScopeLocation): string {
  return join(
    configScopeDirectory(scope, location),
    scope === "local" ? "config-local.json" : "config.json",
  );
}

export async function loadConfigScope(
  scope: ConfigScope,
  location: ConfigScopeLocation,
): Promise<LoadedConfigScope> {
  const path = configScopePath(scope, location);
  let fileContents: string;

  try {
    fileContents = await readFile(path, "utf8");
  } catch (error) {
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return { scope, path, value: undefined, rawBytes: undefined };
    }

    return {
      scope,
      path,
      value: undefined,
      rawBytes: undefined,
      error: { scope, path, message: formatReadFailure(error) },
    };
  }

  try {
    const parsed = JSON.parse(fileContents) as unknown;
    if (!isRecord(parsed)) {
      return {
        scope,
        path,
        value: undefined,
        rawBytes: fileContents,
        error: { scope, path, message: "expected a JSON object" },
      };
    }
    return { scope, path, value: parsed, rawBytes: fileContents };
  } catch (error) {
    const message =
      error instanceof Error ? `expected valid JSON (${error.message})` : "expected valid JSON";
    return {
      scope,
      path,
      value: undefined,
      rawBytes: fileContents,
      error: { scope, path, message },
    };
  }
}

export async function loadConfigScopes(
  location: ConfigScopeLocation,
): Promise<Readonly<Record<ConfigScope, LoadedConfigScope>>> {
  const [global, project, local] = await Promise.all([
    loadConfigScope("global", location),
    loadConfigScope("project", location),
    loadConfigScope("local", location),
  ]);
  return { global, project, local };
}

export function collectConfigScopeErrors(
  loadedScopes: Readonly<Record<ConfigScope, LoadedConfigScope>>,
): readonly ConfigScopeError[] {
  const errors: ConfigScopeError[] = [];
  for (const scope of CONFIG_SCOPES_BY_PRECEDENCE) {
    const error = loadedScopes[scope].error;
    if (error !== undefined) {
      errors.push(error);
    }
  }
  return errors;
}

function formatConfigScopeError(error: ConfigScopeError): string {
  return `trailstep: ignoring ${error.scope} config at ${error.path}: ${error.message}`;
}

/**
 * Surfaces unreadable scope configs once per command invocation.
 *
 * A malformed config file is not fatal: the remaining scopes still apply.
 * Reporting it keeps the failure discoverable, because the missing keys show up
 * much later as an unclear workflow failure.
 */
export function writeConfigScopeErrors(
  io: { writeError: (line: string) => void },
  errors: readonly ConfigScopeError[],
): void {
  for (const error of errors) {
    io.writeError(formatConfigScopeError(error));
  }
}

/**
 * Deep-merges TrailStep config scopes, lowest precedence first.
 *
 * Every scope config is a partial view of one effective config, so a lower
 * scope's key must never erase an unrelated key declared higher up. The
 * previous implementation reversed that for every key except `agents`: a
 * project-level `settings.timeout` deleted a global `settings.retry`, and a
 * local `workflows.<id>.agents.<role>` deleted every other role for that
 * workflow in every other scope.
 *
 * Merge rules:
 * - plain objects merge recursively;
 * - `providers` merges by provider id, but each provider registration is atomic:
 *   a higher-scope registration replaces the whole lower-scope registration;
 * - arrays are replaced wholesale (an agent target list is a unit, never spliced);
 * - `undefined` never overrides a defined value;
 * - anything else replaces.
 *
 * `null` is a value, not an absence, and replaces. Use it to deliberately clear
 * a lower key.
 */
export function mergeConfigScopes(
  scopes: readonly (unknown | undefined)[],
): Record<string, unknown> {
  let merged: Record<string, unknown> = {};
  for (const scope of scopes) {
    if (!isRecord(scope)) {
      continue;
    }
    merged = mergeRecords(merged, scope);
  }
  return merged;
}

function mergeRecords(
  base: Record<string, unknown>,
  override: Readonly<Record<string, unknown>>,
  path: readonly string[] = [],
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, overrideValue] of Object.entries(override)) {
    if (overrideValue === undefined) {
      continue;
    }
    const baseValue = result[key];
    // Provider registrations are semantically atomic: a higher-scope
    // registration for the same provider id replaces the whole lower-scope
    // registration instead of splicing its hooks, cwd, or env fields into it.
    if (
      path.length === 0 &&
      key === "providers" &&
      isRecord(baseValue) &&
      isRecord(overrideValue)
    ) {
      result[key] = replaceProviderRegistrations(baseValue, overrideValue);
      continue;
    }
    result[key] =
      isRecord(baseValue) && isRecord(overrideValue)
        ? mergeRecords(baseValue, overrideValue, [...path, key])
        : overrideValue;
  }
  return result;
}

function replaceProviderRegistrations(
  base: Readonly<Record<string, unknown>>,
  override: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [providerId, registration] of Object.entries(override)) {
    if (registration === undefined) {
      continue;
    }
    result[providerId] = registration;
  }
  return result;
}

export function toCoreTrailStepConfigValue(value: unknown): unknown {
  if (!isRecord(value)) {
    return value;
  }

  return {
    ...value,
    version: value.version ?? 1,
    customProviders: value.customProviders ?? {},
    agents: value.agents ?? {},
  };
}

export function formatConfigValidationDetail(error: unknown): string {
  const diagnostics = extractDiagnostics(error);
  if (diagnostics.length > 0) {
    return ` ${diagnostics.join(" ")}`;
  }

  if (error instanceof Error && error.message !== "Invalid .trailstep/config.json.") {
    return ` ${error.message}`;
  }

  return "";
}

function extractDiagnostics(error: unknown): string[] {
  if (!isRecord(error) || !isRecord(error.failure) || !isRecord(error.failure.details)) {
    return [];
  }

  const { diagnostics } = error.failure.details;
  return Array.isArray(diagnostics) &&
    diagnostics.every((diagnostic) => typeof diagnostic === "string")
    ? diagnostics
    : [];
}

function formatReadFailure(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return `unable to read file (${error.message})`;
  }

  return "unable to read file";
}
