import { isPlainObject, listRunSummaries, type RunSummary } from "@trailstep/core";

import {
  type CliCommand,
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  COMMAND_FLAG_SPECS,
  emitMachineSuccess,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import {
  type ResolveWorkflowReferenceOptions,
  resolveWorkflowReference,
  workflowNotFoundCommandError,
} from "../../../workflows/resolution/resolution.js";
import { workflowInputFailure } from "../../input/input.js";
import { parseScheduleNow, runScheduleDue } from "./schedule-due.js";
import {
  parseScheduleIntervalMs,
  type ScheduleDefinition,
  type SchedulesStateDocument,
  validateScheduleId,
  validateScheduleInput,
} from "./schedule-schema.js";
import { readSchedulesState } from "./schedule-state.js";
import {
  appendScheduleDefinition,
  readSchedulesDocument,
  removeScheduleDefinition,
  SCHEDULES_RELATIVE_PATH,
} from "./schedule-store.js";

type ScheduleSubcommand = "list" | "add" | "remove" | "due";

interface ScheduleArgs {
  readonly subcommand: ScheduleSubcommand;
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly disabled: boolean;
  readonly id?: string;
  readonly workflow?: string;
  readonly every?: string;
  readonly input?: string;
  readonly now?: string;
}

const LIST_USAGE = "trailstep schedule list [--json]";
const ADD_USAGE =
  "trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>'] [--disabled]";
const REMOVE_USAGE = "trailstep schedule remove <id>";
const DUE_USAGE = "trailstep schedule due [--dry-run] [--now <iso>] [--json]";

const USAGE = `Usage: trailstep schedule <list|add|remove|due> [options]

Commands:
  ${LIST_USAGE}
  ${ADD_USAGE}
  ${REMOVE_USAGE}
  ${DUE_USAGE}`;

const SUBCOMMAND_USAGE: Record<ScheduleSubcommand, string> = {
  list: LIST_USAGE,
  add: ADD_USAGE,
  remove: REMOVE_USAGE,
  due: DUE_USAGE,
};

const SUMMARY_LIMITS = { maxRuns: 200, deadlineMs: 2_000 } as const;

export const scheduleCommand: CliCommand<ScheduleArgs> = {
  name: "schedule",
  parseArgs(argv) {
    if (argv[0] !== "schedule") {
      throw new CliUsageError("Expected schedule command.");
    }
    const [subcommand, ...rest] = argv.slice(1);
    if (subcommand === undefined || !isScheduleSubcommand(subcommand)) {
      throw new CliUsageError(USAGE);
    }
    const positionals: string[] = [];
    const flags = parseCommandFlags(rest, {
      commandLabel: "trailstep schedule",
      booleanFlags: COMMAND_FLAG_SPECS.schedule.booleanFlags,
      valueFlags: COMMAND_FLAG_SPECS.schedule.valueFlags,
      positionals,
    });
    const allowedFlags = allowedFlagsFor(subcommand);
    for (const key of Object.keys(flags)) {
      if (!allowedFlags.has(key)) {
        throw new CliUsageError(`Usage: ${SUBCOMMAND_USAGE[subcommand]}`);
      }
    }
    if (subcommand === "list" || subcommand === "due") {
      if (positionals.length > 0) {
        throw new CliUsageError(`Usage: ${SUBCOMMAND_USAGE[subcommand]}`);
      }
    } else if (positionals.length !== 1 || positionals[0] === undefined) {
      throw new CliUsageError(`Usage: ${SUBCOMMAND_USAGE[subcommand]}`);
    }
    if (subcommand === "add" && (flags.workflow === undefined || flags.every === undefined)) {
      throw new CliUsageError(`Usage: ${ADD_USAGE}`);
    }

    return {
      subcommand,
      json: flags.json === "true",
      dryRun: flags["dry-run"] === "true",
      disabled: flags.disabled === "true",
      ...(positionals[0] === undefined ? {} : { id: positionals[0] }),
      ...(flags.workflow === undefined ? {} : { workflow: flags.workflow }),
      ...(flags.every === undefined ? {} : { every: flags.every }),
      ...(flags.input === undefined ? {} : { input: flags.input }),
      ...(flags.now === undefined ? {} : { now: flags.now }),
    };
  },
  async run(args, context) {
    const workspace = await projectWorkspace(context);
    const projectRoot = workspace.projectRoot;
    const resolveOptions: ResolveWorkflowReferenceOptions = {
      cwd: workspace.invocationCwd,
      projectRoot,
      homeDir: workspace.homeDir,
    };

    if (args.subcommand === "list") {
      return await runList(args, context, projectRoot, workspace.runsRoot);
    }
    if (args.subcommand === "add") {
      return await runAdd(args, context, projectRoot, resolveOptions);
    }
    if (args.subcommand === "remove") {
      return await runRemove(args, context, projectRoot);
    }
    return await runDue(args, context, {
      projectRoot,
      runsRoot: workspace.runsRoot,
      invocationCwd: workspace.invocationCwd,
      homeDir: workspace.homeDir,
    });
  },
};

function allowedFlagsFor(subcommand: ScheduleSubcommand): ReadonlySet<string> {
  if (subcommand === "list") {
    return new Set(["json"]);
  }
  if (subcommand === "add") {
    return new Set(["workflow", "every", "input", "disabled", "json"]);
  }
  if (subcommand === "remove") {
    return new Set(["json"]);
  }
  return new Set(["dry-run", "now", "json"]);
}

function isScheduleSubcommand(value: string): value is ScheduleSubcommand {
  return value === "list" || value === "add" || value === "remove" || value === "due";
}

async function runList(
  args: ScheduleArgs,
  context: CliCommandContext,
  projectRoot: string,
  runsRoot: string,
): Promise<number> {
  const document = await readSchedulesDocument(projectRoot);
  if (document === undefined) {
    return renderList(args, context, {
      schemaVersion: 1,
      path: SCHEDULES_RELATIVE_PATH,
      schedules: [],
    });
  }
  const stateRead = await readSchedulesState(projectRoot);
  const summaries = await listRunSummaries({
    cwd: projectRoot,
    runsRoot,
    limits: SUMMARY_LIMITS,
  });
  const now = new Date();
  const statusByRunId = new Map(summaries.map((summary) => [summary.runId, summary.status]));
  const schedules = document.schedules.map((definition) =>
    listEntry(definition, stateRead.state, statusByRunId, now),
  );
  const warnings = stateRead.warning === undefined ? [] : [stateRead.warning];
  return renderList(args, context, {
    schemaVersion: 1,
    path: SCHEDULES_RELATIVE_PATH,
    schedules,
    ...(warnings.length > 0 ? { warnings } : {}),
  });
}

function listEntry(
  definition: ScheduleDefinition,
  state: SchedulesStateDocument,
  statusByRunId: ReadonlyMap<string, RunSummary["status"]>,
  now: Date,
) {
  const interval = parseScheduleIntervalMs(definition.every);
  const stateEntry = state.schedules[definition.id];
  const lastStartedAt = stateEntry?.lastStartedAt;
  const lastRunId = stateEntry?.lastRunId;
  const active = lastRunId !== undefined && statusByRunId.get(lastRunId) === "active";
  const lastStartedAtMs = lastStartedAt === undefined ? undefined : Date.parse(lastStartedAt);
  const nextDueAt =
    definition.enabled && interval.ok
      ? new Date(
          lastStartedAtMs === undefined || !Number.isFinite(lastStartedAtMs)
            ? now.getTime()
            : lastStartedAtMs + interval.ms,
        ).toISOString()
      : undefined;
  return {
    id: definition.id,
    workflow: definition.workflow,
    every: definition.every,
    enabled: definition.enabled,
    input: definition.input,
    ...(lastStartedAt === undefined ? {} : { lastStartedAt }),
    ...(lastRunId === undefined ? {} : { lastRunId }),
    active,
    ...(nextDueAt === undefined ? {} : { nextDueAt }),
  };
}

function renderList(
  args: ScheduleArgs,
  context: CliCommandContext,
  payload: {
    readonly schemaVersion: 1;
    readonly path: string;
    readonly schedules: readonly unknown[];
    readonly warnings?: readonly string[];
  },
): number {
  if (args.json) {
    return emitMachineSuccess(context.io, payload);
  }
  for (const warning of payload.warnings ?? []) {
    context.io.writeError(warning);
  }
  if (payload.schedules.length === 0) {
    context.io.writeLine("No schedules defined.");
    return 0;
  }
  for (const raw of payload.schedules) {
    const entry = raw as {
      readonly id: string;
      readonly workflow: string;
      readonly every: string;
      readonly enabled: boolean;
      readonly active: boolean;
      readonly lastRunId?: string;
      readonly nextDueAt?: string;
    };
    const status = entry.enabled ? "enabled" : "disabled";
    const active = entry.active ? " active" : "";
    const lastRun = entry.lastRunId === undefined ? "" : ` lastRun=${entry.lastRunId}`;
    const nextDue = entry.nextDueAt === undefined ? "" : ` nextDue=${entry.nextDueAt}`;
    context.io.writeLine(
      `${entry.id} ${entry.workflow} every=${entry.every} [${status}]${active}${lastRun}${nextDue}`,
    );
  }
  return 0;
}

async function runAdd(
  args: ScheduleArgs,
  context: CliCommandContext,
  projectRoot: string,
  resolveOptions: ResolveWorkflowReferenceOptions,
): Promise<number> {
  const id = args.id ?? "";
  const idError = validateScheduleId(id);
  if (idError !== undefined) {
    throw new CliCommandError("schedules_invalid", idError, { details: { path: "id" } });
  }
  const every = args.every ?? "";
  const interval = parseScheduleIntervalMs(every);
  if (!interval.ok) {
    throw new CliCommandError("schedules_invalid", interval.message, {
      details: { path: "every" },
    });
  }
  const workflow = args.workflow ?? "";
  const input = parseAddInput(args.input);
  const reference = await resolveWorkflowReference(workflow, resolveOptions);
  if (reference === undefined) {
    throw await workflowNotFoundCommandError(workflow, resolveOptions);
  }
  const inputFailure = workflowInputFailure(reference.workflow, input);
  if (inputFailure !== undefined) {
    throw new CliCommandError("validation_failed", inputFailure.message, {
      details: inputFailure.details,
    });
  }
  const definition: ScheduleDefinition = {
    id,
    workflow,
    every: every.trim(),
    enabled: !args.disabled,
    input,
  };
  await appendScheduleDefinition(projectRoot, definition);
  if (args.json) {
    return emitMachineSuccess(context.io, definition);
  }
  context.io.writeLine(`Added schedule ${id}.`);
  return 0;
}

function parseAddInput(raw: string | undefined) {
  if (raw === undefined) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliCommandError("input_error", `Invalid JSON supplied to --input: ${message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new CliCommandError("schedules_invalid", "input must be a plain JSON object.", {
      details: { path: "input" },
    });
  }
  const validated = validateScheduleInput(parsed, "input");
  if (!validated.ok) {
    throw new CliCommandError(validated.code, validated.message, {
      details: validated.details,
    });
  }
  return validated.value;
}

async function runRemove(
  args: ScheduleArgs,
  context: CliCommandContext,
  projectRoot: string,
): Promise<number> {
  const id = args.id ?? "";
  await removeScheduleDefinition(projectRoot, id);
  if (args.json) {
    return emitMachineSuccess(context.io, { removed: id });
  }
  context.io.writeLine(`Removed schedule ${id}.`);
  return 0;
}

async function runDue(
  args: ScheduleArgs,
  context: CliCommandContext,
  roots: {
    readonly projectRoot: string;
    readonly runsRoot: string;
    readonly invocationCwd: string;
    readonly homeDir: string;
  },
): Promise<number> {
  const now = parseScheduleNow(args.now);
  const result = await runScheduleDue({
    projectRoot: roots.projectRoot,
    runsRoot: roots.runsRoot,
    invocationCwd: roots.invocationCwd,
    homeDir: roots.homeDir,
    now,
    dryRun: args.dryRun,
    ...(context.env === undefined ? {} : { env: context.env }),
  });
  if (args.json) {
    return emitMachineSuccess(context.io, result.payload);
  }
  for (const warning of result.warnings) {
    context.io.writeError(warning);
  }
  context.io.writeLine(`Now: ${result.payload.now}${result.payload.dryRun ? " (dry run)" : ""}`);
  if (result.payload.due.length === 0) {
    context.io.writeLine("No schedules due.");
  }
  for (const entry of result.payload.due) {
    context.io.writeLine(`Due: ${entry.id} ${entry.workflow} (dueAt ${entry.dueAt})`);
  }
  for (const entry of result.payload.started) {
    context.io.writeLine(`Started: ${entry.id} -> ${entry.runName}`);
  }
  for (const entry of result.payload.skipped) {
    context.io.writeLine(`Skipped: ${entry.id} (${entry.reason})`);
  }
  return 0;
}
