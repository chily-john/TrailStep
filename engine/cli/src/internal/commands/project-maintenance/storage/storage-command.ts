import type {
  StorageLifecycleAction,
  StorageLifecycleApplyResult,
  StorageLifecycleFailure,
  StorageLifecycleStatus,
} from "@trailstep/core";
import {
  applyStorageLifecycle,
  deleteRun,
  pinRun,
  readStorageLifecycleStatus,
  resolveStorageLifecyclePolicy,
  restoreArchivedRun,
  unpinRun,
} from "@trailstep/core";
import {
  type CliCommand,
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
} from "../../../command-contract/command-contract.js";
import { loadTrailStepConfig } from "../../../project/config/config.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import { createCliStorageLifecycleCleanerInvoker } from "../../../project/storage-lifecycle/cleaners/cleaners.js";
import {
  countStorageLifecycleFailures,
  recordStorageLifecycleOutcome,
  releaseStorageLifecycleLockHandle,
  summarizeStorageLifecycleCleaners,
  tryAcquireStorageLifecycleLock,
} from "../../../project/storage-lifecycle/storage-lifecycle.js";

interface StorageArgs {
  readonly subcommand?: "status" | "gc" | "restore" | "pin" | "unpin" | "delete";
  readonly runId?: string;
  readonly dryRun?: boolean;
  readonly json?: boolean;
}

const STORAGE_DRY_RUN_FLAG = COMMAND_FLAG_SPECS.storage.booleanFlags[0];
const STORAGE_JSON_FLAG = COMMAND_FLAG_SPECS.storage.booleanFlags[1];

const USAGE = `Usage: trailstep storage <status|gc|restore|pin|unpin|delete> [options]

Commands:
  trailstep storage status [--json]
  trailstep storage gc [--dry-run] [--json]
  trailstep storage gc
  trailstep storage restore <runId>
  trailstep storage pin <runId>
  trailstep storage unpin <runId>
  trailstep storage delete <runId>`;

