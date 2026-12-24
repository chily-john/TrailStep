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

const HELP = `architecture gate

Usage:
  mountain-arch [--root <dir>] [--config-dir <name>] [--manifest <path>]
                [--report] [--json | --sarif] [--out <path>]
  mountain-arch --check [--json | --sarif] [--out <path>]
  mountain-arch --changed [--base <ref-or-commit>] [--json | --sarif]
  mountain-arch --ratchet --base <ref-or-commit> [--json]
  mountain-arch --dead-code [--gate [--fail-on-unallowlisted]] [--json] [--out <path>]
  mountain-arch --explain <rule>
  mountain-arch --emit-skill <path>
  mountain-arch --emit-prompt <path>
  mountain-arch --help | -h

Project config:
  --root, --config-dir and --manifest apply to every mode. By default the CLI
  starts at the invocation cwd and walks up parent directories until
  <root>/.mountain/arch.manifest.json is found. It needs no
  pnpm-workspace.yaml, package.json or git repository for report/check.
  --root <dir>        Project root. Skips upward discovery; the manifest is
                      <root>/<config-dir>/arch.manifest.json unless --manifest.
  --config-dir <name> Config directory name inside the project root (default
                      .mountain; aligns with configDirectory in the loader).
                      Relocates config discovery only; default generated
                      artifacts stay under <root>/.mountain/arch/ unless the
                      manifest scorecardPath overrides them.
  --manifest <path>   Explicit manifest file path. A relative path resolves
                      against --root when given, otherwise against the
                      invocation cwd. Without --root, the project root is the
                      configured config directory's parent when the manifest
                      sits there, otherwise the manifest's directory.
  Only --changed and --ratchet invoke git, on the resolved project root.
  A consumer may expose its own package script that forwards to this CLI or
  runs a source-mode launcher; the published contract is the mountain-arch bin.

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
  --dead-code     Knip's production dead-export lane (V-10). Runs
                  knip --production --reporter json, classifies its symbol
                  findings against the declared public surface of every
                  published package, the test and dev-tooling import graph,
                  and the N-3 concept roster, joins them against
                  dead-code.allowlist.json, writes the grouped backlog
                  artifact, and prints the four lists separately: declared
                  public surface (informational), test-only exports
                  (test-support and dev-tooling API), required-by-rule exports
                  (strict N-3 roster), and internal dead exports (the fix
                  backlog). Never reimplements knip. --report (the default)
                  does not fail on expiry or findings; --gate enforces
                  allowlist integrity.
  --gate          Dead-code mode only. Fails on a malformed allowlist, an entry
                  without an OI/BH finding id (unless its reason is exactly
                  "test-only fixture"), or an entry past its expiry date. A
                  surface "test" entry with that reason may omit expires and
                  is permanent.
  --fail-on-unallowlisted
                  Dead-code mode with --gate only. Also fails on every
                  unallowlisted internal dead export: the single promotion
                  switch for the fix pass. Declared public surface and
                  test-only exports never fail the gate.
  --base <ref>    Changed and ratchet modes. Resolves <ref> to a commit,
                  computes merge-base HEAD <ref>, and uses that merge base:
                  --changed diffs it against HEAD; --ratchet measures both
                  sides. An unresolvable ref or missing merge base exits 2; it
                  never falls back to a HEAD-only diff. Changed mode ignores
                  uncommitted changes; a base equal to HEAD makes --ratchet a
                  no-op that prints "no architecture delta (base is HEAD)"
                  (or the same empty comparison object with --json).
  --explain <id>  Prints one rule from the manifest: severity, doc anchor and
                  URI, fix recipe, legal targets, and a fixture-derived
                  good/bad example. An unknown rule ID exits 1.
  --emit-skill <path>
                  Regenerates the agent skill text from the manifest and writes
                  it to <path> using the consumer-injected
                  artifactWriters.renderSkill passed to runCli(argv, deps).
                  The published mountain-arch bin has no built-in writer and
                  exits 2 unless the consumer launcher injects one. Never runs
                  the checker. A consumer policy pack may designate the
                  sanctioned artifact path; its drift test fails until
                  regeneration runs.
  --emit-prompt <path>
                  Regenerates the mechanical-rule prompt snippet from the
                  manifest and writes it to <path> using the consumer-injected
                  artifactWriters.renderPrompt passed to runCli(argv, deps).
                  The published mountain-arch bin has no built-in writer and
                  exits 2 unless the consumer launcher injects one. Never runs
                  the checker. A consumer policy pack may designate the
                  sanctioned artifact path; its drift test fails until
                  regeneration runs.

Output:
  --json          Report mode prints the scorecard JSON (Story 105's golden
                  format); check mode prints the scorecard plus the full
                  diagnostics; changed mode prints the scoped diagnostics as
                  JSON; ratchet mode prints its comparison as a small object;
                  dead-code mode prints the backlog JSON.
  --sarif         Prints SARIF 2.1.0 for the selected diagnostics (one result
                  per violation, rule ID as ruleId, fix recipe in the message).
                  Not valid with --ratchet: the ratchet verdict is a diff of
                  counts, not a diagnostic list. Not valid with --dead-code
                  either: the lane reports counts, not rule diagnostics.
  --out <path>    Report- and check-mode scorecard path; dead-code-mode backlog
                  path. Relative paths resolve against the current directory.

Scorecard artifact:
  Default: .mountain/arch/architecture-scorecard.json (or the manifest scorecardPath;
  gitignored run output, never a committed path). --config-dir relocates config
  discovery only; this default remains under <project>/.mountain/arch/.

Dead-code artifacts:
  Backlog: .mountain/arch/dead-code-backlog.json or the policy-configured path, unless
  --out names another path. Allowlist: dead-code.allowlist.json at the repo
  root by default (a policy pack may configure the allowlist and runner config
  paths): repo-wide policy for this lane, not checker source.
  An entry carries an OI/BH finding id and an ISO expiry at most 90 days out;
  only reason: "test-only fixture" may omit the finding id. The optional
  surface field ("public", "test" or "internal", default "internal") says
  which V-10 list the entry suppresses; required-by-rule exports are never
  allowlistable.
  Public surface: the TypeScript export closure of every published package's
  src/index.ts plus its src/api/ seam; it is informational and never the fix
  backlog.

Changed-file rule:
  The file list is git's, with deleted files and non-source files excluded. A
  tree-declared component or path-only extension (for example .svelte) is
  source: the adapter resolves and parses it, so an edit is analyzed. Asset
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
  consulted beyond the two measured fields, so the comparison is data. The
  manifest must live inside the resolved project root so the base worktree can
  load the same config; an explicit manifest outside --root fails closed (exit 2).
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
     violation among touched files, a clean ratchet (including no delta), or
     dead-code report/gate mode with a valid allowlist and no expired entry
  1  check mode found a strict violation on the full tree, changed mode found
     one among touched files, the ratchet found a rise/demotion/removal,
     --explain got an unknown rule, or dead-code gate mode failed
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
