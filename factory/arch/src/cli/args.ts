/**
 * Argument parsing for the architecture CLI (Story 106).
 *
 * The surface is deliberately small: four scopes (`--report`, `--check`,
 * `--changed`, `--ratchet`), two machine formats (`--json`, `--sarif`), one
 * explicit base for CI (`--base <ref-or-commit>`), one explainer
 * (`--explain <rule>`), one artifact path override (`--out <path>`), the skill
 * emitter (`--emit-skill <path>`, Story 110), and the prompt-snippet emitter
 * (`--emit-prompt <path>`, W2). There are no per-rule flags: severity lives in
 * the manifest (parent §8.2), so a `--skip G1`-style toggle has no place in
 * this parser.
 */

export type CliMode =
  | "report"
  | "check"
  | "changed"
  | "ratchet"
  | "explain"
  | "emit-skill"
  | "emit-prompt";
export type CliFormat = "human" | "json" | "sarif";

export interface CliOptions {
  readonly mode: CliMode;
  readonly format: CliFormat;
  readonly rule: string | null;
  readonly out: string | null;
  /** Set only by `--base <ref>`; changed and ratchet modes only. */
  readonly base: string | null;
  /** Set only by `--emit-skill <path>`; absent for every other mode. */
  readonly emitSkill?: string;
  /** Set only by `--emit-prompt <path>`; absent for every other mode. */
  readonly emitPrompt?: string;
  readonly help: boolean;
}

/** A command line the CLI refuses to run; the entrypoint exits 2. */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

