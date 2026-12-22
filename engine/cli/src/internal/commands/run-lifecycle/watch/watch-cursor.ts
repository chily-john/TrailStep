import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { isPlainObject } from "@trailstep/core";

/**
 * Local, gitignored per-run watch cursor persistence.
 *
 * The cursor lives under the project's `.trailstep/mcp/.cursor/` directory (the
 * same local artifact location the MCP watch used before it became a CLI
 * wrapper). One file per run stores `{runId, cursor}` atomically so a crashed
 * or aborted write never leaves a torn cursor behind.
 */
export function watchCursorFileName(runKey: string): string {
  return `${runKey.replace(/[^A-Za-z0-9._-]/gu, "_")}.json`;
}

export async function readPersistedWatchCursor(
  cursorFile: string,
  runKey: string,
): Promise<number | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(cursorFile, "utf8"));
    if (
      isPlainObject(parsed) &&
      typeof parsed.cursor === "number" &&
      Number.isFinite(parsed.cursor) &&
      parsed.cursor >= 0 &&
      (typeof parsed.runId !== "string" || parsed.runId === runKey)
    ) {
      return parsed.cursor;
    }
  } catch {
    // No usable cursor yet — start from the beginning.
  }
  return undefined;
}

export async function persistWatchCursor(
  cursorFile: string,
  runKey: string,
  cursor: number,
): Promise<void> {
  await mkdir(dirname(cursorFile), { recursive: true });
  const tmpFile = `${cursorFile}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmpFile, `${JSON.stringify({ runId: runKey, cursor })}\n`, "utf8");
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
