import { appendFile, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Event } from "../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import { isNodeError } from "../../../json/json.js";

/**
 * Serialize appends per events file in-process. Parallel branches, the agent heartbeat and
 * the CLI cancel command all append to one `events.jsonl`; unserialized `appendFile` calls
 * can interleave and produce a torn line. Writes to different runs still run concurrently.
 */
const pendingAppends = new Map<string, Promise<void>>();

function enqueueAppend(path: string, task: () => Promise<void>): Promise<void> {
  const previous = pendingAppends.get(path) ?? Promise.resolve();
  const result = previous.then(task, task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  pendingAppends.set(path, tail);
  void tail.then(() => {
    if (pendingAppends.get(path) === tail) {
      pendingAppends.delete(path);
    }
  });
  return result;
}

export async function appendEvent(runDir: string, event: Event): Promise<void> {
  const eventsPath = join(runDir, "events.jsonl");
  await enqueueAppend(eventsPath, async () => {
    await appendFile(eventsPath, `${JSON.stringify(event)}\n`, "utf8");
  });
}

/**
 * Reads a run's whole `events.jsonl` trail for recovery (resume/continue/retry).
 * Malformed or non-event-shaped lines are reported through `options.report` and
 * skipped: a torn line from a crash mid-append must never invalidate the rest
 * of the trail.
 */
export async function readRunEvents(
  runDir: string,
  options: { readonly report?: (message: string) => void } = {},
): Promise<Event[]> {
  const eventsPath = join(runDir, "events.jsonl");
  let contents: string;
  try {
    contents = await readFile(eventsPath, "utf8");
  } catch (error) {
    if (isNodeError(error)) {
      throw new TrailStepFailureError({
        code: "resume_target_not_found",
        message: `Resume target not found or unreadable: ${eventsPath}.`,
        details: { runDir, causeCode: error.code },
      });
    }

    throw error;
  }

  const rawLines = contents.split("\n");
  const lines = rawLines.filter((line, index) => line.length > 0 || index < rawLines.length - 1);
  const events: Event[] = [];

  const report = options.report ?? (() => undefined);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A torn line (crash or power loss mid-append) must never invalidate the rest of the
      // trail. Recovery paths replay this file; refusing to read it turns a recoverable
      // run into a permanently bricked one. Skip and keep going.
      report(`Unable to parse event JSONL in ${eventsPath}: line ${index + 1}. Skipping line.`);
      continue;
    }

    if (!isEventLike(parsed)) {
      report(`Unexpected event shape in ${eventsPath}: line ${index + 1}. Skipping line.`);
      continue;
    }

    events.push(parsed);
  }

  return events;
}

/** One complete event line of a run's `events.jsonl` trail. */
export interface RunEventLineEntry {
  /** Raw JSONL line text (without the trailing newline). */
  readonly line: string;
  /** Parsed event carried by the line. */
  readonly event: Event;
  /** Byte offset just past this line's newline (the next read cursor value). */
  readonly endOffset: number;
}

/** Outcome of an incremental read of a run's `events.jsonl` trail. */
export interface RunEventsReadState {
  /**
   * Full file text, or `""` when the trail has not grown since `startCursor` (the no-new-bytes
   * short-circuit). Callers that need the whole trail must parse it from the run directory
   * instead of relying on this field.
   */
  readonly text: string;
  /** Byte offset just past the last complete line (or `startCursor` if none). */
  readonly offset: number;
  /** Complete, well-formed event lines parsed since `startCursor`. */
  readonly entries: readonly RunEventLineEntry[];
}

function isEventLike(value: unknown): value is Event {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as {
    readonly id?: unknown;
    readonly type?: unknown;
    readonly timestamp?: unknown;
    readonly payload?: unknown;
  };

  return (
    typeof candidate.id === "string" &&
    typeof candidate.type === "string" &&
    typeof candidate.timestamp === "string" &&
    typeof candidate.payload === "object" &&
    candidate.payload !== null
  );
}

/**
 * Reads complete event lines from an `events.jsonl` trail since a byte cursor
 * (the seam behind watch-style long polling). Partial trailing lines are left
 * for the next read; a file that shrank (truncated/recreated) restarts from
 * offset 0. Malformed or non-event lines are reported through `options.report`
 * and skipped instead of aborting the read.
 */
export async function readRunEventsSince(
  eventsFile: string,
  startCursor: number,
  options: { readonly report?: (message: string) => void } = {},
): Promise<RunEventsReadState> {
  const { size } = await stat(eventsFile);
  if (size < startCursor) {
    // The file shrank (truncated or recreated): restart from the beginning.
    return readRunEventsSince(eventsFile, 0, options);
  }
  if (size === startCursor) {
    // Nothing new. The caller long-polls every 50 ms; reading and decoding the whole trail on
    // every poll makes watch O(file size) per poll and it falls permanently behind on long runs.
    return { text: "", offset: startCursor, entries: [] };
  }

  const buffer = await readFile(eventsFile);
  const text = buffer.toString("utf8");
  const sliceText = buffer.subarray(startCursor).toString("utf8");
  const lastLineBreakIndex = sliceText.lastIndexOf("\n");
  if (lastLineBreakIndex === -1) {
    return { text, offset: startCursor, entries: [] };
  }

  const completeText = sliceText.slice(0, lastLineBreakIndex + 1);
  const entries: RunEventLineEntry[] = [];
  const report = options.report ?? (() => undefined);
  let consumedBytes = 0;
  const lines = completeText.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) {
      continue;
    }

    const lineBytes = Buffer.byteLength(line, "utf8");
    const endOffset = startCursor + consumedBytes + lineBytes + 1; // + newline
    consumedBytes += lineBytes + 1;
    if (line.trim().length === 0) {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(line);
      if (!isEventLike(parsed)) {
        report(`Unexpected event shape in ${eventsFile}: line ${index + 1}. Skipping line.`);
        continue;
      }
      entries.push({ line, event: parsed as Event, endOffset });
    } catch {
      report(`Unable to parse event JSONL in ${eventsFile}: line ${index + 1}. Skipping line.`);
    }
  }

  return {
    text,
    offset: startCursor + Buffer.byteLength(completeText, "utf8"),
    entries,
  };
}
