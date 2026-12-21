import {
  CliUsageError,
  COMMAND_FLAG_SPECS,
  type ParsedCommandFlag,
  parseCommandFlags,
} from "../../../command-contract/command-contract.js";
import type { InputOverride } from "../../input/input.js";
import type { ParsedRunOptions } from "./run-command.types.js";

export function parseRunArgs(rest: readonly string[]): ParsedRunOptions | undefined {
  const occurrences: ParsedCommandFlag[] = [];
  parseCommandFlags(rest, {
    commandLabel: "trailstep run",
    booleanFlags: COMMAND_FLAG_SPECS.run.booleanFlags,
    valueFlags: COMMAND_FLAG_SPECS.run.valueFlags,
    onUnknownFlag: "value",
    rejectedFlags: {
      "--resume":
        "Legacy --resume is no longer supported. Use trailstep retry <workflow-ref> <runName> instead.",
    },
    occurrences,
  });

  let inlineInput: string | undefined;
  let inputFile: string | undefined;
  let json = false;
  const inputOverrides: InputOverride[] = [];

  for (const occurrence of occurrences) {
    if (occurrence.flag === "json") {
      json = true;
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

  const parsed: ParsedRunOptions = {
    ...(inlineInput === undefined ? {} : { input: { kind: "inline" as const, json: inlineInput } }),
    ...(inputFile === undefined ? {} : { input: { kind: "file" as const, path: inputFile } }),
    ...(inputOverrides.length === 0 ? {} : { inputOverrides }),
    ...(json ? { json: true } : {}),
  };

  return parsed.input === undefined && parsed.inputOverrides === undefined && parsed.json !== true
    ? undefined
    : parsed;
}

function parseSetAssignment(assignment: string): InputOverride {
  const equalsIndex = assignment.indexOf("=");
  if (equalsIndex <= 0) {
    throw new CliUsageError("Expected --set value in path=value form.");
  }

  const path = assignment.slice(0, equalsIndex);
  const rawValue = assignment.slice(equalsIndex + 1);
  if (rawValue.length === 0) {
    throw new CliUsageError(`Missing value for --set ${path}.`);
  }

  return { kind: "set", path, rawValue, source: `--set ${path}` };
}
