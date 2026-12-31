import {
  type authoring,
  classifyRunState,
  isBlockedWorkflowOutput,
  isPlainObject,
  listRunSummaries,
  type RunStateClassification,
  type RunSummary,
  type RunSummaryStatus,
  readEventsForRun,
  readWaitAnswerFile,
  readWaitQuestion,
  waitEventBranchId,
} from "@trailstep/core";

import type { CliCommandContext } from "../../../command-contract/command-contract.js";
import type { ProjectWorkspace } from "../../../project/scope/scope.js";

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
  readonly failure?: FleetFailure;
}

interface FleetFailure {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
  readonly retryable?: boolean;
  readonly stepId?: string;
}

type WaitEvent = authoring.Event;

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

export interface FleetSnapshot {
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

export async function buildFleetSnapshot(options: {
  readonly workspace: ProjectWorkspace;
  readonly context: CliCommandContext;
  readonly includeTerminal: boolean;
}): Promise<FleetSnapshot> {
  const summaries = await listRunSummaries({
    cwd: options.workspace.projectRoot,
    runsRoot: options.workspace.runsRoot,
  });
  const generatedAt = (options.context.runNameClock?.() ?? new Date()).toISOString();
  const runs = (await Promise.all(summaries.map(toFleetRun)))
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

async function toFleetRun(summary: RunSummary): Promise<FleetRun> {
  const trackBranches = summary.track?.branches ?? [];
  const branches = trackBranches.map(toFleetBranch);
  const classification = await classifyWaitingSummary(summary);
  const state = projectFleetState(summary, classification);
  const waits = projectFleetWaits(summary, state, classification);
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

/**
 * A summary collapses the classifier's `active` and `waiting` states into
 * `active`, so only a summary that may be waiting needs the canonical classifier
 * to disambiguate (for example cancellation-pending with a live lock stays
 * active, an incomplete live-locked trail stays active, and a wait.started-only
 * run is waiting).
 */
async function classifyWaitingSummary(
  summary: RunSummary,
): Promise<RunStateClassification | undefined> {
  if (summary.status !== "active" || summary.trackWarning !== undefined) {
    return undefined;
  }
  const mayBeWaiting =
    summary.track?.status === "waiting" ||
    summary.track?.branches.some((branch) => branch.status === "waiting") === true;
  if (!mayBeWaiting) {
    return undefined;
  }
  try {
    const events = await readEventsForRun(summary.runDir);
    return await classifyRunState({ runDir: summary.runDir, events });
  } catch {
    return undefined;
  }
}

function projectFleetState(
  summary: RunSummary,
  classification: RunStateClassification | undefined,
): FleetRunState {
  if (summary.status !== "active") {
    return summary.status;
  }
  // An incomplete bounded scan with a live lock is active in the classifier
  // before waiting is considered, so its track must not promote it to waiting.
  if (summary.trackWarning !== undefined) {
    return "active";
  }
  if (classification !== undefined) {
    switch (classification.state) {
      case "active":
        return "active";
      case "waiting":
        return "waiting";
      case "completed":
        return isBlockedWorkflowOutput(classification.terminalEvent?.payload.output)
          ? "blocked"
          : "completed";
      case "failed":
        return "failed";
      case "cancelled":
        return "cancelled";
      case "stale":
        return "stale";
      case "unknown":
        return "unknown";
    }
  }
  if (
    summary.track?.status === "waiting" ||
    summary.track?.branches.some((branch) => branch.status === "waiting") === true
  ) {
    return "waiting";
  }
  return "active";
}

function projectFleetWaits(
  summary: RunSummary,
  state: FleetRunState,
  classification: RunStateClassification | undefined,
): readonly FleetWait[] {
  if (state !== "waiting") {
    return [];
  }
  const trackBranches = summary.track?.branches ?? [];
  if (classification === undefined) {
    return trackBranches.flatMap(toFleetWaits);
  }
  return classification.pendingWaits.map((event) => toFleetWait(event, trackBranches));
}

function toFleetWait(
  event: WaitEvent,
  branches: NonNullable<RunSummary["track"]>["branches"],
): FleetWait {
  const branchId = waitEventBranchId(event);
  const waitId = typeof event.payload.waitId === "string" ? event.payload.waitId : "";
  const branchWait = branches.find(
    (branch) => branch.branchId === branchId && branch.wait?.waitId === waitId,
  )?.wait;
  const artifactPaths = isPlainObject(event.payload.artifactPaths)
    ? event.payload.artifactPaths
    : undefined;
  const requestFile =
    typeof artifactPaths?.requestFile === "string"
      ? artifactPaths.requestFile
      : branchWait?.artifactPaths.requestFile;
  const answerFile = readWaitAnswerFile(event) ?? branchWait?.artifactPaths.answerFile;
  const message = readWaitQuestion(event) ?? branchWait?.message;
  const stepId = event.stepId ?? branchWait?.stepId;
  const kind =
    event.payload.kind === "input" || event.payload.kind === "check"
      ? event.payload.kind
      : branchWait?.kind;
  const retryAfterSeconds =
    typeof event.payload.retryAfterSeconds === "number" &&
    Number.isFinite(event.payload.retryAfterSeconds)
      ? event.payload.retryAfterSeconds
      : branchWait?.retryAfterSeconds;
  return {
    branchId,
    waitId,
    ...(stepId === undefined ? {} : { stepId }),
    ...(kind === undefined ? {} : { kind }),
    ...(message === undefined ? {} : { message }),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    ...(requestFile === undefined ? {} : { requestFile }),
    ...(answerFile === undefined ? {} : { answerFile }),
  };
}

function toFleetBranch(branch: NonNullable<RunSummary["track"]>["branches"][number]): FleetBranch {
  const failure = toFleetFailure(branch.failure);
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
    ...(failure === undefined ? {} : { failure }),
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
  const latestFailure = summary.latestFailure;
  const latestStepId = latestFailure?.stepId ?? latestFailure?.event.stepId;
  const fromLatest =
    latestFailure === undefined
      ? undefined
      : toFleetFailure(latestFailure.event.payload.failure, latestStepId);
  const fromTrack = toFleetFailure(summary.track?.failure, latestStepId);
  if (fromTrack === undefined) {
    return fromLatest;
  }
  if (fromLatest === undefined) {
    return fromTrack;
  }
  return mergeFleetFailures(fromTrack, fromLatest);
}

function toFleetFailure(value: unknown, stepId?: string): FleetFailure | undefined {
  if (!isPlainObject(value) || typeof value.message !== "string") {
    return undefined;
  }
  return {
    code: typeof value.code === "string" ? value.code : "workflow_failed",
    message: value.message,
    ...(value.details === undefined ? {} : { details: value.details }),
    ...(typeof value.retryable === "boolean" ? { retryable: value.retryable } : {}),
    ...(stepId === undefined ? {} : { stepId }),
  };
}

function mergeFleetFailures(primary: FleetFailure, fallback: FleetFailure): FleetFailure {
  return {
    ...fallback,
    ...primary,
    ...(primary.details === undefined && fallback.details !== undefined
      ? { details: fallback.details }
      : {}),
    ...(primary.retryable === undefined && fallback.retryable !== undefined
      ? { retryable: fallback.retryable }
      : {}),
    ...(primary.stepId === undefined && fallback.stepId !== undefined
      ? { stepId: fallback.stepId }
      : {}),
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
    compareTimestampsDescending(left.lastTimestamp, right.lastTimestamp) ||
    left.runId.localeCompare(right.runId)
  );
}

function compareTimestampsDescending(left: string | undefined, right: string | undefined): number {
  const leftMs = left === undefined ? Number.NaN : Date.parse(left);
  const rightMs = right === undefined ? Number.NaN : Date.parse(right);
  const leftValid = Number.isFinite(leftMs);
  const rightValid = Number.isFinite(rightMs);
  if (leftValid && rightValid) {
    return rightMs - leftMs;
  }
  if (leftValid !== rightValid) {
    return leftValid ? -1 : 1;
  }
  const leftText = left ?? "";
  const rightText = right ?? "";
  return leftText < rightText ? 1 : leftText > rightText ? -1 : 0;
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

export function formatFleetHuman(snapshot: FleetSnapshot): string {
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
    if (!isTerminalState(run.state) && run.branches.length > 0) {
      lines.push(`  ${run.runId} branches: ${formatBranches(run.branches)}`);
    }
    if (run.failure !== undefined) {
      lines.push(`  ${run.runId} failure: ${formatFailure(run.failure)}`);
    }
    for (const branch of run.branches) {
      if (branch.failure !== undefined) {
        lines.push(
          `  ${run.runId} branch ${branch.branchId} failure: ${formatFailure(branch.failure)}`,
        );
      }
    }
    for (const warning of run.warnings ?? []) {
      lines.push(`  ${run.runId} warning: ${warning}`);
    }
  }
  return lines.join("\n");
}

function formatFailure(failure: FleetFailure): string {
  const step = failure.stepId === undefined ? "" : `step ${failure.stepId}: `;
  const retryable =
    failure.retryable === undefined ? "" : failure.retryable ? " (retryable)" : " (not retryable)";
  const details =
    failure.details === undefined ? "" : ` details=${JSON.stringify(failure.details)}`;
  return `${step}${failure.code}: ${failure.message}${retryable}${details}`;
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
