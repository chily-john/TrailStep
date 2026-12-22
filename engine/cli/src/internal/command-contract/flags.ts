import { CliUsageError } from "./command-contract.js";

/**
 * Parsed command flags keyed by the flag name without its leading dashes.
 *
 * Boolean flags are recorded as the string `"true"` so that every call site
 * keeps a single, uniform representation of "the flag was present".
 */
export type CommandFlags = Record<string, string | undefined>;

/** One parsed flag occurrence in argv order. */
export interface ParsedCommandFlag {
  readonly flag: string;
  readonly value: string;
}

export interface CommandFlagParserOptions {
  /** Command label used in error messages, e.g. `"trailstep add"`. */
  readonly commandLabel: string;
  /** Flags that take no value, e.g. `"--force"`. */
  readonly booleanFlags?: readonly string[];
  /** Flags that take a value, e.g. `"--scope"`. */
  readonly valueFlags?: readonly string[];
  /** Value flags that also accept the `--flag=value` form. */
  readonly equalsValueFlags?: readonly string[];
  /**
   * How a flag that is neither boolean nor value is handled. Defaults to `"error"`.
   * `"value"` accepts arbitrary `--key value` pairs, used by generated input flags.
   */
  readonly onUnknownFlag?: "error" | "ignore" | "value";
  /** How a value flag without a value is handled. Defaults to `"error"`. */
  readonly onMissingValue?: "error" | "ignore";
  /** Whether an empty string counts as a value. Defaults to `false`. */
  readonly allowEmptyValue?: boolean;
  /** Value flags whose value must not look like another long option. */
  readonly rejectOptionLikeValueFlags?: readonly string[];
  /** Custom message for a missing value on one option. */
  readonly formatMissingValue?: (option: string) => string;
  /** Options rejected with a dedicated message before normal parsing. */
  readonly rejectedFlags?: Readonly<Record<string, string>>;
  /** When supplied, non-option arguments are collected here instead of rejected. */
  readonly positionals?: string[];
  /** When supplied, every parsed flag is recorded here in argv order. */
  readonly occurrences?: ParsedCommandFlag[];
}

/**
 * Shared `--flag` / `--flag value` parser for the CLI commands.
 *
 * The parser is deliberately shape-driven so that each command keeps parsing
 * exactly what it parsed before: the caller declares which flags exist,
 * whether they take a value, and how unknown flags or missing values are
 * reported. Unknown flags and missing values throw {@link CliUsageError} with
 * the command label of the calling command.
 */
export function parseCommandFlags(
  argv: readonly string[],
  options: CommandFlagParserOptions,
): CommandFlags {
  const booleanFlags = new Set(options.booleanFlags ?? []);
  const valueFlags = new Set(options.valueFlags ?? []);
  const equalsValueFlags = new Set(options.equalsValueFlags ?? []);
  const rejectOptionLikeValueFlags = new Set(options.rejectOptionLikeValueFlags ?? []);
  const allowEmptyValue = options.allowEmptyValue ?? false;
  const onUnknownFlag = options.onUnknownFlag ?? "error";
  const onMissingValue = options.onMissingValue ?? "error";
  const flags: CommandFlags = {};

  const missingValueMessage = (option: string): string =>
    options.formatMissingValue?.(option) ?? `Missing value for ${option}.`;

  const record = (flag: string, value: string): void => {
    flags[flag] = value;
    options.occurrences?.push({ flag, value });
  };

  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === undefined) {
      continue;
    }

    const equalsIndex = option.startsWith("--") ? option.indexOf("=") : -1;
    const rejectedMessage =
      options.rejectedFlags?.[option] ??
      (equalsIndex > 2 ? options.rejectedFlags?.[option.slice(0, equalsIndex)] : undefined);
    if (rejectedMessage !== undefined) {
      throw new CliUsageError(rejectedMessage);
    }

    if (booleanFlags.has(option)) {
      record(option.slice(2), "true");
      continue;
    }

    if (equalsIndex > 2) {
      const flagToken = option.slice(0, equalsIndex);
      if (valueFlags.has(flagToken) && equalsValueFlags.has(flagToken)) {
        record(flagToken.slice(2), option.slice(equalsIndex + 1));
        continue;
      }
    }

    if (valueFlags.has(option)) {
      const value = argv[index + 1];
      const optionLike = rejectOptionLikeValueFlags.has(option) && value?.startsWith("--") === true;
      if (value === undefined || (!allowEmptyValue && value.length === 0) || optionLike) {
        if (onMissingValue === "ignore") {
          continue;
        }
        throw new CliUsageError(missingValueMessage(option));
      }

      record(option.slice(2), value);
      index += 1;
      continue;
    }

    if (options.positionals !== undefined && !option.startsWith("--")) {
      options.positionals.push(option);
      continue;
    }

    if (onUnknownFlag === "ignore") {
      continue;
    }

    if (onUnknownFlag === "value" && option.startsWith("--") && option.length > 2) {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0) {
        if (onMissingValue === "ignore") {
          continue;
        }
        throw new CliUsageError(missingValueMessage(option));
      }
      record(option.slice(2), value);
      index += 1;
      continue;
    }

    throw new CliUsageError(`Unknown option for ${options.commandLabel}: ${option}`);
  }

  return flags;
}
