import { rm, writeFile } from "node:fs/promises";

import { atomicWriteJson, parseTrailStepConfig } from "@trailstep/core";

import { CliConfigError } from "./config.js";
import {
  CONFIG_SCOPES_BY_PRECEDENCE,
  type ConfigScope,
  type ConfigScopeError,
  type ConfigScopeLocation,
  collectConfigScopeErrors,
  configScopePath,
  formatConfigValidationDetail,
  type LoadedConfigScope,
  loadConfigScopes,
  mergeConfigScopes,
  toCoreTrailStepConfigValue,
} from "./scopes.js";

/**
 * The single config write seam: lock -> tolerant load -> mutate -> validate ->
 * atomic multi-scope write -> rollback from captured bytes on any write failure.
 *
 * D6: rollback is best-effort and explicitly not crash-atomic. If the process
 * dies between two scope writes, the remaining scopes are not restored on the
 * next start; only an in-process write failure rolls back from the bytes
 * captured during load. Cross-process locking is out of scope; the in-process
 * queue is keyed by the sorted set of scope paths so two transactions touching
 * an overlapping path set run in sequence.
 */
export interface ConfigScopePlan {
  readonly scope: ConfigScope;
  readonly mutate: (config: Record<string, unknown>) => Record<string, unknown>;
  /**
   * When true, an unreadable scope is reported and skipped instead of failing
   * the transaction. Only for ancillary best-effort scopes (for example the
   * cross-scope reference rewrite during an agent rename); the command's
   * target scope must fail loudly.
   */
  readonly allowUnreadable?: boolean;
}

export interface ConfigTransactionValidationContext {
  readonly configs: Readonly<Record<ConfigScope, Record<string, unknown>>>;
  readonly merged: Record<string, unknown>;
  readonly parsed: ReturnType<typeof parseTrailStepConfig>;
}

export type ConfigTransactionValidator = (
  context: ConfigTransactionValidationContext,
) => void | Promise<void>;

export interface MutateConfigScopesOptions extends ConfigScopeLocation {
  readonly plans: readonly ConfigScopePlan[];
  /**
   * Domain validation that runs after the core `parseTrailStepConfig` check
   * over the merged parsable scopes, before anything is written.
   */
  readonly validate?: ConfigTransactionValidator;
  /**
   * Skip the core `parseTrailStepConfig` check over the merged config. Only a
   * repair migration whose refused legacy entries are deliberately preserved
   * (and are themselves unparsable) may use this; the pre-state was already
   * unparsable, and validating the merged result would block migrating the
   * valid entries.
   */
  readonly skipCoreValidation?: boolean;
}

export interface ConfigTransactionResult {
  readonly configs: Readonly<Record<ConfigScope, Record<string, unknown>>>;
  readonly writtenScopes: readonly ConfigScope[];
  readonly errors: readonly ConfigScopeError[];
}

const pendingPaths = new Map<string, Promise<void>>();

function enqueueForPaths<T>(paths: readonly string[], task: () => Promise<T>): Promise<T> {
  const sortedPaths = [...new Set(paths)].sort();
  const previous = sortedPaths.map((path) => pendingPaths.get(path) ?? Promise.resolve());
  const result = Promise.all(previous).then(task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  for (const path of sortedPaths) {
    pendingPaths.set(path, tail);
    void tail.then(() => {
      if (pendingPaths.get(path) === tail) {
        pendingPaths.delete(path);
      }
    });
  }
  return result;
}

export async function mutateConfigScopes(
  options: MutateConfigScopesOptions,
): Promise<ConfigTransactionResult> {
  const location: ConfigScopeLocation = {
    projectRoot: options.projectRoot,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  };
  const lockedPaths = CONFIG_SCOPES_BY_PRECEDENCE.map((scope) => configScopePath(scope, location));

  return await enqueueForPaths(lockedPaths, async () => {
    const loaded = await loadConfigScopes(location);
    const errors = collectConfigScopeErrors(loaded);
    const configs: Record<ConfigScope, Record<string, unknown>> = {
      global: loaded.global.value ?? {},
      project: loaded.project.value ?? {},
      local: loaded.local.value ?? {},
    };

    for (const plan of options.plans) {
      const scopeError = loaded[plan.scope].error;
      if (scopeError !== undefined) {
        if (plan.allowUnreadable === true) {
          continue;
        }
        // An unreadable target must fail the command: silently skipping the
        // write while reporting success is worse than not writing at all.
        throw new CliConfigError(
          `Cannot update ${scopeError.scope} config at ${scopeError.path}: ${scopeError.message}`,
        );
      }
      configs[plan.scope] = plan.mutate(configs[plan.scope]);
    }

    const changedScopes = CONFIG_SCOPES_BY_PRECEDENCE.filter((scope) =>
      scopeChanged(loaded[scope], configs[scope]),
    );

    const parsableScopes = CONFIG_SCOPES_BY_PRECEDENCE.map((scope) =>
      loaded[scope].error === undefined ? configs[scope] : undefined,
    );
    const merged = mergeConfigScopes(parsableScopes);
    let parsed: ReturnType<typeof parseTrailStepConfig> | undefined;
    if (options.skipCoreValidation !== true) {
      try {
        parsed = parseTrailStepConfig(toCoreTrailStepConfigValue(merged));
      } catch (error) {
        throw new CliConfigError(
          `Invalid .trailstep/config.json.${formatConfigValidationDetail(error)}`,
          { cause: error },
        );
      }
    }
    if (options.validate !== undefined) {
      if (parsed === undefined) {
        throw new CliConfigError(
          "Internal config transaction error: validators require core validation.",
        );
      }
      await options.validate({ configs, merged, parsed });
    }

    const attempted: ConfigScope[] = [];
    const writtenScopes: ConfigScope[] = [];
    try {
      for (const scope of changedScopes) {
        attempted.push(scope);
        await atomicWriteJson(loaded[scope].path, configs[scope]);
        writtenScopes.push(scope);
      }
    } catch (error) {
      for (const scope of attempted) {
        await restoreScope(loaded[scope]);
      }
      throw error;
    }

    return { configs, writtenScopes, errors };
  });
}

export async function mutateConfigScope(
  scope: ConfigScope,
  location: ConfigScopeLocation,
  mutate: (config: Record<string, unknown>) => Record<string, unknown>,
  validate?: ConfigTransactionValidator,
): Promise<ConfigTransactionResult> {
  return await mutateConfigScopes({
    ...location,
    plans: [{ scope, mutate }],
    ...(validate === undefined ? {} : { validate }),
  });
}

function scopeChanged(loaded: LoadedConfigScope, next: Record<string, unknown>): boolean {
  if (loaded.error !== undefined) {
    return false;
  }
  if (loaded.value === undefined) {
    return Object.keys(next).length > 0;
  }
  return JSON.stringify(next) !== JSON.stringify(loaded.value);
}

async function restoreScope(loaded: LoadedConfigScope): Promise<void> {
  try {
    if (loaded.rawBytes === undefined) {
      await rm(loaded.path, { force: true });
      return;
    }
    await writeFile(loaded.path, loaded.rawBytes, "utf8");
  } catch {
    // D6: rollback is best-effort; the original write failure is rethrown.
  }
}
