import { open, stat } from "node:fs/promises";

import type { Event } from "../../../contracts/events/events.types.js";
import { isNodeError } from "../../../json/json.js";
import { parseEventLine } from "../run-store.js";

/**
 * Bounded, forwards read of only the first event line in `events.jsonl`.
 *
 * A summary tail scan can omit the root `workflow.started` event when the
 * trail exceeds the 64 KiB tail bound. This reader recovers root identity from
 * the head of the file without ever scanning onward: it reads at most
 * `maxBytes` from offset 0 and parses only the first line. If that line cannot
 * be completed or parsed within the cap, the result carries no event rather
 * than borrowing a later event (such as a child branch's event).
 */
export interface EventHeadRead {
  readonly status: "ok" | "missing" | "unreadable";
  /** The parsed first event line, when it was complete and valid within the cap. */
  readonly event?: Event;
  /** True when the first line was read to its end (or EOF) within the cap. */
  readonly complete: boolean;
  readonly bytesRead: number;
  readonly fileSize: number;
}

export interface EventHeadReadOptions {
  readonly eventsFile: string;
  /** Byte budget for the forward head read (64 KiB for summaries). */
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

const HEAD_CHUNK_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

export async function readFirstEventBounded(options: EventHeadReadOptions): Promise<EventHeadRead> {
  let fileSize: number;
  try {
    fileSize = (await stat(options.eventsFile)).size;
  } catch (error) {
    return emptyHead(isNodeError(error) && error.code === "ENOENT" ? "missing" : "unreadable", 0);
  }

  if (fileSize === 0) {
    return { status: "ok", complete: true, bytesRead: 0, fileSize };
  }

  if (isAborted(options.signal)) {
    return { status: "ok", complete: false, bytesRead: 0, fileSize };
  }

  const maxBytes = Math.max(0, options.maxBytes);
  if (maxBytes === 0) {
    return { status: "ok", complete: false, bytesRead: 0, fileSize };
  }

  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(options.eventsFile, "r");
  } catch (error) {
    return emptyHead(
      isNodeError(error) && error.code === "ENOENT" ? "missing" : "unreadable",
      fileSize,
    );
  }

  let bytesRead = 0;
  const lineChunks: Buffer[] = [];
  let foundNewline = false;
  let reachedEof = false;
  let aborted = false;
  let readFailed = false;

  try {
    while (bytesRead < maxBytes && !foundNewline) {
      if (isAborted(options.signal)) {
        aborted = true;
        break;
      }
      const remainingFile = fileSize - bytesRead;
      if (remainingFile <= 0) {
        reachedEof = true;
        break;
      }
      const chunkLength = Math.min(HEAD_CHUNK_BYTES, maxBytes - bytesRead, remainingFile);
      const chunk = Buffer.allocUnsafe(chunkLength);
      const { bytesRead: read } = await handle.read(chunk, 0, chunkLength, bytesRead);
      if (read === 0) {
        reachedEof = true;
        break;
      }
      bytesRead += read;
      const part = read === chunkLength ? chunk : chunk.subarray(0, read);
      const newlineIndex = part.indexOf(NEWLINE);
      if (newlineIndex !== -1) {
        lineChunks.push(part.subarray(0, newlineIndex));
        foundNewline = true;
        break;
      }
      lineChunks.push(part);
      if (bytesRead >= fileSize) {
        reachedEof = true;
        break;
      }
    }
  } catch {
    readFailed = true;
  }
  await handle.close().catch(() => undefined);

  if (readFailed) {
    return {
      status: bytesRead === 0 ? "unreadable" : "ok",
      complete: false,
      bytesRead,
      fileSize,
    };
  }
  if (aborted) {
    return { status: "ok", complete: false, bytesRead, fileSize };
  }
  if (!foundNewline && !reachedEof) {
    // The first line continues past the byte budget: never scan onward.
    return { status: "ok", complete: false, bytesRead, fileSize };
  }

  const line = Buffer.concat(lineChunks).toString("utf8");
  const parsed = parseEventLine(line);
  return {
    status: "ok",
    complete: true,
    bytesRead,
    fileSize,
    ...(parsed.ok ? { event: parsed.event } : {}),
  };
}

function emptyHead(status: "missing" | "unreadable", fileSize: number): EventHeadRead {
  return { status, complete: false, bytesRead: 0, fileSize };
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
