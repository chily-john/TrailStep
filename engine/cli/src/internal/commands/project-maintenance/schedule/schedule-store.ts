import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { atomicWriteJson } from "@trailstep/core";

import { CliCommandError } from "../../../command-contract/command-contract.js";
import {
  parseSchedulesDocument,
  type ScheduleDefinition,
  type SchedulesDocument,
} from "./schedule-schema.js";

export const SCHEDULES_RELATIVE_PATH = ".mountain/schedules.json";

export function schedulesFilePath(projectRoot: string): string {
  return join(projectRoot, ".mountain", "schedules.json");
}

export async function readSchedulesDocument(
  projectRoot: string,
): Promise<SchedulesDocument | undefined> {
  let contents: string;
  try {
    contents = await readFile(schedulesFilePath(projectRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new CliCommandError(
      "schedules_invalid",
      `Could not read ${SCHEDULES_RELATIVE_PATH}: ${message}`,
      { details: { path: SCHEDULES_RELATIVE_PATH } },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliCommandError(
      "schedules_invalid",
      `Invalid JSON in ${SCHEDULES_RELATIVE_PATH}: ${message}`,
      { details: { path: SCHEDULES_RELATIVE_PATH } },
    );
  }

  const validated = parseSchedulesDocument(parsed);
  if (!validated.ok) {
    throw new CliCommandError(validated.code, validated.message, {
      details: { ...validated.details, file: SCHEDULES_RELATIVE_PATH },
    });
  }
  return validated.value;
}

export async function writeSchedulesDocument(
  projectRoot: string,
  document: SchedulesDocument,
): Promise<void> {
  await atomicWriteJson(schedulesFilePath(projectRoot), document);
}

export async function appendScheduleDefinition(
  projectRoot: string,
  definition: ScheduleDefinition,
): Promise<SchedulesDocument> {
  const existing = await readSchedulesDocument(projectRoot);
  const schedules = existing?.schedules ?? [];
  if (schedules.some((schedule) => schedule.id === definition.id)) {
    throw new CliCommandError("schedule_exists", `Schedule already exists: ${definition.id}`, {
      details: { id: definition.id },
    });
  }
  const next: SchedulesDocument = {
    schemaVersion: 1,
    schedules: [...schedules, definition],
  };
  await writeSchedulesDocument(projectRoot, next);
  return next;
}

export async function removeScheduleDefinition(
  projectRoot: string,
  id: string,
): Promise<SchedulesDocument> {
  const existing = await readSchedulesDocument(projectRoot);
  if (existing === undefined) {
    throw new CliCommandError("schedule_not_found", `Schedule not found: ${id}`, {
      details: { id },
    });
  }
  if (!existing.schedules.some((schedule) => schedule.id === id)) {
    throw new CliCommandError("schedule_not_found", `Schedule not found: ${id}`, {
      details: { id },
    });
  }
  const next: SchedulesDocument = {
    schemaVersion: 1,
    schedules: existing.schedules.filter((schedule) => schedule.id !== id),
  };
  await writeSchedulesDocument(projectRoot, next);
  return next;
}
