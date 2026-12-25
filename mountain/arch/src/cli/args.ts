/**
 * Argument parsing for the architecture CLI (Story 106).
 *
 * The surface is deliberately small: four scopes (`--report`, `--check`,
 * `--changed`, `--ratchet`), two machine formats (`--json`, `--sarif`), one
 * explicit base for CI (`--base <ref-or-commit>`), one explainer
 * (`--explain <rule>`), one artifact path override (`--out <path>`), the skill
 * emitter (`--emit-skill <path>`, Story 110), the prompt-snippet emitter
 * (`--emit-prompt <path>`, W2), and the knip-backed dead-code lane
 * (`--dead-code`, V-10) with its `--gate` / `--fail-on-unallowlisted` switches.
 * There are no per-rule flags: severity lives in the manifest (parent §8.2), so
 * a `--skip G1`-style toggle has no place in this parser.
 */

import type { CliFormat, CliMode, CliOptions } from "./checks/checks.js";

export type { CliFormat, CliMode, CliOptions };

/** A command line the CLI refuses to run; the entrypoint exits 2. */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export { helpText } from "./help.js";

interface FlagValue {
  readonly value: string;
  readonly next: number;
}

function flagValue(
  argv: readonly string[],
  index: number,
  flag: string,
  inline: string | null,
): FlagValue {
  if (inline !== null) {
    if (inline === "") {
      throw new CliUsageError(`${flag} requires a value.`);
    }
    return { value: inline, next: index + 1 };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new CliUsageError(`${flag} requires a value.`);
  }
  return { value: next, next: index + 2 };
}

function splitFlag(argument: string): { name: string; inline: string | null } {
  const equals = argument.indexOf("=");
  if (equals === -1) {
    return { name: argument, inline: null };
  }
  return { name: argument.slice(0, equals), inline: argument.slice(equals + 1) };
}

/**
 * Kept as a function so the check reads `mode` as the full `CliMode` union; the
 * `--changed` assignment happens inside `setMode`, which TypeScript's control
 * flow does not trace into a closure.
 */
function validateBaseMode(mode: CliMode, base: string | null): void {
  if (base !== null && mode !== "changed" && mode !== "ratchet") {
    throw new CliUsageError("--base is only valid in changed or ratchet mode.");
  }
}

function modeAllowsOut(mode: CliMode): boolean {
  return mode === "report" || mode === "check" || mode === "dead-code";
}

/**
 * Kept as a function for the same control-flow reason as `validateBaseMode`:
 * the `mode` local is narrowed by the parser's own assignments, and an inline
 * `mode === "dead-code"` inside a case reads as unreachable.
 */
function isDeadCodeLane(mode: CliMode): boolean {
  return mode === "dead-code";
}

/**
 * `--gate` and `--fail-on-unallowlisted` are dead-code-only switches; the
 * stricter one needs the weaker one, so a promotion command cannot silently
 * skip allowlist integrity.
 */
function validateDeadCodeFlags(options: {
  readonly mode: CliMode;
  readonly gate: boolean;
  readonly failOnUnallowlisted: boolean;
  readonly format: CliFormat;
}): void {
  if (options.mode === "dead-code" && options.format === "sarif") {
    throw new CliUsageError("--sarif is not valid with --dead-code.");
  }
  if (options.gate && options.mode !== "dead-code") {
    throw new CliUsageError("--gate is only valid with --dead-code.");
  }
  if (options.failOnUnallowlisted && options.mode !== "dead-code") {
    throw new CliUsageError("--fail-on-unallowlisted is only valid with --dead-code.");
  }
  if (options.failOnUnallowlisted && !options.gate) {
    throw new CliUsageError("--fail-on-unallowlisted requires --gate.");
  }
}

/**
 * Kept as a function for the same reason as `validateBaseMode`: `--ratchet` is
 * assigned inside `setMode`, which TypeScript's control flow does not trace
 * into a closure, so an inline `mode === "ratchet"` reads as unreachable.
 */