const HELP = `trailstep architecture gate (Story 106)

Usage:
  pnpm arch:check [--report] [--json | --sarif] [--out <path>]
  pnpm arch:check --check [--json | --sarif] [--out <path>]
  pnpm arch:check --changed [--base <ref-or-commit>] [--json | --sarif]
  pnpm arch:check --ratchet --base <ref-or-commit> [--json]
  pnpm arch:explain <rule>
  pnpm arch:check --emit-skill <path>
  pnpm arch:check --emit-prompt <path>

Modes:
  --report        Full-tree scorecard (the default). Writes the scorecard JSON
                  artifact and always exits 0, even when the strict set is red.
  --check         Full-tree blocking gate. Writes the same scorecard and prints
                  the same full diagnostic list, then exits 1 when any strict
                  violation exists and 0 when the tree is clean. JSON prints
                  {"scorecard": ..., "diagnostics": [...]}; SARIF carries the
                  same full diagnostics.
  --changed       Runs the strict set scoped to the files this working tree or
                  branch touches. Exits 1 when a touched file violates a strict
                  rule. Report-only rules never block.
  --ratchet       Measures the merge base and HEAD and fails when a tree's
                  strict count rises, when a block gate is demoted to report,
                  when a new blocking tree carries strict debt, or when a tree
                  disappears. Requires --base. Report trees and block
                  promotions pass. See the ratchet rule below.
  --base <ref>    Changed and ratchet modes. Resolves <ref> to a commit,
                  computes merge-base HEAD <ref>, and uses that merge base:
                  --changed diffs it against HEAD; --ratchet measures both
                  sides. An unresolvable ref or missing merge base exits 2; it
                  never falls back to a HEAD-only diff. Changed mode ignores
                  uncommitted changes; a base equal to HEAD makes --ratchet a
                  no-op that prints "no architecture delta (base is HEAD)".
  --explain <id>  Prints one rule from the manifest: severity, doc anchor and
                  URI, fix recipe, legal targets, and a fixture-derived
                  good/bad example. An unknown rule ID exits 1.
  --emit-skill <path>
                  Regenerates the agent skill text from the manifest and writes
                  it to <path>. Never runs the checker. The committed artifact is
                  .agents/skills/trailstep-architecture/SKILL.md; its drift test
                  fails until this regeneration runs.
  --emit-prompt <path>
                  Regenerates the mechanical-rule prompt snippet from the
                  manifest and writes it to <path>. Never runs the checker. The
                  committed artifact is
                  packages/create-flows/src/shared/architecture-context/architecture-rules.md;
                  its drift test fails until this regeneration runs.

Output:
  --json          Report mode prints the scorecard JSON (Story 105's golden
                  format); check mode prints the scorecard plus the full
                  diagnostics; changed mode prints the scoped diagnostics as
                  JSON; ratchet mode prints its comparison as a small object.
  --sarif         Prints SARIF 2.1.0 for the selected diagnostics (one result
                  per violation, rule ID as ruleId, fix recipe in the message).
                  Not valid with --ratchet: the ratchet verdict is a diff of
                  counts, not a diagnostic list.
  --out <path>    Report- and check-mode scorecard path. Relative paths resolve
                  against the current directory.

Scorecard artifact:
  Default: .trailstep/arch/architecture-scorecard.json (gitignored run output,
  never a committed path).

Changed-file rule:
  The file list is git's, with deleted files and non-source files excluded. A
  tree-declared component extension (the dashboard's .svelte) is source: the
  adapter resolves and parses it, so a component edit is analyzed. Asset
  suffixes (?raw Markdown) stay non-source.
  - Explicit base (--base <ref>): compare merge-base HEAD <ref> against HEAD.
    An unresolvable ref or missing merge base is an operational error (exit 2),
    never a HEAD-only fallback. The base is printed as
    "merge-base HEAD <ref> (<sha>)".
  - Dirty working tree (no --base): compare against HEAD (tracked modifications
    plus untracked, non-ignored files); the base is printed as
    "HEAD (dirty working tree)".
  - Clean working tree (no --base): compare against the merge base of HEAD and
    the upstream branch (or origin/main, main, origin/master, master); the base
    is printed as "merge-base HEAD <ref> (<sha>)".
  - No merge base (no --base, fresh branch, shallow clone): fall back to HEAD.
Changed-mode scope (new debt only):
  Only debt the touched files' own edges and own folders introduce can block.
    file            G2 G8 S-6 M-6 T-1 T-2 N-1 block when the diagnostic names
                    a touched file.
    own folder      G5 (width budget) and S-5 (banned capability name) block
                    only when the touched file's own folder (dirname) is the
                    violated folder, never an ancestor folder.
    importer        G4 blocks when a touched file is a non-front-door importer
                    of the flagged folder under that folder's parent. An import
                    through the owner's front door is composition, not a
                    reach-in, and cannot make the NCA span.
    edge cycle      G1 blocks only when a touched production file's own
                    value/type edge lies on a file cycle inside the
                    diagnostic's group SCC or owner-folder SCC. Living in a
                    cyclic group or cyclic owner folder without being on the
                    file cycle does not block.
    report surface  V-4, V-6 and S-9 are folder-shape/existence diagnostics:
                    they never block --changed and stay visible in the
                    full-tree report.
  A touched workspace source file outside every tree root is a fail-closed
  coverage error (exit 2), never a silent pass: declare its tree or record the
  path in sourceOutOfScope with a reason.
Ratchet rule (--ratchet):
  Both sides are full reports compared by tree id; no rule, budget or gate is
  consulted beyond the two measured fields, so the comparison is data.
    strict rise     head.strictViolations > base.strictViolations fails, naming
                    the tree and both counts.
    gate demotion   base.gate is block and head.gate is report fails.
    new tree        a tree only in HEAD fails when its gate is block and it
                    carries strict debt; a new report tree may carry debt.
    removed tree    a tree only in base fails: removal silences its debt, and
                    the policy pin catches it too.
    otherwise       equal or falling strict counts, report -> block promotions,
                    and new report trees all pass.
  The base report runs in a detached temporary worktree under the system temp
  directory, needs no node_modules, and is removed on every path. A malformed
  or incomplete scorecard is an operational error (exit 2), never a pass.

Exit codes:
  0  report mode, check mode on a clean tree, changed mode with no strict
     violation among touched files, or a clean ratchet (including no delta)
  1  check mode found a strict violation on the full tree, changed mode found
     one among touched files, the ratchet found a rise/demotion/removal, or
     --explain got an unknown rule
  2  usage or operational error

There are no per-rule flags. Severity lives in the manifest; use the demotion
protocol, never a CLI toggle.`;

export function helpText(): string {
  return HELP;
}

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
  return mode === "report" || mode === "check";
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
  let emitSkill: string | null = null;
  let emitPrompt: string | null = null;

  const setMode = (next: CliMode): void => {
    if (modeExplicit && mode !== next) {
      throw new CliUsageError("--report, --check, --changed and --ratchet are mutually exclusive.");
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
        return { mode, format, rule, out, base, help: true };
      case "--report":
        if (inline !== null) {
          throw new CliUsageError("--report takes no value.");
        }
        setMode("report");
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
    throw new CliUsageError("--out is only valid in report or check mode.");
  }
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

  if (emitSkill !== null) {
    return { mode, format, rule, out, base, emitSkill, help: false };
  }
  return emitPrompt === null
    ? { mode, format, rule, out, base, help: false }
    : { mode, format, rule, out, base, emitPrompt, help: false };
}
