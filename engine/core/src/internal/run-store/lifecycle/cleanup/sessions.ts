import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  AGENT_SESSION_RECORD_FILE_NAME,
  parseAgentSessionRecordText,
  TRAILSTEP_SESSIONS_DIR_NAME,
} from "../../../../contracts/trailstep/trailstep.js";
import { errorMessage, isNodeError } from "../../../../json/json.js";
import type { StorageLifecycleAction, StorageLifecyclePlanResult } from "./action.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_RETENTION_DAYS = 30;
const SESSION_RETENTION_MS = SESSION_RETENTION_DAYS * DAY_MS;

export async function planSessionDeleteActions(options: {
  readonly trailstepRoot: string;
  readonly now: Date;
}): Promise<StorageLifecyclePlanResult> {
  const actions: StorageLifecycleAction[] = [];
  const warnings: string[] = [];
  const sessionsDir = join(options.trailstepRoot, TRAILSTEP_SESSIONS_DIR_NAME);
  let names: string[];
  try {
    names = await readdir(sessionsDir);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { actions, warnings };
    }
    warnings.push(`Warning: could not read sessions directory: ${errorMessage(error)}`);
    return { actions, warnings };
  }

  const nowMs = options.now.getTime();
  for (const name of names.sort()) {
    const sessionDir = join(sessionsDir, name);
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(sessionDir);
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT")) {
        warnings.push(`Warning: could not inspect session ${name}: ${errorMessage(error)}`);
      }
      continue;
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      continue;
    }
    const recordPath = join(sessionDir, AGENT_SESSION_RECORD_FILE_NAME);
    let text: string;
    try {
      text = await readFile(recordPath, "utf8");
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT")) {
        warnings.push(`Warning: could not read session record ${name}: ${errorMessage(error)}`);
      }
      continue;
    }
    const parsed = parseAgentSessionRecordText(text);
    if (!parsed.ok) {
      warnings.push(`Warning: skipping malformed session record ${name}: ${parsed.reason}`);
      continue;
    }
    const record = parsed.record;
    if (record.status === "launching") {
      continue;
    }
    const timestamp =
      record.status === "completed"
        ? (record.completedAt ?? record.createdAt)
        : (record.failedAt ?? record.createdAt);
    const timeMs = Date.parse(timestamp);
    if (!Number.isFinite(timeMs)) {
      warnings.push(`Warning: skipping session ${name} with an invalid terminal timestamp.`);
      continue;
    }
    const ageMs = nowMs - timeMs;
    if (ageMs >= SESSION_RETENTION_MS) {
      actions.push({
        action: "session-delete",
        target: name,
        path: sessionDir,
        reason: `${record.status} session is ${Math.floor(ageMs / DAY_MS)}d old (retention ${SESSION_RETENTION_DAYS}d)`,
      });
    }
  }
  return { actions, warnings };
}

export async function applySessionDeleteAction(action: StorageLifecycleAction): Promise<void> {
  await rm(action.path, { recursive: true, force: true });
}