function validateRatchetMode(mode: CliMode, base: string | null, format: CliFormat): void {
  if (mode !== "ratchet") {
    return;
  }
  if (base === null) {
    throw new CliUsageError(
      "--ratchet requires --base <ref-or-commit>: the merge base to compare HEAD against.",
    );
  }
  if (format === "sarif") {
    throw new CliUsageError(
      "--sarif is not valid with --ratchet: the ratchet compares counts, not diagnostics.",
    );
  }
}

/** Parses argv (without `node` and the script path). Throws `CliUsageError`. */
export function parseCliArgs(argv: readonly string[]): CliOptions {
  let mode: CliMode = "report";
  let modeExplicit = false;
  let format: CliFormat = "human";
  let rule: string | null = null;
  let out: string | null = null;
  let base: string | null = null;
  let root: string | null = null;
  let configDirectory: string | null = null;
  let manifestPath: string | null = null;
  let emitSkill: string | null = null;
  let emitPrompt: string | null = null;
  let gate = false;
  let failOnUnallowlisted = false;
  let reportExplicit = false;

  const setMode = (next: CliMode): void => {
    if (modeExplicit && mode !== next) {
      // `--report` is also the dead-code lane's report variant, so the two
      // compose in either order instead of fighting over one enum value.
      if (mode === "report" && next === "dead-code") {
        mode = next;
        return;
      }
      throw new CliUsageError(
        "--report, --check, --changed, --ratchet and --dead-code are mutually exclusive.",
      );
    }
    mode = next;
    modeExplicit = true;
  };

  for (let index = 0; index < argv.length; ) {
    const argument = argv[index] ?? "";
    const { name, inline } = splitFlag(argument);

    switch (name) {
      case "--help":
      case "-h":
        return {
          mode,
          format,
          rule,
          out,
          base,
          root,
          configDirectory,
          manifestPath,
          gate,
          failOnUnallowlisted,
          help: true,
        };
      case "--report":
        if (inline !== null) {
          throw new CliUsageError("--report takes no value.");
        }
        if (isDeadCodeLane(mode)) {
          // The dead-code lane's report variant; mutually exclusive with --gate.
          if (gate) {
            throw new CliUsageError("--report and --gate are mutually exclusive.");
          }
          reportExplicit = true;
          index += 1;
          break;
        }
        setMode("report");
        reportExplicit = true;
        index += 1;
        break;
      case "--check":
        if (inline !== null) {
          throw new CliUsageError("--check takes no value.");
        }
        setMode("check");
        index += 1;
        break;
      case "--changed":
        if (inline !== null) {
          throw new CliUsageError("--changed takes no value.");
        }
        setMode("changed");
        index += 1;
        break;
      case "--ratchet":
        if (inline !== null) {
          throw new CliUsageError("--ratchet takes no value.");
        }
        setMode("ratchet");
        index += 1;
        break;
      case "--dead-code":
        if (inline !== null) {
          throw new CliUsageError("--dead-code takes no value.");
        }
        setMode("dead-code");
        index += 1;
        break;
      case "--gate":
        if (inline !== null) {
          throw new CliUsageError("--gate takes no value.");
        }
        if (reportExplicit) {
          throw new CliUsageError("--report and --gate are mutually exclusive.");
        }
        gate = true;
        index += 1;
        break;
      case "--fail-on-unallowlisted":
        if (inline !== null) {
          throw new CliUsageError("--fail-on-unallowlisted takes no value.");
        }
        failOnUnallowlisted = true;
        index += 1;
        break;
      case "--explain": {
        if (modeExplicit && mode !== "explain") {
          throw new CliUsageError("--explain cannot be combined with another mode.");
        }
        const parsed = flagValue(argv, index, "--explain", inline);
        mode = "explain";
        modeExplicit = true;
        rule = parsed.value;
        index = parsed.next;
        break;
      }
      case "--json": {
        if (inline !== null) {
          throw new CliUsageError("--json takes no value.");
        }
        if (format !== "human" && format !== "json") {
          throw new CliUsageError("--json and --sarif are mutually exclusive.");
        }
        format = "json";
        index += 1;
        break;
      }
      case "--sarif": {
        if (inline !== null) {
          throw new CliUsageError("--sarif takes no value.");
        }
        if (format !== "human" && format !== "sarif") {
          throw new CliUsageError("--json and --sarif are mutually exclusive.");
        }
        format = "sarif";
        index += 1;
        break;
      }
      case "--out": {
        const parsed = flagValue(argv, index, "--out", inline);
        out = parsed.value;
        index = parsed.next;
        break;
      }
      case "--base": {
        const parsed = flagValue(argv, index, "--base", inline);
        base = parsed.value;
        index = parsed.next;
        break;
      }
      case "--root": {
        const parsed = flagValue(argv, index, "--root", inline);
        root = parsed.value;
        index = parsed.next;
        break;
      }
      case "--config-dir": {
        const parsed = flagValue(argv, index, "--config-dir", inline);
        configDirectory = parsed.value;
        index = parsed.next;
        break;
      }
      case "--manifest": {
        const parsed = flagValue(argv, index, "--manifest", inline);
        manifestPath = parsed.value;
        index = parsed.next;
        break;
      }
      case "--emit-skill": {
        if (modeExplicit && mode !== "emit-skill") {
          throw new CliUsageError("--emit-skill cannot be combined with another mode.");
        }
        const parsed = flagValue(argv, index, "--emit-skill", inline);
        mode = "emit-skill";
        modeExplicit = true;
        emitSkill = parsed.value;
        index = parsed.next;
        break;
      }
      case "--emit-prompt": {
        if (modeExplicit && mode !== "emit-prompt") {
          throw new CliUsageError("--emit-prompt cannot be combined with another mode.");
        }
        const parsed = flagValue(argv, index, "--emit-prompt", inline);
        mode = "emit-prompt";
        modeExplicit = true;
        emitPrompt = parsed.value;
        index = parsed.next;
        break;
      }
      default: {
        if (argument.startsWith("-")) {
          throw new CliUsageError(`unknown flag "${argument}".`);
        }
        if (mode === "explain" && rule === null) {
          rule = argument;
          index += 1;
          break;
        }
        throw new CliUsageError(`unexpected argument "${argument}".`);
      }
    }
  }

  if (mode === "explain" && rule === null) {
    throw new CliUsageError("--explain requires a rule ID.");
  }
  if (mode !== "explain" && rule !== null) {
    throw new CliUsageError("a rule ID is only valid with --explain.");
  }
  if (out !== null && !modeAllowsOut(mode)) {
    throw new CliUsageError("--out is only valid in report, check or dead-code mode.");
  }
  validateDeadCodeFlags({ mode, gate, failOnUnallowlisted, format });
  validateBaseMode(mode, base);
  validateRatchetMode(mode, base, format);
  if (mode === "explain" && format !== "human") {
    throw new CliUsageError("--json and --sarif are not valid with --explain.");
  }
  if (mode === "emit-skill" && format !== "human") {
    throw new CliUsageError("--json and --sarif are not valid with --emit-skill.");
  }
  if (mode === "emit-prompt" && format !== "human") {
    throw new CliUsageError("--json and --sarif are not valid with --emit-prompt.");
  }

  const options: CliOptions = {
    mode,
    format,
    rule,
    out,
    base,
    root,
    configDirectory,
    manifestPath,
    gate,
    failOnUnallowlisted,
    help: false,
  };
  if (emitSkill !== null) {
    return { ...options, emitSkill };
  }
  return emitPrompt === null ? options : { ...options, emitPrompt };
}
