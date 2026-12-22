import type { authoring } from "@trailstep/core";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

/** Compact human transition line in the local watch-run.sh style. */
function formatWatchTransition(input: {
  readonly at: number;
  readonly startedAt: number;
  readonly state: string;
  readonly lastEventType?: string;
  readonly step?: string;
}): string {
  const elapsed = formatElapsed(input.at - input.startedAt);
  const type = (input.lastEventType ?? "none").padEnd(28);
  const step = (input.step ?? "-").padEnd(38);
  return `[${elapsed}] ${type} ${step} state=${input.state}`;
}

/** Periodic still line for a quiet watched run. */
function formatWatchStill(input: {
  readonly at: number;
  readonly startedAt: number;
  readonly state: string;
  readonly lastEventType?: string;
  readonly step?: string;
}): string {
  const elapsed = formatElapsed(input.at - input.startedAt);
  return `[${elapsed}] still ${input.lastEventType ?? "none"} / ${input.step ?? "-"} (state=${input.state})`;
}

export interface CompactWatchHumanTracker {
  observe(input: {
    readonly state: string;
    readonly lastEventType?: string;
    readonly step?: string;
    readonly now: number;
    readonly startedAt: number;
    readonly stillIntervalMs: number;
  }): void;
}

/** Emits one transition line on a signature change and throttled still lines. */
export function createCompactWatchHumanTracker(io: {
  readonly writeLine: (line: string) => void;
}): CompactWatchHumanTracker {
  let lastSignature: string | undefined;
  let lastPrintedAt = 0;
  return {
    observe(input) {
      const signature = `${input.state}|${input.lastEventType ?? ""}|${input.step ?? ""}`;
      if (signature !== lastSignature) {
        io.writeLine(
          formatWatchTransition({
            at: input.now,
            startedAt: input.startedAt,
            state: input.state,
            ...(input.lastEventType === undefined ? {} : { lastEventType: input.lastEventType }),
            ...(input.step === undefined ? {} : { step: input.step }),
          }),
        );
        lastSignature = signature;
        lastPrintedAt = input.now;
        return;
      }
      if (input.now - lastPrintedAt >= input.stillIntervalMs) {
        io.writeLine(
          formatWatchStill({
            at: input.now,
            startedAt: input.startedAt,
            state: input.state,
            ...(input.lastEventType === undefined ? {} : { lastEventType: input.lastEventType }),
            ...(input.step === undefined ? {} : { step: input.step }),
          }),
        );
        lastPrintedAt = input.now;
      }
    },
  };
}

/** One machine progress object for `--progress-jsonl` on stderr. */
export function formatWatchProgressLine(input: {
  readonly state: string;
  readonly lastEventType?: string;
  readonly step?: string;
  readonly elapsedMs: number;
}): string {
  return JSON.stringify({
    type: "progress",
    state: input.state,
    ...(input.lastEventType === undefined ? {} : { lastEventType: input.lastEventType }),
    ...(input.step === undefined ? {} : { step: input.step }),
    elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
  });
}

export function summarizeTrailTransition(events: readonly Event[]): {
  readonly lastEventType?: Event["type"];
  readonly step?: string;
} {
  const lastEventType: Event["type"] | undefined = events.at(-1)?.type;
  let step: string | undefined;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.stepId !== undefined) {
      step = event.stepId;
      break;
    }
  }
  return {
    ...(lastEventType === undefined ? {} : { lastEventType }),
    ...(step === undefined ? {} : { step }),
  };
}

function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(4)}m${String(seconds).padStart(2, "0")}s`;
}
