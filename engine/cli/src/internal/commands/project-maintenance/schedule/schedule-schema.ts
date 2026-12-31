import {
  isPlainObject,
  type PlainObject,
  parseStorageLifecycleDurationDays,
} from "@trailstep/core";

const SCHEDULE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const SCHEDULE_WORKFLOW_MAX_LENGTH = 500;
const SCHEDULE_INPUT_MAX_BYTES = 16 * 1024;
const MIN_SCHEDULE_INTERVAL_MS = 60_000;
const MAX_SCHEDULE_INTERVAL_MS = 366 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ScheduleDefinition {
  readonly id: string;
  readonly workflow: string;
  readonly every: string;
  readonly enabled: boolean;
  readonly input: PlainObject;
}

export interface SchedulesDocument {
  readonly schemaVersion: 1;
  readonly schedules: readonly ScheduleDefinition[];
}

export interface ScheduleStateEntry {
  readonly lastStartedAt: string;
  readonly lastRunId: string;
}

export interface SchedulesStateDocument {
  readonly schemaVersion: 1;
  readonly schedules: Readonly<Record<string, ScheduleStateEntry>>;
}

export type ScheduleValidationCode = "schedules_invalid" | "schedules_unsupported_version";

export type ScheduleValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: ScheduleValidationCode;
      readonly message: string;
      readonly details: Record<string, unknown>;
    };

function invalid<T>(path: string, message: string): ScheduleValidationResult<T> {
  return { ok: false, code: "schedules_invalid", message, details: { path } };
}

export function validateScheduleId(id: string): string | undefined {
  if (!SCHEDULE_ID_PATTERN.test(id)) {
    return "id must match ^[a-z0-9][a-z0-9._-]{0,63}$.";
  }
  return undefined;
}

export function parseScheduleIntervalMs(
  every: string,
): { readonly ok: true; readonly ms: number } | { readonly ok: false; readonly message: string } {
  const trimmed = every.trim();
  const days = parseStorageLifecycleDurationDays(trimmed);
  if (days === undefined) {
    return {
      ok: false,
      message: "every must be a duration such as 30m, 1h, 1d, or 1w.",
    };
  }
  const ms = days * DAY_MS;
  if (!Number.isFinite(ms) || ms < MIN_SCHEDULE_INTERVAL_MS) {
    return { ok: false, message: "every must be at least 1 minute." };
  }
  if (ms > MAX_SCHEDULE_INTERVAL_MS) {
    return { ok: false, message: "every must be at most 366 days." };
  }
  return { ok: true, ms };
}

export function validateScheduleInput(
  value: unknown,
  path: string,
): ScheduleValidationResult<PlainObject> {
  if (!isPlainObject(value)) {
    return invalid(path, "input must be a plain JSON object.");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return invalid(path, "input must be JSON-serializable.");
  }
  if (Buffer.byteLength(serialized, "utf8") > SCHEDULE_INPUT_MAX_BYTES) {
    return invalid(path, `input must serialize to at most ${SCHEDULE_INPUT_MAX_BYTES} bytes.`);
  }
  return { ok: true, value };
}

function validateScheduleDefinition(
  value: unknown,
  path: string,
): ScheduleValidationResult<ScheduleDefinition> {
  if (!isPlainObject(value)) {
    return invalid(path, "schedule must be a JSON object.");
  }
  const allowedKeys = new Set(["id", "workflow", "every", "enabled", "input"]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      return invalid(`${path}.${key}`, `Unknown field: ${key}.`);
    }
  }

  const id = value.id;
  if (typeof id !== "string" || id.length === 0) {
    return invalid(`${path}.id`, "id must be a non-empty string.");
  }
  const idError = validateScheduleId(id);
  if (idError !== undefined) {
    return invalid(`${path}.id`, idError);
  }

  const workflow = value.workflow;
  if (
    typeof workflow !== "string" ||
    workflow.trim().length === 0 ||
    workflow.length > SCHEDULE_WORKFLOW_MAX_LENGTH
  ) {
    return invalid(
      `${path}.workflow`,
      `workflow must be a non-empty string of at most ${SCHEDULE_WORKFLOW_MAX_LENGTH} characters.`,
    );
  }

  const every = value.every;
  if (typeof every !== "string" || every.trim().length === 0) {
    return invalid(`${path}.every`, "every must be a non-empty duration string.");
  }
  const interval = parseScheduleIntervalMs(every);
  if (!interval.ok) {
    return invalid(`${path}.every`, interval.message);
  }

  const enabled = value.enabled;
  if (enabled !== undefined && typeof enabled !== "boolean") {
    return invalid(`${path}.enabled`, "enabled must be a boolean.");
  }

  if (value.input === undefined) {
    return invalid(`${path}.input`, "input is required.");
  }
  const input = validateScheduleInput(value.input, `${path}.input`);
  if (!input.ok) {
    return input;
  }

  return {
    ok: true,
    value: {
      id,
      workflow,
      every: every.trim(),
      enabled: enabled ?? true,
      input: input.value,
    },
  };
}