export const storageCommand: CliCommand<StorageArgs> = {
  name: "storage",
  parseArgs(argv) {
    if (argv[0] !== "storage") {
      throw new CliUsageError("Expected storage command.");
    }
    const [subcommand, ...rest] = argv.slice(1);
    if (subcommand === undefined) {
      return {};
    }
    if (!isStorageSubcommand(subcommand)) {
      throw new CliUsageError(USAGE);
    }
    if (subcommand === "gc") {
      let dryRun = false;
      let json = false;
      for (const argument of rest) {
        if (argument === STORAGE_DRY_RUN_FLAG) {
          dryRun = true;
          continue;
        }
        if (argument === STORAGE_JSON_FLAG) {
          json = true;
          continue;
        }
        throw new CliUsageError(`Usage: trailstep storage gc [${STORAGE_DRY_RUN_FLAG}] [--json]`);
      }
      return { subcommand, dryRun, json };
    }
    if (subcommand === "status") {
      if (rest.length === 0) {
        return { subcommand, json: false };
      }
      if (rest.length === 1 && rest[0] === STORAGE_JSON_FLAG) {
        return { subcommand, json: true };
      }
      throw new CliUsageError("Usage: trailstep storage status [--json]");
    }
    if (rest.length !== 1 || !rest[0] || rest[0].startsWith("-")) {
      throw new CliUsageError(`Usage: trailstep storage ${subcommand} <runId>`);
    }
    return { subcommand, runId: rest[0] };
  },
  async run(args, context) {
    const selected = args.subcommand ?? (await promptForStorageAction(context));
    if (selected === undefined) {
      context.io.writeLine(USAGE);
      return 0;
    }

    const workspace = await projectWorkspace(context);
    const runsRoot = workspace.runsRoot;
    const config = await loadTrailStepConfig(workspace.projectRoot, {
      homeDir: workspace.homeDir,
    });
    const policy = resolveStorageLifecyclePolicy(config?.storage?.lifecycle);
    const cleanerInvoker = createCliStorageLifecycleCleanerInvoker();
    const json = args.json === true;

    if (selected === "status") {
      const status = await readStorageLifecycleStatus({
        cwd: workspace.projectRoot,
        runsRoot,
        policy,
        cleanerInvoker,
      });
      if (json) {
        return emitMachineSuccess(context.io, buildStatusMachinePayload(status));
      }
      writeStatus(context, status);
      writeStorageWarnings(context, status.warnings ?? []);
      return 0;
    }

    if (selected === "gc") {
      const dryRun = args.dryRun ?? true;
      if (dryRun) {
        const result = await applyStorageLifecycle({
          cwd: workspace.projectRoot,
          runsRoot,
          policy,
          dryRun: true,
          cleanerInvoker,
        });
        if (json) {
          return emitMachineSuccess(context.io, buildApplyMachinePayload(result, true));
        }
        renderLifecycleApply(context, result, true, policy.enabled);
        return 0;
      }
      let lock: Awaited<ReturnType<typeof tryAcquireStorageLifecycleLock>>;
      try {
        lock = await tryAcquireStorageLifecycleLock({ projectRoot: workspace.projectRoot });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new CliCommandError(
          "storage_lifecycle_lock_error",
          `Could not acquire the storage lifecycle lock: ${message}`,
        );
      }
      if (lock === undefined) {
        if (json) {
          return emitMachineSuccess(context.io, buildLockedMachinePayload());
        }
        context.io.writeError(
          "trailstep: lifecycle sweep skipped: another sweep holds the lock; no storage lifecycle actions were applied.",
        );
        return 0;
      }
      try {
        const now = new Date();
        const result = await applyStorageLifecycle({
          cwd: workspace.projectRoot,
          runsRoot,
          policy,
          dryRun: false,
          now,
          cleanerInvoker,
        });
        if (!json) {
          renderLifecycleApply(context, result, false, policy.enabled);
        }
        const failures = countStorageLifecycleFailures(result);
        const cleaners = summarizeStorageLifecycleCleaners(result.cleaners, {
          lastRunAt: now.toISOString(),
        });
        const recorded = await recordStorageLifecycleOutcome(workspace.projectRoot, {
          lastRunAt: now.toISOString(),
          lastOutcome: failures > 0 ? "explicit-gc-with-failures" : "explicit-gc",
          failures,
          ...(cleaners === undefined ? {} : { cleaners }),
        });
        if (!recorded && !json) {
          context.io.writeError("trailstep: could not record storage lifecycle state.");
        }
        if (json) {
          return emitMachineSuccess(context.io, buildApplyMachinePayload(result, false));
        }
      } finally {
        await releaseStorageLifecycleLockHandle(lock);
      }
      return 0;
    }

    const runId = args.runId ?? (await promptForRunId(context, selected));
    if (!runId) {
      throw new CliUsageError(`trailstep storage ${selected} requires a run id.`);
    }

    try {
      if (selected === "restore") {
        await restoreArchivedRun({ runsRoot, runId });
        context.io.writeLine(`Restored archived run ${runId}.`);
      } else if (selected === "pin") {
        await pinRun({ runsRoot, runId });
        context.io.writeLine(`Pinned run ${runId}.`);
      } else if (selected === "unpin") {
        await unpinRun({ runsRoot, runId });
        context.io.writeLine(`Unpinned run ${runId}.`);
      } else if (selected === "delete") {
        await deleteRun({ runsRoot, runId });
        context.io.writeLine(`Deleted run ${runId}.`);
      }
    } catch (error) {
      const refusal = classifyStorageRefusal(error);
      if (refusal !== undefined) {
        throw refusal;
      }
      throw error;
    }
    return 0;
  },
};

function renderLifecycleApply(
  context: CliCommandContext,
  result: Awaited<ReturnType<typeof applyStorageLifecycle>>,
  dryRun: boolean,
  enabled: boolean | undefined,
): void {
  writeStorageWarnings(context, result.warnings);
  writeActions(
    context,
    dryRun ? result.planned : result.applied,
    dryRun ? "Would apply" : "Applied",
  );
  writeFailures(context, result.failures);
  writeCleanerResults(context, result.cleaners, dryRun);
  if (enabled !== true) {
    context.io.writeLine(
      "Lifecycle is disabled. Configure storage.lifecycle.enabled=true to allow gc.",
    );
  }
}

function writeStorageWarnings(context: CliCommandContext, warnings: readonly string[]): void {
  for (const warning of warnings) {
    context.io.writeError(warning);
  }
}

function classifyStorageRefusal(error: unknown): CliUsageError | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  if (error instanceof CliUsageError || error instanceof SyntaxError) {
    return undefined;
  }
  // Core storage safety refusals are plain Errors; Node operational errors and
  // typed core failures carry their own code and are already handled by main.
  if (typeof (error as { readonly code?: unknown }).code === "string") {
    return undefined;
  }
  return new CliUsageError(error.message);
}

function writeCleanerResults(
  context: CliCommandContext,
  cleaners: StorageLifecycleApplyResult["cleaners"],
  dryRun: boolean,
): void {
  for (const cleaner of cleaners ?? []) {
    context.io.writeLine(
      `[${cleaner.ref}] ${cleaner.outcome}: ${cleaner.actions.length} actions, ${cleaner.skipped.length} skipped, ${cleaner.failures.length} failures${cleaner.summary === undefined ? "" : ` (${cleaner.summary})`}`,
    );
    for (const action of cleaner.actions) {
      context.io.writeLine(
        `${dryRun ? "Would apply" : "Applied"} [${cleaner.ref}]: ${action.kind} ${action.target} (${action.reason})`,
      );
    }
    for (const skip of cleaner.skipped) {
      context.io.writeLine(`[${cleaner.ref}] Skipped: ${skip.target} (${skip.reason})`);
    }
    for (const failure of cleaner.failures) {
      context.io.writeError(`Failed: [${cleaner.ref}] ${failure.target}: ${failure.message}`);
    }
  }
}

