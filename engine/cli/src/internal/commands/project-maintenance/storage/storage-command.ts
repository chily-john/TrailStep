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
} from "../../../command-contract/command-contract.js";
import { loadTrailStepConfig } from "../../../project/config/config.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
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
}

const STORAGE_DRY_RUN_FLAG = COMMAND_FLAG_SPECS.storage.booleanFlags[0];

const USAGE = `Usage: trailstep storage <status|gc|restore|pin|unpin|delete> [options]

Commands:
  trailstep storage status
  trailstep storage gc ${STORAGE_DRY_RUN_FLAG}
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
      if (rest.length > 1 || (rest.length === 1 && rest[0] !== STORAGE_DRY_RUN_FLAG)) {
        throw new CliUsageError(`Usage: trailstep storage gc [${STORAGE_DRY_RUN_FLAG}]`);
      }
      return { subcommand, dryRun: rest[0] === STORAGE_DRY_RUN_FLAG };
    }
    if (subcommand === "status") {
      if (rest.length !== 0) {
        throw new CliUsageError("Usage: trailstep storage status");
      }
      return { subcommand };
    }
    if (rest.length !== 1 || !rest[0]) {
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

    if (selected === "status") {
      const status = await readStorageLifecycleStatus({
        cwd: workspace.projectRoot,
        runsRoot,
        policy,
      });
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
        });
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
        });
        renderLifecycleApply(context, result, false, policy.enabled);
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
        if (!recorded) {
          context.io.writeError("trailstep: could not record storage lifecycle state.");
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
      `[${cleaner.ref}] ${cleaner.outcome}: ${cleaner.actions.length} actions, ${cleaner.skipped.length} skipped, ${cleaner.failures.length} failures`,
    );
  }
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
