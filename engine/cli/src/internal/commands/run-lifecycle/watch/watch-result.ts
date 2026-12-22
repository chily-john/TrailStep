import {
  type authoring,
  describeWatchCrash,
  extractWatchTerminalFailure,
  isPlainObject,
  type PublicWatchRunState,
  type RunEventLineEntry,
  type RunStateClassification,
  readWaitAnswerFile,
  readWaitQuestion,
  readWaitRequest,
  type WatchCrash,
  type WatchStopDecision,
  waitEventBranchId,
} from "@trailstep/core";

import { summarizeTrailTransition } from "./watch-log.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export type WatchVerbosity = "brief" | "normal" | "full";
export type WatchWaitFor = "attention" | "terminal";

/** Default blocking budget: 240 minutes (no server-side ceiling). */
export const watchDefaultMaxWaitMs = 240 * 60 * 1000;
const watchDigestLimit = 50;
const watchLineLimit = 200;
/** Per-entry normal-digest message cap; the truncation marker is inside the cap. */
const watchDigestMessageLimit = 500;
const watchDigestMessageMarker = "...";

interface WatchWait {
  readonly waitId: string;
  readonly stepId?: string;
  readonly branchId: string;
  readonly question?: string;
  readonly answerFile?: string;
  readonly schema?: unknown;
}

interface WatchDigestEntry {
  readonly type: Event["type"];
  readonly stepId?: string;
  readonly message?: string;
}

export interface WatchResult {
  readonly state: PublicWatchRunState;
  readonly runId: string;
  readonly sinceCursor: number;
  readonly cursor: number;
  readonly timedOut: boolean;
  readonly lastEventType?: Event["type"];
  readonly step?: string;
  readonly requestedWaitMs: number;
  readonly effectiveWaitMs: number;
  readonly truncated?: boolean;
  readonly output?: unknown;
  readonly failure?: authoring.Failure;
  readonly waits?: readonly WatchWait[];
  readonly crash?: WatchCrash;
  readonly digest?: readonly WatchDigestEntry[];
  readonly lines?: readonly string[];
}

export interface BuildWatchResultInput {
  readonly runNameOrRunDir: string;
  readonly runDir: string;
  readonly verbosity: WatchVerbosity;
  readonly classification: RunStateClassification;
  readonly decision: WatchStopDecision;
  readonly trailEvents: readonly Event[];
  readonly consumedEntries: readonly RunEventLineEntry[];
  readonly sinceCursor: number;
  readonly readOffset: number;
  readonly requestedWaitMs: number;
  readonly timedOut: boolean;
}

/** Build the single machine watch snapshot for one stop/timeout/abort outcome. */
export async function buildWatchResult(input: BuildWatchResultInput): Promise<WatchResult> {
  const state = input.decision.state;
  const transition = summarizeTrailTransition(input.trailEvents);
  const limit = input.verbosity === "full" ? watchLineLimit : watchDigestLimit;
  const emittedEntries = input.consumedEntries.slice(0, limit);
  const truncated =
    input.verbosity === "brief" ? undefined : input.consumedEntries.length > emittedEntries.length;
  const fallbackCursor =
    input.readOffset >= input.sinceCursor ? input.readOffset : input.sinceCursor;
  const cursor =
    input.verbosity === "full"
      ? (emittedEntries.at(-1)?.endOffset ?? fallbackCursor)
      : fallbackCursor;

  const base: MutableWatchResult = {
    state,
    runId: input.runNameOrRunDir,
    sinceCursor: input.sinceCursor,
    cursor,
    timedOut: input.timedOut,
    ...(transition.lastEventType === undefined ? {} : { lastEventType: transition.lastEventType }),
    ...(transition.step === undefined ? {} : { step: transition.step }),
    requestedWaitMs: input.requestedWaitMs,
    effectiveWaitMs: input.requestedWaitMs,
  };

  if (input.verbosity === "normal") {
    base.truncated = truncated === true;
    base.digest = emittedEntries.map(toDigestEntry);
  } else if (input.verbosity === "full") {
    base.truncated = truncated === true;
    base.lines = emittedEntries.map((entry) => entry.line);
  }

  switch (state) {
    case "terminal": {
      const terminal = input.classification.terminalEvent;
      if (terminal === undefined) {
        return base;
      }
      if (terminal.type === "workflow.completed") {
        const output = terminal.payload.output;
        if (output !== undefined) {
          base.output = output;
        }
        return base;
      }
      const failure = input.decision.terminalFailure ?? extractWatchTerminalFailure(terminal);
      if (failure !== undefined) {
        base.failure = failure;
      }
      return base;
    }
    case "waiting":
      base.waits = await extractWatchWaits(input.runDir, input.classification.pendingWaits);
      return base;
    case "crashed":
      base.crash = input.decision.crash ?? describeWatchCrash(input.classification);
      return base;
    default:
      return base;
  }
}

interface MutableWatchResult {
  state: PublicWatchRunState;
  runId: string;
  sinceCursor: number;
  cursor: number;
  timedOut: boolean;
  lastEventType?: Event["type"];
  step?: string;
  requestedWaitMs: number;
  effectiveWaitMs: number;
  truncated?: boolean;
  output?: unknown;
  failure?: authoring.Failure;
  waits?: readonly WatchWait[];
  crash?: WatchCrash;
  digest?: readonly WatchDigestEntry[];
  lines?: readonly string[];
}

async function extractWatchWaits(
  runDir: string,
  pendingWaits: readonly Event[],
): Promise<WatchWait[]> {
  const waits: WatchWait[] = [];
  for (const event of pendingWaits) {
    const waitId = typeof event.payload.waitId === "string" ? event.payload.waitId : "";
    const stepId = event.stepId;
    const question = readWaitQuestion(event);
    const answerFile = readWaitAnswerFile(event);
    const schema = await readWaitSchema(runDir, event);
    waits.push({
      waitId,
      ...(stepId === undefined ? {} : { stepId }),
      branchId: waitEventBranchId(event),
      ...(question === undefined ? {} : { question }),
      ...(answerFile === undefined ? {} : { answerFile }),
      ...(schema === undefined ? {} : { schema }),
    });
  }
  return waits;
}

async function readWaitSchema(runDir: string, event: Event): Promise<unknown> {
  const artifactPaths = event.payload.artifactPaths;
  if (!isPlainObject(artifactPaths)) {
    return undefined;
  }
  const requestFile = artifactPaths.requestFile;
  if (typeof requestFile !== "string") {
    return undefined;
  }
  const read = await readWaitRequest({ runDir, requestFile });
  return read.status === "found" ? read.request.outputSchema : undefined;
}

function toDigestEntry(entry: RunEventLineEntry): WatchDigestEntry {
  const message = entry.event.payload.message;
  return {
    type: entry.event.type,
    ...(entry.event.stepId === undefined ? {} : { stepId: entry.event.stepId }),
    ...(typeof message === "string" && message.trim() !== ""
      ? { message: capDigestMessage(message) }
      : {}),
  };
}

function capDigestMessage(message: string): string {
  if (message.length <= watchDigestMessageLimit) {
    return message;
  }
  const retained = watchDigestMessageLimit - watchDigestMessageMarker.length;
  return `${message.slice(0, retained)}${watchDigestMessageMarker}`;
}
