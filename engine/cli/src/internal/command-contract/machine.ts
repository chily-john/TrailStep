import { isPlainObject } from "@trailstep/core";

import { COMMAND_CATALOG, COMMAND_FLAG_SPECS } from "./command-catalog.js";

/**
 * Shared CLI machine-mode contract.
 *
 * One owner for emitting the bare JSON success payload and the single
 * `{error:{code,message,details}}` failure object, plus the exit-code rule.
 * Commands never write machine envelopes themselves.
 */

export interface MachineIo {
  writeLine: (line: string) => void;
  writeError: (line: string) => void;
}

export interface MachineFailure {
  /** Stable snake_case machine discriminator. */
  readonly code: string;
  /** One actionable sentence for the caller. */
  readonly message: string;
  /** Structured diagnostics/suggestions/schema payload. */
  readonly details?: unknown;
  /** Process exit code. Defaults to 1; watch keeps its own 2/3 codes. */
  readonly exitCode?: number;
}

export interface CliCommandErrorOptions {
  readonly details?: unknown;
  readonly exitCode?: number;
}

/** A typed CLI failure that renders cleanly in human mode and as the machine envelope. */
export class CliCommandError extends Error {
  readonly code: string;
  readonly details: unknown;
  readonly exitCode: number;

  constructor(code: string, message: string, options: CliCommandErrorOptions = {}) {
    super(message);
    this.name = "CliCommandError";
    this.code = code;
    this.details = options.details;
    this.exitCode = options.exitCode ?? 1;
  }
}

/** Emit one bare JSON payload on stdout (no `{ok,data}` wrapper) and exit 0. */
export function emitMachineSuccess(io: Pick<MachineIo, "writeLine">, payload: unknown): number {
  io.writeLine(JSON.stringify(payload) ?? "null");
  return 0;
}

/** Emit the single machine error object on stderr and exit non-zero. */
export function writeMachineFailure(
  io: Pick<MachineIo, "writeError">,
  failure: MachineFailure,
): number {
  const payload = {
    error: {
      code: failure.code,
      message: failure.message,
      details: normalizeDetails(failure.details),
    },
  };
  io.writeError(JSON.stringify(payload));
  return failure.exitCode ?? 1;
}

/**
 * Whether an argv invocation asks for the shared machine JSON mode.
 *
 * `answer` and `continue` use `--json` as an answer/interactive-output input
 * value, so they opt into machine output with the explicit `--machine-json`
 * flag; every other command uses `--json` directly.
 */
export function argvRequestsMachineJson(argv: readonly string[]): boolean {
  const token = argv[0];
  if (token === undefined) {
    return false;
  }

  let spec: {
    readonly booleanFlags: readonly string[];
    readonly valueFlags: readonly string[];
    readonly rejectedFlags?: Readonly<Record<string, string>>;
  };
  let unknownFlagTakesValue = false;
  const catalogEntry = COMMAND_CATALOG.find(
    (entry) =>
      entry.literal === token &&
      (entry.dispatch === "literal" || (entry.dispatch === "single-token" && argv.length === 1)),
  );
  if (catalogEntry !== undefined) {
    // Every registered command parses machine mode from its own catalog flags;
    // answer/continue expose --machine-json because their --json is a value.
    spec = COMMAND_FLAG_SPECS[catalogEntry.literal];
    // `pipe` accepts dynamic `--<input-key> <value>` flags whose values may
    // look like flags; treat unknown flags as taking a value.
    if (catalogEntry.literal === "pipe") {
      unknownFlagTakesValue = true;
    }
  } else {
    // The fallback dispatcher serves the bare `trailstep <workflow-ref>` run
    // form (and the reserved `run` token); both accept dynamic input flags.
    spec = COMMAND_FLAG_SPECS.run;
    unknownFlagTakesValue = true;
  }

  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) {
      continue;
    }
    const equalsIndex = argument.startsWith("--") ? argument.indexOf("=") : -1;
    const rejectedKey = equalsIndex > 2 ? argument.slice(0, equalsIndex) : argument;
    if (
      spec.rejectedFlags?.[argument] !== undefined ||
      spec.rejectedFlags?.[rejectedKey] !== undefined
    ) {
      // Rejected flags (including --flag=value forms) fail the command but take
      // no value; the remaining arguments (including --json) still select machine mode.
      continue;
    }
    if (spec.booleanFlags.includes(argument)) {
      if (argument === "--json" || argument === "--machine-json") {
        return true;
      }
      continue;
    }
    if (spec.valueFlags.includes(argument)) {
      index += 1;
      continue;
    }
    if (unknownFlagTakesValue && argument.startsWith("--") && argument.length > 2) {
      index += 1;
    }
  }
  return false;
}

function normalizeDetails(details: unknown): Record<string, unknown> {
  if (details === undefined) {
    return {};
  }
  if (isPlainObject(details)) {
    return details;
  }
  return { value: details };
}