function writeStatus(context: CliCommandContext, status: StorageLifecycleStatus): void {
  context.io.writeLine(`Runs root: ${status.runsRoot}`);
  context.io.writeLine(`Lifecycle enabled: ${status.enabled ? "yes" : "no"}`);
  context.io.writeLine(`Hot runs: ${status.hotRuns}`);
  context.io.writeLine(`Archived runs: ${status.archivedRuns}`);
  context.io.writeLine(
    `Pinned runs: ${status.pinnedRuns.length ? status.pinnedRuns.join(", ") : "(none)"}`,
  );
  context.io.writeLine(`Tmp hot entries: ${status.tmpHotEntries}`);
  context.io.writeLine(`Tmp archived entries: ${status.tmpArchivedEntries}`);
  context.io.writeLine(`Reclaimed entries: ${status.reclaimedEntries}`);
  const breakdown = Object.entries(status.pendingActionBreakdown)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([kind, count]) => `${kind}: ${count}`)
    .join(", ");
  context.io.writeLine(
    `Pending actions: ${status.pendingActions}${breakdown.length ? ` (${breakdown})` : ""}`,
  );
  for (const cleaner of status.cleaners ?? []) {
    context.io.writeLine(
      `[${cleaner.ref}] ${cleaner.outcome}: ${cleaner.actions.length} actions, ${cleaner.skipped.length} skipped, ${cleaner.failures.length} failures${cleaner.summary === undefined ? "" : ` (${cleaner.summary})`}`,
    );
  }
}

function buildStatusMachinePayload(status: StorageLifecycleStatus): Record<string, unknown> {
  return {
    schemaVersion: 1,
    runsRoot: status.runsRoot,
    enabled: status.enabled,
    hotRuns: status.hotRuns,
    archivedRuns: status.archivedRuns,
    pinnedRuns: status.pinnedRuns,
    tmpHotEntries: status.tmpHotEntries,
    tmpArchivedEntries: status.tmpArchivedEntries,
    reclaimedEntries: status.reclaimedEntries,
    pendingActions: status.pendingActions,
    pendingActionBreakdown: status.pendingActionBreakdown,
    ...(status.warnings === undefined ? {} : { warnings: status.warnings }),
    cleaners: status.cleaners ?? [],
  };
}

function buildApplyMachinePayload(
  result: Awaited<ReturnType<typeof applyStorageLifecycle>>,
  dryRun: boolean,
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    dryRun,
    planned: result.planned,
    applied: dryRun ? [] : result.applied,
    failures: result.failures,
    warnings: result.warnings,
    cleaners: result.cleaners ?? [],
  };
}

function buildLockedMachinePayload(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    dryRun: false,
    skipped: "locked",
    planned: [],
    applied: [],
    failures: [],
    warnings: [],
    cleaners: [],
  };
}

function writeActions(
  context: CliCommandContext,
  actions: readonly StorageLifecycleAction[],
  verb: string,
): void {
  if (actions.length === 0) {
    context.io.writeLine(`${verb}: no storage lifecycle actions.`);
    return;
  }
  for (const action of actions) {
    const target = action.runId ?? action.target;
    const destination = action.destinationPath === undefined ? "" : ` -> ${action.destinationPath}`;
    context.io.writeLine(`${verb}: ${action.action} ${target}${destination} (${action.reason})`);
  }
}

function writeFailures(
  context: CliCommandContext,
  failures: readonly StorageLifecycleFailure[],
): void {
  for (const failure of failures) {
    context.io.writeError(`Failed: ${failure.action} ${failure.target}: ${failure.message}`);
  }
}

async function promptForStorageAction(
  context: CliCommandContext,
): Promise<StorageArgs["subcommand"] | undefined> {
  if (context.prompts === undefined) {
    return undefined;
  }
  const selection = await context.prompts.select("Storage action", [
    "status",
    "gc",
    "restore",
    "pin",
    "unpin",
    "delete",
  ]);
  return isStorageSubcommand(selection) ? selection : undefined;
}

async function promptForRunId(
  context: CliCommandContext,
  action: string,
): Promise<string | undefined> {
  return context.prompts?.text(`Run id to ${action}`);
}

function isStorageSubcommand(value: string): value is NonNullable<StorageArgs["subcommand"]> {
  return ["status", "gc", "restore", "pin", "unpin", "delete"].includes(value);
}
