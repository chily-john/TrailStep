import { setTimeout as sleep } from "node:timers/promises";

import {
  isPlainObject,
  listRunSummaries,
  type RunSummary,
  type RunSummaryStatus,
} from "@trailstep/core";

import {
  type CliCommand,
  type CliCommandContext,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { type ProjectWorkspace, projectWorkspace } from "../../../project/scope/scope.js";

const defaultIntervalMs = 1_000;

type FleetRunState = RunSummaryStatus | "waiting";

interface FleetWait {
  readonly branchId: string;
  readonly waitId: string;
  readonly stepId?: string;
  readonly kind?: "input" | "check";
  readonly message?: string;
  readonly retryAfterSeconds?: number;
  readonly requestFile?: string;
  readonly answerFile?: string;
}

interface FleetBranch {
  readonly branchId: string;
  readonly parentBranchId?: string;
  readonly requestedBranchId?: string;
  readonly workflowId?: string;
  readonly status?: string;
  readonly stepId?: string;
  readonly message?: string;
  readonly waitId?: string;
}

interface FleetFailure {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
  readonly retryable?: boolean;
}

interface FleetRun {
  readonly runId: string;
  readonly runDir: string;
  readonly workflowId?: string;
  readonly state: FleetRunState;
  readonly attention: boolean;
  readonly lastTimestamp?: string;
  readonly ownerPid?: number;
  readonly branchCount: number;
  readonly branches: readonly FleetBranch[];
  readonly waits: readonly FleetWait[];
  readonly failure?: FleetFailure;
  readonly warnings?: readonly string[];
}

interface FleetSnapshot {
  readonly generatedAt: string;
  readonly counts: {
    readonly total: number;
    readonly active: number;
    readonly waiting: number;
    readonly attention: number;
    readonly terminal: number;
  };
  readonly runs: readonly FleetRun[];
}

export interface PsCommandArgs {
  readonly json: boolean;
  readonly all: boolean;
  readonly watch: boolean;
  readonly intervalMs: number;
}

export const psCommand: CliCommand<PsCommandArgs> = {
  name: "ps",
  parseArgs(argv) {
    const flags = parseCommandFlags(argv.slice(1), {
      commandLabel: "trailstep ps",
      booleanFlags: COMMAND_FLAG_SPECS.ps.booleanFlags,
      valueFlags: COMMAND_FLAG_SPECS.ps.valueFlags,
    });
    const json = flags.json === "true";
    const watch = flags.watch === "true";
    if (json && watch) {
      throw new CliUsageError("Use --json without --watch; --json prints one snapshot.");
    }
    return {
      json,
      all: flags.all === "true",
      watch,
      intervalMs: parseIntervalMs(flags["interval-ms"]),
    };
  },
  async run(args, context) {
    const workspace = await projectWorkspace(context);
    if (args.json) {
      const snapshot = await buildFleetSnapshot({
        workspace,
        context,
        includeTerminal: args.all,
      });
      return emitMachineSuccess(context.io, snapshot);
    }

    if (!args.watch) {
      const snapshot = await buildFleetSnapshot({
        workspace,
        context,
        includeTerminal: args.all,
      });
      context.io.writeLine(formatFleetHuman(snapshot));
      return 0;
    }

    return await runWatchView(args, context, workspace);
  },
};

function parseIntervalMs(raw: string | undefined): number {
  if (raw === undefined) {
    return defaultIntervalMs;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new CliUsageError("--interval-ms must be a positive integer.");
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliUsageError("--interval-ms must be a positive integer.");
  }
  return parsed;
}

async function runWatchView(
  args: PsCommandArgs,
  context: CliCommandContext,
  workspace: ProjectWorkspace,
): Promise<number> {
  const signal = context.signal;
  let firstFrame = true;
  for (;;) {
    const snapshot = await buildFleetSnapshot({
      workspace,
      context,
      includeTerminal: args.all,
    });
    const frame = formatFleetHuman(snapshot);
    context.io.writeLine(firstFrame ? frame : `\u001b[2J\u001b[H${frame}`);
    firstFrame = false;
    if (isSignalAborted(signal)) {
      return 0;
    }
    try {
      await sleep(args.intervalMs, undefined, signal === undefined ? undefined : { signal });
    } catch (error) {
      if (isSignalAborted(signal) || isAbortError(error)) {
        return 0;
      }
      throw error;
    }
    if (isSignalAborted(signal)) {
      return 0;
    }
  }
}

async function buildFleetSnapshot(options: {
  readonly workspace: ProjectWorkspace;
  readonly context: CliCommandContext;
  readonly includeTerminal: boolean;
}): Promise<FleetSnapshot> {
  const summaries = await listRunSummaries({
    cwd: options.workspace.projectRoot,
    runsRoot: options.workspace.runsRoot,
  });
  const generatedAt = (options.context.runNameClock?.() ?? new Date()).toISOString();
  const runs = summaries
    .map(toFleetRun)
    .filter((run) => options.includeTerminal || !isTerminalState(run.state))
    .sort(compareFleetRuns);
  const counts = {
    total: runs.length,
    active: runs.filter((run) => run.state === "active").length,
    waiting: runs.filter((run) => run.state === "waiting").length,
    attention: runs.filter((run) => run.attention).length,
    terminal: runs.filter((run) => isTerminalState(run.state)).length,
  };
  return { generatedAt, counts, runs };
}

function toFleetRun(summary: RunSummary): FleetRun {
  const state = projectFleetState(summary);
  const branches = (summary.track?.branches ?? []).map(toFleetBranch);
  const waits = (summary.track?.branches ?? []).flatMap(toFleetWaits);
  const failure = readFleetFailure(summary);
  const warnings = [summary.warning, summary.trackWarning].filter(
    (value): value is string => value !== undefined,
  );
  return {
    runId: summary.runId,
    runDir: summary.runDir,
    ...(summary.workflowId === undefined ? {} : { workflowId: summary.workflowId }),
    state,
    attention: needsAttention(state),
    ...(summary.lastTimestamp === undefined ? {} : { lastTimestamp: summary.lastTimestamp }),
    ...(summary.track?.ownerPid === undefined ? {} : { ownerPid: summary.track.ownerPid }),
    branchCount: branches.length,
    branches,
    waits,
    ...(failure === undefined ? {} : { failure }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

function projectFleetState(summary: RunSummary): FleetRunState {
  if (summary.status !== "active") {
    return summary.status;
  }
  if (
    summary.track?.status === "waiting" ||
    summary.track?.branches.some((branch) => branch.status === "waiting") === true
  ) {
    return "waiting";
  }
  return "active";
}

function toFleetBranch(branch: NonNullable<RunSummary["track"]>["branches"][number]): FleetBranch {
  return {
    branchId: branch.branchId,
    ...(branch.parentBranchId === undefined ? {} : { parentBranchId: branch.parentBranchId }),
    ...(branch.requestedBranchId === undefined
      ? {}
      : { requestedBranchId: branch.requestedBranchId }),
    ...(branch.workflowId === undefined ? {} : { workflowId: branch.workflowId }),
    ...(branch.status === undefined ? {} : { status: branch.status }),
    ...(branch.latestStepId === undefined ? {} : { stepId: branch.latestStepId }),
    ...(branch.latestMessage === undefined ? {} : { message: branch.latestMessage }),
    ...(branch.wait === undefined ? {} : { waitId: branch.wait.waitId }),
  };
}

function toFleetWaits(branch: NonNullable<RunSummary["track"]>["branches"][number]): FleetWait[] {
  const wait = branch.wait;
  if (wait === undefined) {
    return [];
  }
  return [
    {
      branchId: branch.branchId,
      waitId: wait.waitId,
      ...(wait.stepId === undefined ? {} : { stepId: wait.stepId }),
      ...(wait.kind === undefined ? {} : { kind: wait.kind }),
      ...(wait.message === undefined ? {} : { message: wait.message }),
      ...(wait.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: wait.retryAfterSeconds }),
      ...(wait.artifactPaths?.requestFile === undefined
        ? {}
        : { requestFile: wait.artifactPaths.requestFile }),
      ...(wait.artifactPaths?.answerFile === undefined
        ? {}
        : { answerFile: wait.artifactPaths.answerFile }),
    },
  ];
}

function readFleetFailure(summary: RunSummary): FleetFailure | undefined {
  if (summary.track?.failure !== undefined) {
    return summary.track.failure;
  }
  const failure = summary.latestFailure?.event.payload.failure;
  if (!isPlainObject(failure) || typeof failure.message !== "string") {
    return undefined;
  }
  return {
    code: typeof failure.code === "string" ? failure.code : "workflow_failed",
    message: failure.message,
  };
}

function isTerminalState(state: FleetRunState): boolean {
  return (
    state === "completed" ||
    state === "blocked" ||
    state === "failed" ||
    state === "cancelled" ||
    state === "archived"
  );
}

function needsAttention(state: FleetRunState): boolean {
  return state === "waiting" || state === "stale" || state === "unknown";
}

function compareFleetRuns(left: FleetRun, right: FleetRun): number {
  return (
    stateRank(left.state) - stateRank(right.state) ||
    (right.lastTimestamp ?? "").localeCompare(left.lastTimestamp ?? "") ||
    left.runId.localeCompare(right.runId)
  );
}

function stateRank(state: FleetRunState): number {
  switch (state) {
    case "waiting":
      return 0;
    case "stale":
      return 1;
    case "unknown":
      return 2;
    case "active":
      return 3;
    case "failed":
      return 4;
    case "blocked":
      return 5;
    case "cancelled":
      return 6;
    case "completed":
      return 7;
    case "archived":
      return 8;
  }
}

function formatFleetHuman(snapshot: FleetSnapshot): string {
  const counts = snapshot.counts;
  const lines = [
    `TrailStep fleet — ${counts.total} shown (${counts.active} active, ${counts.waiting} waiting, ${counts.attention} attention, ${counts.terminal} terminal) — ${snapshot.generatedAt}`,
  ];
  if (snapshot.runs.length === 0) {
    lines.push("No runs to show.");
    return lines.join("\n");
  }

  const rows = snapshot.runs.map((run) => ({
    state: run.state,
    runId: truncate(run.runId, 48),
    workflow: truncate(run.workflowId ?? "-", 24),
    stage: truncate(formatStage(run), 34),
    wait: truncate(formatWait(run), 42),
    last: formatAge(run.lastTimestamp, snapshot.generatedAt),
  }));
  const columns = ["state", "runId", "workflow", "stage", "wait", "last"] as const;
  const headers = {
    state: "STATE",
    runId: "RUN",
    workflow: "WORKFLOW",
    stage: "BRANCH/STEP",
    wait: "WAIT",
    last: "LAST",
  } as const;
  const widths = Object.fromEntries(
    columns.map((column) => [
      column,
      Math.max(headers[column].length, ...rows.map((row) => row[column].length)),
    ]),
  ) as Record<(typeof columns)[number], number>;
  const formatRow = (
    row: Record<(typeof columns)[number], string>,
    labels: Record<(typeof columns)[number], string> = row,
  ): string =>
    columns
      .map((column) => labels[column].padEnd(widths[column]))
      .join("  ")
      .trimEnd();
  lines.push(formatRow(headers, headers));
  for (const row of rows) {
    lines.push(formatRow(row));
  }
  for (const run of snapshot.runs) {
    if (isTerminalState(run.state) || run.branches.length === 0) {
      continue;
    }
    lines.push(`  ${run.runId} branches: ${formatBranches(run.branches)}`);
  }
  return lines.join("\n");
}

function formatStage(run: FleetRun): string {
  const branch =
    run.branches.find((candidate) => candidate.status === "waiting") ??
    run.branches.find((candidate) => candidate.status === "running") ??
    run.branches.at(-1);
  if (branch === undefined) {
    return "-";
  }
  return branch.stepId === undefined
    ? `${branch.branchId} (${branch.status ?? "unknown"})`
    : `${branch.branchId} @ ${branch.stepId}`;
}

function formatWait(run: FleetRun): string {
  if (run.waits.length === 0) {
    return "-";
  }
  return run.waits
    .map((wait) => {
      const details = wait.message === undefined ? "" : ` "${truncate(wait.message, 30)}"`;
      return `${wait.branchId}:${wait.waitId}${details}`;
    })
    .join("; ");
}

function formatBranches(branches: readonly FleetBranch[]): string {
  return branches
    .map((branch) => {
      const state = branch.status === undefined ? "unknown" : branch.status;
      return branch.stepId === undefined
        ? `${branch.branchId}=${state}`
        : `${branch.branchId}=${state}@${branch.stepId}`;
    })
    .join(", ");
}

function formatAge(timestamp: string | undefined, nowIso: string): string {
  if (timestamp === undefined) {
    return "-";
  }
  const then = Date.parse(timestamp);
  const now = Date.parse(nowIso);
  if (!Number.isFinite(then) || !Number.isFinite(now)) {
    return timestamp;
  }
  const seconds = Math.max(0, Math.floor((now - then) / 1_000));
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.floor(hours / 24)}d ago`;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 3)}...`;
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { readonly name?: unknown }).name === "AbortError"
  );
}
