import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
  type ParsedCommandFlag,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import { PIPE_REF_MAX_SEGMENTS } from "../../../workflows/reference/reference.js";
import type { InputOverride, InputSource } from "../../input/input.js";
import { parseSetAssignment } from "../run/run.js";

export interface PipeCommandArgs {
  readonly expression: string;
  readonly refs: readonly string[];
  readonly input?: InputSource;
  readonly inputOverrides?: readonly InputOverride[];
  readonly save?: string;
  readonly force?: boolean;
  readonly json?: boolean;
}

const PIPE_USAGE =
  "Usage: trailstep pipe \"<ref> | <ref> [| ...]\" [--input '<json>' | --input-file <path|->] [--set <path=value>] [--<input-key> <value>] [--save <name>] [--force] [--json]";

/**
 * Parses the quoted `|`-separated composition expression and the shared input
 * flags in-process (never through a shell). Refs are trimmed and must be
 * non-empty; exactly one positional expression is accepted.
 */
export function parsePipeInvocation(argv: readonly string[]): PipeCommandArgs {
  const rest = argv[0] === "pipe" ? argv.slice(1) : argv;
  const positionals: string[] = [];
  const occurrences: ParsedCommandFlag[] = [];
  parseCommandFlags(rest, {
    commandLabel: "trailstep pipe",
    booleanFlags: COMMAND_FLAG_SPECS.pipe.booleanFlags,
    valueFlags: COMMAND_FLAG_SPECS.pipe.valueFlags,
    onUnknownFlag: "value",
    positionals,
    occurrences,
  });

  if (positionals.length === 0) {
    throw new CliUsageError(`Expected a pipe composition expression. ${PIPE_USAGE}`);
  }
  if (positionals.length > 1) {
    throw new CliUsageError(
      `Expected exactly one quoted pipe composition expression. ${PIPE_USAGE}`,
    );
  }
  const expression = positionals[0] as string;
  const refs = parsePipeComposition(expression);

  let inlineInput: string | undefined;
  let inputFile: string | undefined;
  let save: string | undefined;
  let force = false;
  let json = false;
  const inputOverrides: InputOverride[] = [];

  for (const occurrence of occurrences) {
    if (occurrence.flag === "json") {
      json = true;
      continue;
    }
    if (occurrence.flag === "force") {
      force = true;
      continue;
    }
    if (occurrence.flag === "input") {
      inlineInput = occurrence.value;
      continue;
    }
    if (occurrence.flag === "input-file") {
      inputFile = occurrence.value;
      continue;
    }
    if (occurrence.flag === "save") {
      save = occurrence.value;
      continue;
    }
    if (occurrence.flag === "set") {
      inputOverrides.push(parseSetAssignment(occurrence.value));
      continue;
    }
    inputOverrides.push({
      kind: "flag",
      path: occurrence.flag,
      rawValue: occurrence.value,
      source: `--${occurrence.flag}`,
    });
  }

  if (inlineInput !== undefined && inputFile !== undefined) {
    throw new CliUsageError("Choose either --input or --input-file, not both.");
  }
  if (force && save === undefined) {
    throw new CliUsageError("--force requires --save <name>.");
  }

  return {
    expression,
    refs,
    ...(inlineInput === undefined ? {} : { input: { kind: "inline" as const, json: inlineInput } }),
    ...(inputFile === undefined ? {} : { input: { kind: "file" as const, path: inputFile } }),
    ...(inputOverrides.length === 0 ? {} : { inputOverrides }),
    ...(save === undefined ? {} : { save }),
    ...(force ? { force: true } : {}),
    ...(json ? { json: true } : {}),
  };
}

function parsePipeComposition(expression: string): readonly string[] {
  if (expression.trim().length === 0) {
    throw new CliUsageError(`Pipe composition expression must not be empty. ${PIPE_USAGE}`);
  }
  const rawSegments = expression.split("|");
  if (rawSegments.length > PIPE_REF_MAX_SEGMENTS) {
    throw new CliUsageError(
      `Pipe composition supports at most ${PIPE_REF_MAX_SEGMENTS} stages. ${PIPE_USAGE}`,
    );
  }
  const segments: string[] = [];
  for (const raw of rawSegments) {
    const segment = raw.trim();
    if (segment.length === 0) {
      throw new CliUsageError(`Pipe composition contains an empty stage segment. ${PIPE_USAGE}`);
    }
    segments.push(segment);
  }
  return segments;
}
