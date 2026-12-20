import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Event } from "../../../contracts/events/events.types.js";
import type { RunState, RunStateBranch } from "../../../contracts/run-state/run-state.types.js";
import { errorMessage, isNodeError } from "../../../json/json.js";
import {
  archiveManifestPath,
  archiveManifestRunIdFromEntry,
  archivePayloadPath,
  defaultRunsRoot,
  isArchiveManifestEntry,
  isReservedRunsRootEntry,
  parseArchiveManifest,
  storageArchiveDir,
} from "../artifacts/artifacts.js";
import {
  findLifecycleCycleStartIndex,
  findLifecycleTerminalEvent,
  readEventTailBounded,
} from "../events/events.js";
import { type RunLock, readRunLock } from "../run-lock/run-lock.js";
import { deriveRunState } from "../run-state/run-state.js";
import { classifyRunState, type RunStateClassification } from "./classify-run-state.js";
import {
  type LatestUnresolvedFailure,
  selectLatestUnresolvedFailure,
} from "./latest-unresolved-failure.js";

/**
 * Public shape of the folded track view carried by `RunSummary.track`. The
 * field types reuse the run-state contract rather than restating loose copies.
 */
interface TrackSummary {
  readonly runId: RunState["runId"];
  readonly status: RunState["status"];
  readonly workflowId?: RunState["workflowId"];
  readonly workers?: number;
  readonly ownerPid?: RunState["ownerPid"];
  readonly failurePolicy?: RunState["failurePolicy"];
  readonly rootBranchId?: RunState["rootBranchId"];
  readonly terminalBranchId?: RunState["terminalBranchId"];
  readonly terminalKind?: RunState["terminalKind"];
  readonly terminalOutput?: RunState["terminalOutput"];
  readonly failure?: RunState["failure"];
  readonly splitOccurred?: RunState["splitOccurred"];
  readonly branches: readonly BranchSummary[];
}

/** Public shape of one folded branch view inside `TrackSummary.branches`. */
interface BranchSummary {
  readonly branchId: RunStateBranch["branchId"];
  readonly requestedBranchId?: RunStateBranch["requestedBranchId"];
  readonly parentBranchId?: RunStateBranch["parentBranchId"];
  readonly status?: RunStateBranch["status"];
  readonly workflowId?: RunStateBranch["workflowId"];
  readonly latestStepIndex?: RunStateBranch["latestStepIndex"];
  readonly latestStepId?: RunStateBranch["latestStepId"];
  readonly latestMessage?: RunStateBranch["message"];
  readonly wait?: RunStateBranch["wait"];
  readonly failure?: RunStateBranch["failure"];
  readonly output?: RunStateBranch["output"];
}

export type RunSummaryStatus =
  | "active"
  | "completed"
  | "failed"
  | "cancelled"
  | "archived"
  | "stale"
  | "unknown";

export interface RunSummary {
  readonly runId: string;
  readonly runDir: string;
  readonly status: RunSummaryStatus;
  readonly workflowId?: string;
  readonly lastTimestamp?: string;
  readonly latestFailure?: LatestUnresolvedFailure;
  readonly track?: TrackSummary;
  readonly trackWarning?: string;
  readonly warning?: string;
  /** True when the track still says "running" but its owner process is gone. */
  readonly stale?: boolean;
}

/** Byte cap for one run summary's bounded backwards tail read. */
const SUMMARY_TAIL_MAX_BYTES = 64 * 1024;

/** Default total call bound: at most 500 hot/archived entries in 2 seconds. */
const DEFAULT_SUMMARY_MAX_RUNS = 500;
const DEFAULT_SUMMARY_DEADLINE_MS = 2_000;

interface SummaryEventRead {
  readonly events: readonly Event[];
  readonly complete: boolean;
}

