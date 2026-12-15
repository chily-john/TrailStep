import { createReadStream } from "node:fs";
import { appendFile, open, readFile, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type { Event } from "../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import { isNodeError } from "../../../json/json.js";
import { resolveContainedRunArtifactPath } from "../run-identifier.js";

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
  // Enqueue on the synchronous lexical path so concurrent callers keep their
  // call order; the containment check is awaited inside the queued task. If the
  // check ran before enqueueing, its async canonicalization could complete out
  // of order and reorder concurrent appends.
  const queueKey = resolve(runDir, "events.jsonl");
  await enqueueAppend(queueKey, async () => {
    const eventsPath = await resolveContainedRunArtifactPath(runDir, "events.jsonl");
    // A crash can leave a torn (or complete-but-unterminated) trailing line.
    // Appending after it would merge the next event into that fragment and lose
    // it. Isolate the fragment on its own line by prepending a newline; the
    // valid prefix stays byte-identical and the normal path stays a plain append.
    const separator = (await needsLineBreak(eventsPath)) ? "\n" : "";
    await appendFile(eventsPath, `${separator}${JSON.stringify(event)}\n`, "utf8");
  });
}

/**
 * Whether a non-empty events file lacks a trailing newline. A missing file
 * (created by the first append) and an empty file need no separator.
 */
async function needsLineBreak(eventsPath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(eventsPath, "r");
    const { size } = await handle.stat();
    if (size === 0) {
      return false;
    }
    const buffer = Buffer.alloc(1);
    const { bytesRead } = await handle.read(buffer, 0, 1, size - 1);
    if (bytesRead !== 1) {
      return false;
    }
    return buffer[0] !== 0x0a;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  } finally {
    await handle?.close();
  }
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
  const eventsPath = await resolveContainedRunArtifactPath(runDir, "events.jsonl");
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
   * Delta text of the complete lines read since `startCursor`, or `""` when
   * the trail has not grown (the no-new-bytes short-circuit). It is never the
   * whole file: callers that need the whole trail must parse it from the run
   * directory instead of relying on this field.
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
  await resolveContainedRunArtifactPath(dirname(eventsFile), basename(eventsFile));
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

  // Stream only the bytes past the cursor instead of reading and decoding the
  // whole trail on every poll (watch polls at 50 ms). The stream is capped at
  // the current file size, so a growing file simply leaves new bytes for the
  // next read.
  const entries: RunEventLineEntry[] = [];
  const report = options.report ?? (() => undefined);
  let pending = Buffer.alloc(0);
  let pendingStartOffset = startCursor;
  let lineNumber = 0;
  const completedChunks: Buffer[] = [];

  const stream = createReadStream(eventsFile, {
    start: startCursor,
    end: size - 1,
    highWaterMark: 64 * 1024,
  });
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    pending = pending.length === 0 ? buffer : Buffer.concat([pending, buffer]);
    let cursor = 0;
    let newlineIndex = pending.indexOf(0x0a, cursor);
    while (newlineIndex !== -1) {
      const lineBytes = pending.subarray(cursor, newlineIndex);
      const endOffset = pendingStartOffset + newlineIndex + 1;
      lineNumber += 1;
      completedChunks.push(Buffer.from(lineBytes), Buffer.from("\n"));
      if (lineBytes.length > 0) {
        const line = lineBytes.toString("utf8");
        if (line.trim().length > 0) {
          try {
            const parsed: unknown = JSON.parse(line);
            if (!isEventLike(parsed)) {
              report(`Unexpected event shape in ${eventsFile}: line ${lineNumber}. Skipping line.`);
            } else {
              entries.push({ line, event: parsed as Event, endOffset });
            }
          } catch {
            report(
              `Unable to parse event JSONL in ${eventsFile}: line ${lineNumber}. Skipping line.`,
            );
          }
        }
      }
      cursor = newlineIndex + 1;
      newlineIndex = pending.indexOf(0x0a, cursor);
    }
    if (cursor > 0) {
      pendingStartOffset += cursor;
      pending = Buffer.from(pending.subarray(cursor));
    }
  }

  return {
    text: Buffer.concat(completedChunks).toString("utf8"),
    offset: pendingStartOffset,
    entries,
  };
}
