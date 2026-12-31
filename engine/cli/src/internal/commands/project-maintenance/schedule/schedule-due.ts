import { generateRunName, listRunSummaries, type RunSummary } from "@trailstep/core";

import { CliCommandError } from "../../../command-contract/command-contract.js";
import {
  type ResolveWorkflowReferenceOptions,
  resolveWorkflowReference,
  workflowNotFoundCommandError,
} from "../../../workflows/resolution/resolution.js";
import { workflowInputFailure } from "../../input/input.js";
import {
  parseScheduleIntervalMs,
  type ScheduleDefinition,
  type SchedulesDocument,
  type SchedulesStateDocument,
} from "./schedule-schema.js";
import { type ScheduleStartRunner, startScheduleRunInBackground } from "./schedule-start.js";
import {
  acquireScheduleLock,
  readSchedulesState,
  releaseScheduleLockHandle,
  writeSchedulesState,
} from "./schedule-state.js";
import { readSchedulesDocument } from "./schedule-store.js";

const MAX_SCHEDULE_STARTS_PER_INVOCATION = 4;
const SUMMARY_LIMITS = { maxRuns: 200, deadlineMs: 2_000 } as const;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u;

export interface ScheduleDueOptions {
  readonly projectRoot: string;
  readonly runsRoot: string;
  readonly invocationCwd: string;
  readonly homeDir: string;
  readonly now: Date;
  readonly dryRun: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runner?: ScheduleStartRunner;
  readonly cliEntry?: string;
  readonly verifyStartTimeoutMs?: number;
  readonly randomSuffix?: () => string;
}

