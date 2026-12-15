import { open, stat } from "node:fs/promises";

import type { Event } from "../../../contracts/events/events.types.js";
import { isNodeError } from "../../../json/json.js";

/**
 * Bounded, backwards event-tail reader for run-state reads.
 *
 * Runs may carry tens of thousands of events across hundreds of lifecycle
 * cycles. A state reader only needs the newest events back to the point that
 * closes the state question (a reopen, a terminal event, or an unresolved
 * wait), so this reader walks `events.jsonl` backwards in fixed-size chunks and
 * stops as soon as the caller's predicate says the question is settled. It
 * never `readFile`s the whole trail and never grows an unbounded window.
 */
export interface EventTailRead {
  readonly status: "ok" | "missing" | "unreadable";
  /** The events read, in trail order (oldest first). */
  readonly events: readonly Event[];
  /** True when `stop` was reached or the whole trail was read within budget. */
  readonly complete: boolean;
  readonly bytesRead: number;
  readonly eventsRead: number;
  readonly fileSize: number;
}

export interface EventTailReadOptions {
  readonly eventsFile: string;
  /** Byte budget for the backwards walk (64 KiB for listings, 1 MiB for inspect). */
  readonly maxBytes: number;
  readonly maxEvents?: number;
  /** Stop walking backwards once this event closes the state question. */
  readonly stop: (event: Event) => boolean;
  readonly signal?: AbortSignal;
}

const TAIL_CHUNK_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

export async function readEventTailBounded(options: EventTailReadOptions): Promise<EventTailRead> {
  let fileSize: number;
  try {
    fileSize = (await stat(options.eventsFile)).size;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return emptyRead("missing", 0);
    }
    return emptyRead("unreadable", 0);
  }

  if (fileSize === 0) {
    return {
      status: "ok",
      events: [],
      complete: true,
      bytesRead: 0,
      eventsRead: 0,
      fileSize,
    };
  }

  if (isAborted(options.signal)) {
    return {
      status: "ok",
      events: [],
      complete: false,
      bytesRead: 0,
      eventsRead: 0,
      fileSize,
    };
  }

  const maxBytes = Math.max(0, options.maxBytes);
  if (maxBytes === 0) {
    return {
      status: "ok",
      events: [],
      complete: false,
      bytesRead: 0,
      eventsRead: 0,
      fileSize,
    };
  }

  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(options.eventsFile, "r");
  } catch (error) {
    return emptyRead(
      isNodeError(error) && error.code === "ENOENT" ? "missing" : "unreadable",
      fileSize,
    );
  }

  const newestFirst: Event[] = [];
  let bytesRead = 0;
  let eventsRead = 0;
  let complete = false;
  let stopReached = false;
  let budgetHit = false;
  let leftover = Buffer.alloc(0);
  let end = fileSize;

  const processLine = (lineBytes: Buffer): boolean => {
    if (lineBytes.length === 0) {
      return true;
    }
    const line = lineBytes.toString("utf8");
    if (line.trim().length === 0) {
      return true;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A torn trailing line must never invalidate the rest of the tail.
      return true;
    }
    if (!isEventLike(parsed)) {
      return true;
    }
    eventsRead += 1;
    newestFirst.push(parsed);
    if (options.stop(parsed)) {
      stopReached = true;
      return false;
    }
    if (options.maxEvents !== undefined && eventsRead >= options.maxEvents) {
      budgetHit = true;
      return false;
    }
    return true;
  };

  try {
    while (end > 0 && !stopReached && !budgetHit) {
      if (isAborted(options.signal)) {
        break;
      }
      const remainingBudget = maxBytes - bytesRead;
      if (remainingBudget <= 0) {
        break;
      }
      const chunkLength = Math.min(TAIL_CHUNK_BYTES, remainingBudget, end);
      const start = end - chunkLength;
      const chunk = Buffer.allocUnsafe(chunkLength);
      let filled = 0;
      while (filled < chunkLength) {
        const result = await handle.read(chunk, filled, chunkLength - filled, start + filled);
        if (result.bytesRead === 0) {
          break;
        }
        filled += result.bytesRead;
      }
      if (filled === 0) {
        break;
      }
      bytesRead += filled;
      const readChunk = filled === chunkLength ? chunk : chunk.subarray(0, filled);
      const buffer = leftover.length === 0 ? readChunk : Buffer.concat([readChunk, leftover]);
      const isFileStart = start === 0;

      let cursor = buffer.length;
      let consumedToStart = false;
      let keepGoing = true;
      while (cursor > 0) {
        const newlineIndex = buffer.lastIndexOf(NEWLINE, cursor - 1);
        if (newlineIndex === -1) {
          if (isFileStart) {
            keepGoing = processLine(buffer.subarray(0, cursor));
            consumedToStart = true;
          } else {
            // Keep the incomplete head line (including its terminating newline
            // when one is already present) for the next earlier chunk.
            const includeNewline = buffer[cursor] === NEWLINE;
            leftover = Buffer.from(buffer.subarray(0, includeNewline ? cursor + 1 : cursor));
          }
          break;
        }
        keepGoing = processLine(buffer.subarray(newlineIndex + 1, cursor));
        if (!keepGoing) {
          break;
        }
        cursor = newlineIndex;
        if (cursor === 0) {
          // A newline at the first byte terminates a line whose content starts
          // in an earlier chunk. Preserve it for that chunk's parse.
          if (!isFileStart) {
            leftover = Buffer.from(buffer.subarray(0, 1));
          } else {
            consumedToStart = true;
          }
          break;
        }
      }

      if (!keepGoing) {
        break;
      }
      if (consumedToStart) {
        leftover = Buffer.alloc(0);
        complete = true;
        break;
      }
      end = start;
      if (end === 0) {
        // Safety net: a chunk boundary can never leave bytes unaccounted for.
        complete = leftover.length === 0;
        break;
      }
    }
  } catch {
    await handle.close().catch(() => undefined);
    return {
      status: bytesRead === 0 ? "unreadable" : "ok",
      events: newestFirst.reverse(),
      complete: false,
      bytesRead,
      eventsRead,
      fileSize,
    };
  }
  await handle.close().catch(() => undefined);

  if (stopReached) {
    complete = true;
  }

  return {
    status: "ok",
    events: newestFirst.reverse(),
    complete,
    bytesRead,
    eventsRead,
    fileSize,
  };
}

function emptyRead(status: "missing" | "unreadable", fileSize: number): EventTailRead {
  return {
    status,
    events: [],
    complete: false,
    bytesRead: 0,
    eventsRead: 0,
    fileSize,
  };
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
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
