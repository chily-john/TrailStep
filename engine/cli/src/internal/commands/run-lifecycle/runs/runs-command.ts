import {
  isPlainObject,
  listRunSummaries,
  type RunSummary,
  selectRecentFailedRunSummaries,
} from "@trailstep/core";
import {
  type CliCommand,
  type CliCommandContext,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import { runStorageLifecycleIfDue } from "../../../project/storage-lifecycle/storage-lifecycle.js";

export const runsCommand: CliCommand<{ readonly json: boolean }> = {
  name: "runs",
  parseArgs(argv) {
    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep runs",
      booleanFlags: COMMAND_FLAG_SPECS.runs.booleanFlags,
    });
    return { json: flags.json === "true" };
  },
  async run(args, context) {
    const workspace = await projectWorkspace(context);
    await runStorageLifecycleIfDue({
      projectRoot: workspace.projectRoot,
      entry: "runs",
      runsRoot: workspace.runsRoot,
      homeDir: workspace.homeDir,
      warn: args.json ? () => undefined : (line) => context.io.writeError(line),
    });
    const summaries = await listRunSummaries({
      cwd: workspace.projectRoot,
      runsRoot: workspace.runsRoot,
    });
    if (args.json) {
      return emitMachineSuccess(context.io, summaries);
    }

    const activeRuns = summaries.filter((summary) => summary.status === "active");
    const recentFailedRuns = selectRecentFailedRunSummaries(summaries);

    writeSection(context, "Active runs:", activeRuns);
    writeSection(context, "Recent failed runs (last 7 days):", recentFailedRuns);
    writeSection(context, "All runs:", summaries);

    for (const warning of summaries.flatMap((summary) =>
      [summary.warning, summary.trackWarning].filter(
        (value): value is string => value !== undefined,
      ),
    )) {
      context.io.writeError(warning);
    }

    return 0;
  },
};

function writeSection(
  context: CliCommandContext,
  heading: string,
  summaries: readonly RunSummary[],
): void {
  context.io.writeLine(heading);

  if (summaries.length === 0) {
    context.io.writeLine("  (none)");
    return;
  }

  for (const summary of summaries) {
    context.io.writeLine(`  - ${formatRunSummary(summary)}`);
  }
}

function formatRunSummary(summary: RunSummary): string {
  const fields = [
    `${summary.runId} [${summary.status}]`,
    summary.workflowId,
    summary.lastTimestamp,
    formatFailureContext(summary),
    formatTrackContext(summary),
  ].filter(Boolean);

  return fields.join(" | ");
}

function formatTrackContext(summary: RunSummary): string | undefined {
  const track = summary.track;
  if (track === undefined) {
    return undefined;
  }

  const counts = new Map<string, number>();
  for (const branch of track.branches) {
    const status = branch.status ?? "unknown";
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const countText = [...counts.entries()].map(([status, count]) => `${count} ${status}`).join(", ");
  const interestingBranches = track.branches.filter(
    (branch) =>
      branch.status === "failed" || branch.status === "waiting" || branch.output !== undefined,
  );
  const branchText = interestingBranches
    .map((branch) => {
      const details = [
        branch.branchId,
        branch.status,
        readFailureMessage(branch.failure),
        branch.latestMessage,
      ].filter(Boolean);
      return details.join(" ");
    })
    .join("; ");

  return [`track ${track.status}`, countText, branchText].filter(Boolean).join(" | ");
}

function formatFailureContext(summary: RunSummary): string | undefined {
  const failure = summary.latestFailure;
  if (!failure) {
    return undefined;
  }

  const failureMessage = readFailureMessage(failure.event.payload.failure);
  return [failure.stepId ? `step ${failure.stepId}` : failure.event.type, failureMessage]
    .filter(Boolean)
    .join(": ");
}

function readFailureMessage(failure: unknown): string | undefined {
  if (!isPlainObject(failure)) {
    return undefined;
  }

  const message = failure.message;
  return typeof message === "string" && message ? message : undefined;
}