export interface ScheduleDuePayload {
  readonly now: string;
  readonly dryRun: boolean;
  readonly due: readonly {
    readonly id: string;
    readonly workflow: string;
    readonly dueAt: string;
    readonly nextDueAt: string;
  }[];
  readonly started: readonly {
    readonly id: string;
    readonly workflow: string;
    readonly runName: string;
  }[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  readonly nextDue: readonly { readonly id: string; readonly nextDueAt: string }[];
  readonly warnings?: readonly string[];
}

export interface ScheduleDueResult {
  readonly payload: ScheduleDuePayload;
  readonly warnings: readonly string[];
}

export function parseScheduleNow(raw: string | undefined): Date {
  if (raw === undefined) {
    return new Date();
  }
  if (!ISO_TIMESTAMP.test(raw)) {
    throw new CliCommandError(
      "schedule_invalid_now",
      `Invalid --now value: ${raw}. Expected an ISO 8601 timestamp such as 2026-01-01T00:00:00Z.`,
      { details: { value: raw } },
    );
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new CliCommandError(
      "schedule_invalid_now",
      `Invalid --now value: ${raw}. Expected an ISO 8601 timestamp such as 2026-01-01T00:00:00Z.`,
      { details: { value: raw } },
    );
  }
  return new Date(ms);
}

interface ScheduleSnapshotEntry {
  readonly definition: ScheduleDefinition;
  readonly intervalMs: number;
  readonly lastStartedAt?: string;
  readonly lastRunId?: string;
  readonly active: boolean;
  readonly dueAtMs: number;
  readonly due: boolean;
}

interface ScheduleSnapshot {
  readonly entries: readonly ScheduleSnapshotEntry[];
  readonly due: readonly ScheduleSnapshotEntry[];
  readonly eligible: readonly ScheduleSnapshotEntry[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

function buildSnapshot(
  document: SchedulesDocument,
  state: SchedulesStateDocument,
  summaries: readonly RunSummary[],
  nowMs: number,
): ScheduleSnapshot {
  const statusByRunId = new Map(summaries.map((summary) => [summary.runId, summary.status]));
  const entries: ScheduleSnapshotEntry[] = [];
  const skipped: { id: string; reason: string }[] = [];

  for (const definition of [...document.schedules].sort((left, right) =>
    left.id.localeCompare(right.id),
  )) {
    const interval = parseScheduleIntervalMs(definition.every);
    if (!interval.ok) {
      throw new CliCommandError("schedules_invalid", interval.message, {
        details: { path: `schedules.${definition.id}.every` },
      });
    }
    const stateEntry = state.schedules[definition.id];
    const lastStartedAt = stateEntry?.lastStartedAt;
    const lastRunId = stateEntry?.lastRunId;
    const active = lastRunId !== undefined && statusByRunId.get(lastRunId) === "active";
    const lastStartedAtMs = lastStartedAt === undefined ? undefined : Date.parse(lastStartedAt);
    const dueAtMs =
      lastStartedAtMs === undefined || !Number.isFinite(lastStartedAtMs)
        ? nowMs
        : lastStartedAtMs + interval.ms;
    const due = definition.enabled && nowMs >= dueAtMs;
    entries.push({
      definition,
      intervalMs: interval.ms,
      ...(lastStartedAt === undefined ? {} : { lastStartedAt }),
      ...(lastRunId === undefined ? {} : { lastRunId }),
      active,
      dueAtMs,
      due,
    });
    if (!definition.enabled) {
      skipped.push({ id: definition.id, reason: "disabled" });
    } else if (due && active) {
      skipped.push({ id: definition.id, reason: "active-run" });
    }
  }

  const due = entries.filter((entry) => entry.due);
  const eligible = due.filter((entry) => !entry.active);
  return { entries, due, eligible, skipped };
}

async function validateDueCandidates(
  due: readonly ScheduleSnapshotEntry[],
  resolveOptions: ResolveWorkflowReferenceOptions,
): Promise<ReadonlyMap<string, Awaited<ReturnType<typeof resolveWorkflowReference>>>> {
  const resolved = new Map<string, Awaited<ReturnType<typeof resolveWorkflowReference>>>();
  for (const entry of due) {
    const reference = await resolveWorkflowReference(entry.definition.workflow, resolveOptions);
    if (reference === undefined) {
      throw await workflowNotFoundCommandError(entry.definition.workflow, resolveOptions);
    }
    const inputFailure = workflowInputFailure(reference.workflow, entry.definition.input);
    if (inputFailure !== undefined) {
      throw new CliCommandError("validation_failed", inputFailure.message, {
        details: inputFailure.details,
      });
    }
    resolved.set(entry.definition.id, reference);
  }
  return resolved;
}

function buildPayload(options: {
  readonly now: Date;
  readonly dryRun: boolean;
  readonly snapshot: ScheduleSnapshot;
  readonly finalState: SchedulesStateDocument;
  readonly started: readonly { id: string; workflow: string; runName: string }[];
  readonly warnings: readonly string[];
}): ScheduleDuePayload {
  const nowMs = options.now.getTime();
  const nextDueById = new Map<string, string>();
  const nextDue: { id: string; nextDueAt: string }[] = [];
  for (const entry of options.snapshot.entries) {
    if (!entry.definition.enabled) {
      continue;
    }
    const stateEntry = options.finalState.schedules[entry.definition.id];
    const lastStartedAtMs =
      stateEntry === undefined ? undefined : Date.parse(stateEntry.lastStartedAt);
    const nextDueMs =
      lastStartedAtMs === undefined || !Number.isFinite(lastStartedAtMs)
        ? nowMs
        : lastStartedAtMs + entry.intervalMs;
    const nextDueAt = new Date(nextDueMs).toISOString();
    nextDueById.set(entry.definition.id, nextDueAt);
    nextDue.push({ id: entry.definition.id, nextDueAt });
  }
  const due = options.snapshot.due.map((entry) => ({
    id: entry.definition.id,
    workflow: entry.definition.workflow,
    dueAt: new Date(entry.dueAtMs).toISOString(),
    nextDueAt: nextDueById.get(entry.definition.id) ?? new Date(entry.dueAtMs).toISOString(),
  }));
  return {
    now: options.now.toISOString(),
    dryRun: options.dryRun,
    due,
    started: options.started,
    skipped: options.snapshot.skipped,
    nextDue,
    ...(options.warnings.length > 0 ? { warnings: options.warnings } : {}),
  };
}

function applyMaxStarts(
  snapshot: ScheduleSnapshot,
  skipped: readonly { readonly id: string; readonly reason: string }[],
): readonly { readonly id: string; readonly reason: string }[] {
  const maxSkipped = snapshot.eligible
    .slice(MAX_SCHEDULE_STARTS_PER_INVOCATION)
    .map((entry) => ({ id: entry.definition.id, reason: "max-starts" }));
  return [...skipped, ...maxSkipped].sort((left, right) =>
    left.id === right.id
      ? left.reason.localeCompare(right.reason)
      : left.id.localeCompare(right.id),
  );
}

export async function runScheduleDue(options: ScheduleDueOptions): Promise<ScheduleDueResult> {
  const document = await readSchedulesDocument(options.projectRoot);
  if (document === undefined) {
    const warnings: string[] = [];
    const payload = buildPayload({
      now: options.now,
      dryRun: options.dryRun,
      snapshot: { entries: [], due: [], eligible: [], skipped: [] },
      finalState: { schemaVersion: 1, schedules: {} },
      started: [],
      warnings,
    });
    return { payload, warnings };
  }

  const resolveOptions: ResolveWorkflowReferenceOptions = {
    cwd: options.invocationCwd,
    projectRoot: options.projectRoot,
    homeDir: options.homeDir,
  };

  if (options.dryRun) {
    const stateRead = await readSchedulesState(options.projectRoot);
    const summaries = await listRunSummaries({
      cwd: options.projectRoot,
      runsRoot: options.runsRoot,
      limits: SUMMARY_LIMITS,
    });
    const snapshot = buildSnapshot(document, stateRead.state, summaries, options.now.getTime());
    await validateDueCandidates(snapshot.due, resolveOptions);
    const warnings = stateRead.warning === undefined ? [] : [stateRead.warning];
    const payload = buildPayload({
      now: options.now,
      dryRun: true,
      snapshot: { ...snapshot, skipped: applyMaxStarts(snapshot, snapshot.skipped) },
      finalState: stateRead.state,
      started: [],
      warnings,
    });
    return { payload, warnings };
  }

  const initialRead = await readSchedulesState(options.projectRoot);
  const initialSummaries = await listRunSummaries({
    cwd: options.projectRoot,
    runsRoot: options.runsRoot,
    limits: SUMMARY_LIMITS,
  });
  const initialSnapshot = buildSnapshot(
    document,
    initialRead.state,
    initialSummaries,
    options.now.getTime(),
  );
  if (initialSnapshot.eligible.length === 0) {
    await validateDueCandidates(initialSnapshot.due, resolveOptions);
    const warnings = initialRead.warning === undefined ? [] : [initialRead.warning];
    const payload = buildPayload({
      now: options.now,
      dryRun: false,
      snapshot: {
        ...initialSnapshot,
        skipped: applyMaxStarts(initialSnapshot, initialSnapshot.skipped),
      },
      finalState: initialRead.state,
      started: [],
      warnings,
    });
    return { payload, warnings };
  }

  let lock: Awaited<ReturnType<typeof acquireScheduleLock>>;
  try {
    lock = await acquireScheduleLock({ projectRoot: options.projectRoot, lockClock: options.now });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliCommandError(
      "schedule_lock_error",
      `Could not acquire the schedule lock: ${message}`,
    );
  }
  if (lock === undefined) {
    throw new CliCommandError(
      "schedule_lock_error",
      "Another schedule due invocation holds the lock; no schedules were started.",
    );
  }

  try {
    const lockedDocument = await readSchedulesDocument(options.projectRoot);
    if (lockedDocument === undefined) {
      const warnings: string[] = [];
      const payload = buildPayload({
        now: options.now,
        dryRun: false,
        snapshot: { entries: [], due: [], eligible: [], skipped: [] },
        finalState: { schemaVersion: 1, schedules: {} },
        started: [],
        warnings,
      });
      return { payload, warnings };
    }
    const lockedStateRead = await readSchedulesState(options.projectRoot);
    const lockedSummaries = await listRunSummaries({
      cwd: options.projectRoot,
      runsRoot: options.runsRoot,
      limits: SUMMARY_LIMITS,
    });
    const snapshot = buildSnapshot(
      lockedDocument,
      lockedStateRead.state,
      lockedSummaries,
      options.now.getTime(),
    );
    const resolved = await validateDueCandidates(snapshot.due, resolveOptions);
    const warnings = lockedStateRead.warning === undefined ? [] : [lockedStateRead.warning];
    let state = lockedStateRead.state;
    const started: { id: string; workflow: string; runName: string }[] = [];
    const startable = snapshot.eligible.slice(0, MAX_SCHEDULE_STARTS_PER_INVOCATION);
    for (const entry of startable) {
      const reference = resolved.get(entry.definition.id);
      if (reference === undefined) {
        throw new CliCommandError(
          "schedule_start_failed",
          `Failed to start schedule ${entry.definition.id}: workflow reference did not resolve.`,
          { details: { id: entry.definition.id, workflow: entry.definition.workflow } },
        );
      }
      const runName = generateRunName({
        exportName: reference.workflowRef.exportName,
        now: () => options.now,
        ...(options.randomSuffix === undefined ? {} : { randomSuffix: options.randomSuffix }),
      });
      const startResult = await startScheduleRunInBackground({
        projectRoot: options.projectRoot,
        workflowRef: entry.definition.workflow,
        runName,
        input: entry.definition.input,
        ...(options.env === undefined ? {} : { env: options.env }),
        runsRoot: options.runsRoot,
        ...(options.cliEntry === undefined ? {} : { cliEntry: options.cliEntry }),
        ...(options.runner === undefined ? {} : { runner: options.runner }),
        ...(options.verifyStartTimeoutMs === undefined
          ? {}
          : { verifyStartTimeoutMs: options.verifyStartTimeoutMs }),
      });
      if (!startResult.started) {
        throw new CliCommandError(
          "schedule_start_failed",
          `Failed to start schedule ${entry.definition.id}: ${startResult.error ?? "unknown error"}`,
          {
            details: {
              id: entry.definition.id,
              workflow: entry.definition.workflow,
              runName,
              ...(startResult.code === undefined ? {} : { code: startResult.code }),
            },
          },
        );
      }
      started.push({
        id: entry.definition.id,
        workflow: entry.definition.workflow,
        runName,
      });
      state = {
        schemaVersion: 1,
        schedules: {
          ...state.schedules,
          [entry.definition.id]: { lastStartedAt: options.now.toISOString(), lastRunId: runName },
        },
      };
      await writeSchedulesState(options.projectRoot, state);
    }
    const payload = buildPayload({
      now: options.now,
      dryRun: false,
      snapshot: { ...snapshot, skipped: applyMaxStarts(snapshot, snapshot.skipped) },
      finalState: state,
      started,
      warnings,
    });
    return { payload, warnings };
  } finally {
    await releaseScheduleLockHandle(lock);
  }
}