export function parseSchedulesDocument(
  value: unknown,
): ScheduleValidationResult<SchedulesDocument> {
  if (!isPlainObject(value)) {
    return invalid("", "Schedules file must be a JSON object.");
  }
  if (value.schemaVersion === undefined) {
    return invalid("schemaVersion", "schemaVersion is required.");
  }
  if (typeof value.schemaVersion !== "number") {
    return invalid("schemaVersion", "schemaVersion must be 1.");
  }
  if (value.schemaVersion !== 1) {
    return {
      ok: false,
      code: "schedules_unsupported_version",
      message: `Unsupported schedules schemaVersion: ${value.schemaVersion} (expected 1).`,
      details: { path: "schemaVersion", schemaVersion: value.schemaVersion },
    };
  }
  for (const key of Object.keys(value)) {
    if (key !== "schemaVersion" && key !== "schedules") {
      return invalid(key, `Unknown field: ${key}.`);
    }
  }
  if (!Array.isArray(value.schedules)) {
    return invalid("schedules", "schedules must be an array.");
  }
  const schedules: ScheduleDefinition[] = [];
  const seenIds = new Set<string>();
  for (const [index, entry] of value.schedules.entries()) {
    const path = `schedules[${index}]`;
    const parsed = validateScheduleDefinition(entry, path);
    if (!parsed.ok) {
      return parsed;
    }
    if (seenIds.has(parsed.value.id)) {
      return invalid(`${path}.id`, `Duplicate schedule id: ${parsed.value.id}.`);
    }
    seenIds.add(parsed.value.id);
    schedules.push(parsed.value);
  }
  return { ok: true, value: { schemaVersion: 1, schedules } };
}

export function parseSchedulesStateDocument(
  value: unknown,
): ScheduleValidationResult<SchedulesStateDocument> {
  if (!isPlainObject(value)) {
    return invalid("", "Schedule state must be a JSON object.");
  }
  if (value.schemaVersion !== 1) {
    return invalid("schemaVersion", "Schedule state schemaVersion must be 1.");
  }
  for (const key of Object.keys(value)) {
    if (key !== "schemaVersion" && key !== "schedules") {
      return invalid(key, `Unknown schedule state field: ${key}.`);
    }
  }
  if (!isPlainObject(value.schedules)) {
    return invalid("schedules", "Schedule state schedules must be an object.");
  }
  const schedules: Record<string, ScheduleStateEntry> = {};
  for (const [id, entry] of Object.entries(value.schedules)) {
    const path = `schedules.${id}`;
    if (id.length === 0) {
      return invalid(path, "Schedule state ids must be non-empty.");
    }
    if (!isPlainObject(entry)) {
      return invalid(path, "Schedule state entry must be an object.");
    }
    for (const key of Object.keys(entry)) {
      if (key !== "lastStartedAt" && key !== "lastRunId") {
        return invalid(`${path}.${key}`, `Unknown schedule state field: ${key}.`);
      }
    }
    const lastStartedAt = entry.lastStartedAt;
    if (typeof lastStartedAt !== "string" || !Number.isFinite(Date.parse(lastStartedAt))) {
      return invalid(`${path}.lastStartedAt`, "lastStartedAt must be an ISO timestamp.");
    }
    const lastRunId = entry.lastRunId;
    if (typeof lastRunId !== "string" || lastRunId.length === 0) {
      return invalid(`${path}.lastRunId`, "lastRunId must be a non-empty string.");
    }
    schedules[id] = { lastStartedAt, lastRunId };
  }
  return { ok: true, value: { schemaVersion: 1, schedules } };
}
