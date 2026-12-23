import { lstat, mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writeTerminalRun(
  runsRoot: string,
  runId: string,
  workflowId: string,
  timestamp: string,
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine({ runId, workflowId, type: "workflow.started", timestamp })}\n${eventLine({
      runId,
      workflowId,
      type: "workflow.completed",
      timestamp,
    })}\n`,
    "utf8",
  );
  // A normal terminal run has scheduler track metadata. D4 still refuses a
  // missing or unreadable track for the conservative mutation gate.
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, workflowId, status: "completed" })}\n`,
    "utf8",
  );
}

export async function writeActiveRun(
  runsRoot: string,
  runId: string,
  workflowId: string,
  timestamp: string,
): Promise<void> {
  await mkdir(join(runsRoot, runId), { recursive: true });
  await writeFile(
    join(runsRoot, runId, "events.jsonl"),
    `${eventLine({ runId, workflowId, type: "workflow.started", timestamp })}\n`,
    "utf8",
  );
}

export async function writeEventlessTerminalRun(
  runsRoot: string,
  runId: string,
  status: "completed" | "failed" | "cancelled",
  track: { readonly runId: string; readonly workflowId: string; readonly status: string },
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "track.json"), `${JSON.stringify({ ...track, status })}\n`, "utf8");
  const old = new Date("2026-01-01T00:00:00.000Z");
  await utimes(join(runDir, "track.json"), old, old);
  await utimes(runDir, old, old);
}

/** A run the scheduler has marked terminal in its track but whose event trail
 * is still non-terminal: the exact window in which the removed lifecycle
 * disjunct used to archive a live run. */
export async function writeFinishingRun(
  runsRoot: string,
  runId: string,
  workflowId: string,
  ownerPid: number,
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine({
      runId,
      workflowId,
      type: "workflow.started",
      timestamp: "2026-01-01T00:00:00.000Z",
    })}\n`,
    "utf8",
  );
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, workflowId, status: "completed", ownerPid, branches: [] })}\n`,
    "utf8",
  );
  const old = new Date("2026-01-01T00:00:00.000Z");
  await utimes(join(runDir, "events.jsonl"), old, old);
  await utimes(join(runDir, "track.json"), old, old);
  await utimes(runDir, old, old);
}

export async function writeParkedFailureRun(
  runsRoot: string,
  runId: string,
  workflowId: string,
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  const timestamp = "2026-01-01T00:00:00.000Z";
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine({ runId, workflowId, type: "workflow.started", timestamp })}\n${eventLine({
      runId,
      workflowId,
      type: "step.started",
      timestamp,
    })}\n${eventLine({
      runId,
      workflowId,
      type: "step.failed",
      timestamp,
    })}\n`,
    "utf8",
  );
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, workflowId, status: "running", ownerPid: 999_999_999 })}\n`,
    "utf8",
  );
}

export async function writeReopenedRun(
  runsRoot: string,
  runId: string,
  workflowId: string,
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  const timestamp = "2026-01-01T00:00:00.000Z";
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine({ runId, workflowId, type: "workflow.started", timestamp })}\n${eventLine({
      runId,
      workflowId,
      type: "workflow.completed",
      timestamp,
    })}\n${eventLine({
      runId,
      workflowId,
      type: "workflow.resumed",
      timestamp,
    })}\n${eventLine({ runId, workflowId, type: "step.started", timestamp })}\n`,
    "utf8",
  );
  // The track still says completed from the superseded cycle. The terminal
  // event in that cycle must not authorize archive of the reopened run.
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, workflowId, status: "completed" })}\n`,
    "utf8",
  );
}

export async function writeLiveLock(runDir: string, runId: string): Promise<void> {
  await writeRunLockWithPid(runDir, runId, process.pid);
}

export async function writeRunLockWithPid(
  runDir: string,
  runId: string,
  pid: number,
): Promise<void> {
  const now = new Date("2026-01-01T00:00:00.000Z").toISOString();
  await writeFile(
    join(runDir, "run.lock"),
    `${JSON.stringify({
      schemaVersion: 1,
      runId,
      pid,
      startedAt: now,
      lastHeartbeatAt: now,
      nonce: `test-lock-${runId}-${pid}`,
    })}\n`,
    "utf8",
  );
}

export async function writeTrackArtifacts(runsRoot: string, runId: string): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(join(runDir, "branches"), { recursive: true });
  await mkdir(join(runDir, "steps", "0001-branch-step"), { recursive: true });
  await writeFile(join(runDir, "track.json"), '{"status":"completed"}\n', "utf8");
  await writeFile(join(runDir, "global-state.json"), '{"counter":1}\n', "utf8");
  await writeFile(
    join(runDir, "branches", "branch-1.json"),
    '{"branchId":"branch-1","status":"done"}\n',
    "utf8",
  );
  await writeFile(join(runDir, "branches", "branch-1.state.json"), '{"claimed":true}\n', "utf8");
  await writeFile(join(runDir, "steps", "0001-branch-step", "document-1.md"), "done", "utf8");
}

export function eventLine(options: {
  readonly runId: string;
  readonly workflowId: string;
  readonly type: string;
  readonly timestamp: string;
}): string {
  return JSON.stringify({
    id: `${options.runId}-${options.type}`,
    runId: options.runId,
    workflowId: options.workflowId,
    type: options.type,
    timestamp: options.timestamp,
    schemaVersion: "v0",
    payload: {},
  });
}

/** Set one entry's mtime (no recursion; lstat-safe for symlinks via utimes). */
export async function setEntryMtime(path: string, date: Date): Promise<void> {
  await utimes(path, date, date);
}

/** Set mtime recursively without following symlinks. */
export async function setTreeMtime(path: string, date: Date): Promise<void> {
  const stats = await lstat(path);
  if (stats.isDirectory() && !stats.isSymbolicLink()) {
    const children = await readdir(path);
    for (const child of children) {
      await setTreeMtime(join(path, child), date);
    }
  }
  await utimes(path, date, date);
}
