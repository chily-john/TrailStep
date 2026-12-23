import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { isPlainObject } from "../../json/json.js";
import { trailstepMcpCursorDir } from "./storage-layout.js";

/**
 * Local, gitignored per-run watch cursor persistence.
 *
 * The one cursor record shape is `{runId, cursor}` stored under the project's
 * `.trailstep/mcp/.cursor/` directory. The path layout, parser and serializer
 * live here so the CLI writer, watch reader and lifecycle cleanup share one
 * definition.
 */
export interface WatchCursorRecord {
  readonly runId?: string;
  readonly cursor: number;
}

export type WatchCursorParseResult =
  | { readonly ok: true; readonly record: WatchCursorRecord }
  | { readonly ok: false; readonly reason: string };

const WATCH_CURSOR_SUFFIX = ".json";

export function watchCursorFileName(runKey: string): string {
  return `${runKey.replace(/[^A-Za-z0-9._-]/gu, "_")}${WATCH_CURSOR_SUFFIX}`;
}

export function watchCursorPath(projectRoot: string, runKey: string): string {
  return join(trailstepMcpCursorDir(projectRoot), watchCursorFileName(runKey));
}

export function parseWatchCursorRecord(
  value: unknown,
  expectedRunKey?: string,
): WatchCursorParseResult {
  if (!isPlainObject(value)) {
    return { ok: false, reason: "cursor record is not a JSON object." };
  }
  if (typeof value.cursor !== "number" || !Number.isFinite(value.cursor) || value.cursor < 0) {
    return { ok: false, reason: "cursor must be a finite non-negative number." };
  }
  if (value.runId !== undefined) {
    if (typeof value.runId !== "string" || value.runId.length === 0) {
      return { ok: false, reason: "runId must be a non-empty string when present." };
    }
    if (expectedRunKey !== undefined && value.runId !== expectedRunKey) {
      return { ok: false, reason: "runId does not match the expected run key." };
    }
  }
  return {
    ok: true,
    record: {
      ...(value.runId === undefined ? {} : { runId: value.runId }),
      cursor: value.cursor,
    },
  };
}

export function parseWatchCursorRecordText(
  text: string,
  expectedRunKey?: string,
): WatchCursorParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "cursor record is not valid JSON." };
  }
  return parseWatchCursorRecord(parsed, expectedRunKey);
}

export function serializeWatchCursorRecord(runKey: string, cursor: number): string {
  return `${JSON.stringify({ runId: runKey, cursor })}\n`;
}

export async function readPersistedWatchCursor(
  cursorFile: string,
  runKey: string,
): Promise<number | undefined> {
  let text: string;
  try {
    text = await readFile(cursorFile, "utf8");
  } catch {
    return undefined;
  }
  const parsed = parseWatchCursorRecordText(text, runKey);
  return parsed.ok ? parsed.record.cursor : undefined;
}

export async function persistWatchCursor(
  cursorFile: string,
  runKey: string,
  cursor: number,
): Promise<void> {
  await mkdir(dirname(cursorFile), { recursive: true });
  const tmpFile = `${cursorFile}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmpFile, serializeWatchCursorRecord(runKey, cursor), "utf8");
  const maxAttempts = 8;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rename(tmpFile, cursorFile);
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      await sleep(15 * attempt);
    }
  }
}