export async function listRunSummaries(options: {
  readonly cwd: string;
  readonly runsRoot?: string;
  readonly limits?: {
    readonly maxRuns?: number;
    readonly deadlineMs?: number;
  };
}): Promise<RunSummary[]> {
  const runsRoot = options.runsRoot ?? defaultRunsRoot(options.cwd);
  const maxRuns = Math.max(0, Math.floor(options.limits?.maxRuns ?? DEFAULT_SUMMARY_MAX_RUNS));
  const deadlineMs = Math.max(0, options.limits?.deadlineMs ?? DEFAULT_SUMMARY_DEADLINE_MS);
  const deadlineAt = Date.now() + deadlineMs;
  let scannedRuns = 0;

  let entries: Dirent[];
  try {
    entries = await readdir(runsRoot, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }

    throw error;
  }

  const summaries: RunSummary[] = [];
  const runEntries = entries
    .filter((entry) => entry.isDirectory() && !isReservedRunsRootEntry(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of runEntries) {
    if (scannedRuns >= maxRuns || Date.now() >= deadlineAt) {
      break;
    }
    scannedRuns += 1;

    const runId = entry.name;
    const runDir = join(runsRoot, runId);

    try {
      const eventRead = await readSummaryEvents(runDir);
      summaries.push(
        await summarizeReadableRun({
          runId,
          runDir,
          events: eventRead.events,
          eventsComplete: eventRead.complete,
        }),
      );
    } catch (error) {
      summaries.push({
        runId,
        runDir,
        status: "unknown",
        warning: `Warning: Could not read run ${runId}: ${errorMessage(error)}`,
      });
    }
  }

  const remainingRuns = maxRuns - scannedRuns;
  if (remainingRuns > 0 && Date.now() < deadlineAt) {
    summaries.push(
      ...(await listArchivedRunSummaries(runsRoot, { maxRuns: remainingRuns, deadlineAt })),
    );
  }

  return summaries.sort(newestFirst);
}

export function selectRecentFailedRunSummaries(
  summaries: readonly RunSummary[],
  options: { readonly now?: Date } = {},
): RunSummary[] {
  const cutoffMs = (options.now ?? new Date()).getTime() - 7 * 24 * 60 * 60 * 1000;

  return summaries
    .filter((summary) => {
      // Status is a projection of the run state, not the failure record: a
      // waiting or stale run that recorded an unresolved failure must still be
      // discoverable under "Recent failed runs" while its status stays honest.
      if (!summary.latestFailure) {
        return false;
      }

      const failureTime = Date.parse(summary.latestFailure.event.timestamp);
      return Number.isFinite(failureTime) && failureTime >= cutoffMs;
    })
    .sort(newestFirst)
    .slice(0, 10);
}

export function newestFirst(left: RunSummary, right: RunSummary): number {
  return (
    compareTimestampDescending(left.lastTimestamp, right.lastTimestamp) ||
    left.runId.localeCompare(right.runId)
  );
}

async function summarizeReadableRun(options: {
  readonly runId: string;
  readonly runDir: string;
  readonly events: readonly Event[];
  readonly eventsComplete: boolean;
}): Promise<RunSummary> {
  const lock = await readRunLock(options.runDir);
  // The trail is the only truth: rebuild the summary's track view from the
  // fold instead of reading the deleted snapshot artifacts.
  const track = trackSummaryFromFold(
    options.runId,
    deriveRunState(options.events),
    lock,
    options.events,
  );
  const trackFields = {
    track,
    ...(options.eventsComplete
      ? {}
      : {
          trackWarning: `Warning: Run ${options.runId} event trail exceeded the ${SUMMARY_TAIL_MAX_BYTES}-byte summary tail bound; earlier events were omitted and track branches may be incomplete.`,
        }),
  };

  if (options.events.length === 0) {
    return await summarizeEventlessRun(options, trackFields);
  }

  // A reopened run is judged only by its current lifecycle cycle. Both the
  // terminal status and the unresolved failure must come from that window: an
  // old cycle's failure would otherwise make a resumed running run look failed
  // even after `workflow.resumed` / `workflow.retryStarted`.
  const cycleStartIndex = findLifecycleCycleStartIndex(options.events);
  const cycleEvents = options.events.slice(cycleStartIndex);
  const unresolvedFailure = selectLatestUnresolvedFailure(options.events, {
    fromIndex: cycleStartIndex,
  });
  // An interrupted `step.started` is retry metadata, not a recorded failure. A
  // live run must not be summarized as failed merely because its current step
  // has not finished yet; only an actual failed event becomes latestFailure.
  const latestFailure =
    unresolvedFailure !== undefined &&
    (unresolvedFailure.event.type === "step.failed" ||
      unresolvedFailure.event.type === "workflow.failed")
      ? unresolvedFailure
      : undefined;
  const terminalStatus = findLifecycleTerminalEvent(cycleEvents)?.state;
  const lastEvent = options.events.at(-1);
  const workflowId =
    lastEvent?.workflowId ?? options.events.find((event) => event.workflowId)?.workflowId;

  if (terminalStatus === "completed" || terminalStatus === "cancelled") {
    return {
      ...options,
      ...trackFields,
      status: terminalStatus,
      workflowId,
      lastTimestamp: lastEvent?.timestamp,
    };
  }

  if (terminalStatus === "failed") {
    return {
      ...options,
      ...trackFields,
      status: "failed",
      workflowId: latestFailure?.workflowId ?? workflowId,
      lastTimestamp: latestFailure?.event.timestamp ?? lastEvent?.timestamp,
      ...(latestFailure === undefined ? {} : { latestFailure }),
    };
  }

  // Every other eventful run projects the one canonical classifier, so a
  // recorded `step.failed` is failure detail (latestFailure) and never decides
  // the run state: a live or wait-parked run must not look terminal.
  const classification = await classifyRunState({
    runDir: options.runDir,
    events: options.events,
    eventsComplete: options.eventsComplete,
    lock: lock ?? null,
  });

  return {
    ...options,
    ...trackFields,
    status: projectSummaryStatus(classification.state),
    workflowId,
    lastTimestamp: lastEvent?.timestamp,
    ...(latestFailure === undefined ? {} : { latestFailure }),
    ...staleProjectionFields(options.runId, classification),
  };
}

/**
 * An event-less run has no durable event record to project, so the classifier
 * decides from the (empty) trail plus the run lock. A live lock is `active`;
 * otherwise the state is `unknown`.
 */
async function summarizeEventlessRun(
  options: {
    readonly runId: string;
    readonly runDir: string;
    readonly events: readonly Event[];
    readonly eventsComplete: boolean;
  },
  trackFields: { readonly track?: TrackSummary; readonly trackWarning?: string },
): Promise<RunSummary> {
  const classification = await classifyRunState({
    runDir: options.runDir,
    events: options.events,
    eventsComplete: options.eventsComplete,
  });

  return {
    ...options,
    ...trackFields,
    status: projectSummaryStatus(classification.state),
    ...(classification.workflowId === undefined ? {} : { workflowId: classification.workflowId }),
    ...staleProjectionFields(options.runId, classification),
  };
}

/** Summary vocabulary: a wait-parked run is still live to a run summary. */
function projectSummaryStatus(state: RunStateClassification["state"]): RunSummaryStatus {
  switch (state) {
    case "waiting":
    case "active":
      return "active";
    case "stale":
      return "stale";
    case "unknown":
      return "unknown";
    case "completed":
    case "failed":
    case "cancelled":
      return state;
  }
}

/**
 * The classifier can see a stale owner that the summary's own track read did
 * not (for example after a read failure); keep the stale flag and use the
 * classifier's reason as the warning in that case.
 */
function staleProjectionFields(
  runId: string,
  classification: RunStateClassification,
): { readonly stale?: true; readonly warning?: string } {
  if (classification.state !== "stale") {
    return {};
  }

  const message = classification.diagnostics.find(
    (diagnostic) => diagnostic.code === "stale-owner",
  )?.message;

  return {
    stale: true,
    ...(message === undefined ? {} : { warning: `Warning: Run ${runId} is orphaned — ${message}` }),
  };
}

/**
 * Read the bounded backwards tail through the run's start so a reopen still
 * carries the pre-reopen branch/wait state the fold needs; the byte cap keeps a
 * long trail fail-closed (and warned) instead of O(trail).
 */
async function readSummaryEvents(runDir: string): Promise<SummaryEventRead> {
  const read = await readEventTailBounded({
    eventsFile: join(runDir, "events.jsonl"),
    maxBytes: SUMMARY_TAIL_MAX_BYTES,
    stop: (event) => event.type === "workflow.started",
  });
  if (read.status === "missing") {
    return { events: [], complete: true };
  }
  if (read.status === "unreadable") {
    throw new Error(`Could not read the event trail for ${runDir}.`);
  }
  return { events: read.events, complete: read.complete };
}

/** Rebuild the public track summary view from the folded run state. */
function trackSummaryFromFold(
  runId: string,
  state: RunState,
  lock: RunLock | undefined,
  events: readonly Event[],
): TrackSummary {
  const workflowId = state.workflowId ?? events.find((event) => event.workflowId)?.workflowId;
  return {
    runId,
    status: state.status,
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(lock === undefined ? {} : { ownerPid: lock.pid }),
    failurePolicy: state.failurePolicy,
    rootBranchId: state.rootBranchId,
    ...(state.terminalBranchId === undefined ? {} : { terminalBranchId: state.terminalBranchId }),
    ...(state.terminalKind === undefined ? {} : { terminalKind: state.terminalKind }),
    ...(state.terminalOutput === undefined ? {} : { terminalOutput: state.terminalOutput }),
    ...(state.failure === undefined ? {} : { failure: state.failure }),
    splitOccurred: state.splitOccurred,
    branches: state.branches.map((branch) => ({
      branchId: branch.branchId,
      ...(branch.requestedBranchId === undefined
        ? {}
        : { requestedBranchId: branch.requestedBranchId }),
      ...(branch.parentBranchId === undefined ? {} : { parentBranchId: branch.parentBranchId }),
      status: branch.status,
      workflowId: branch.workflowId,
      latestStepIndex: branch.latestStepIndex,
      ...(branch.latestStepId === undefined ? {} : { latestStepId: branch.latestStepId }),
      ...(branch.message === undefined ? {} : { latestMessage: branch.message }),
      ...(branch.wait === undefined ? {} : { wait: branch.wait }),
      ...(branch.failure === undefined ? {} : { failure: branch.failure }),
      output: branch.output,
    })),
  };
}

async function listArchivedRunSummaries(
  runsRoot: string,
  limits: { readonly maxRuns: number; readonly deadlineAt: number },
): Promise<RunSummary[]> {
  const archiveDir = storageArchiveDir(runsRoot);
  let entries: Dirent[];
  try {
    entries = await readdir(archiveDir, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const summaries: RunSummary[] = [];
  let scannedRuns = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !isArchiveManifestEntry(entry.name)) {
      continue;
    }
    if (scannedRuns >= limits.maxRuns || Date.now() >= limits.deadlineAt) {
      break;
    }
    scannedRuns += 1;
    const entryRunId = archiveManifestRunIdFromEntry(entry.name);
    if (entryRunId === undefined) {
      continue;
    }
    try {
      const text = await readFile(archiveManifestPath(runsRoot, entryRunId), "utf8");
      const parsed = parseArchiveManifest(entry.name, entryRunId, text);
      if (parsed.problem !== undefined || parsed.manifest === undefined) {
        summaries.push({
          runId: entryRunId,
          runDir: archiveManifestPath(runsRoot, entryRunId),
          status: "unknown",
          warning: `Warning: Could not read archived run manifest ${entry.name}: ${parsed.problem?.message ?? "archive manifest could not be read."}`,
        });
        continue;
      }
      const manifest = parsed.manifest;
      summaries.push({
        runId: manifest.runId,
        runDir: archivePayloadPath(runsRoot, manifest.runId),
        status: "archived",
        ...(manifest.workflowId === undefined ? {} : { workflowId: manifest.workflowId }),
        ...(manifest.lastTimestamp === undefined ? {} : { lastTimestamp: manifest.lastTimestamp }),
      });
    } catch (error) {
      summaries.push({
        runId: entryRunId,
        runDir: archiveManifestPath(runsRoot, entryRunId),
        status: "unknown",
        warning: `Warning: Could not read archived run manifest ${entry.name}: ${errorMessage(error)}`,
      });
    }
  }
  return summaries;
}

function compareTimestampDescending(left: string | undefined, right: string | undefined): number {
  const leftTime = left ? Date.parse(left) : Number.NEGATIVE_INFINITY;
  const rightTime = right ? Date.parse(right) : Number.NEGATIVE_INFINITY;
  return rightTime - leftTime;
}
