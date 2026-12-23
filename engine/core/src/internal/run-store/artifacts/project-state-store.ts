import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type AgentSessionRecord,
  parseWatchCursorRecordText,
  serializeAgentSessionRecord,
  serializeWatchCursorRecord,
} from "../../../contracts/trailstep/trailstep.js";

/**
 * Project-scoped TrailStep state record persistence.
 *
 * The watch cursor record under `.trailstep/mcp/.cursor/` and the agent
 * session record under `.trailstep/sessions/` are the two project-level
 * durable records written beside run artifacts. Their shapes, parsers,
 * serializers and path layout live in rank-0 `contracts/trailstep`; this
 * owner module is the one filesystem seam for writing and reading them.
 */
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

export async function writeAgentSessionRecordArtifact(
  filePath: string,
  record: AgentSessionRecord,
): Promise<void> {
  await writeFile(filePath, serializeAgentSessionRecord(record), "utf8");
}
