/** Architecture CLI help text (kept separate from the parser to stay within its file budget). */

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
                  never falls back to a HEAD-only diff. Changed mode also
                  includes staged, unstaged and untracked files in a dirty
                  working tree; a base equal to HEAD makes --ratchet a no-op
                  that prints "no architecture delta (base is HEAD)" (or the
                  same empty comparison object with --json).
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

Rule-module .ts loading:
  The nearest package.json "type" governs a .ts manifest rule module:
  - "type": "module" loads ESM syntax (import/export) directly.
  - No package.json lets Node syntax detection treat import/export as ESM
    without a typeless warning.
  - A nearest package.json present without "type" also uses Node syntax
    detection: an ESM-syntax .ts rule module (import/export) is loaded as
    ESM, but Node emits a MODULE_TYPELESS_PACKAGE_JSON warning on stderr
    even when the check succeeds; a CommonJS-syntax .ts module
    (require/module.exports) loads as CommonJS and can succeed with empty
    stderr.
  - "type": "commonjs" makes an import-led .ts emit a Node warning
    "Failed to load the ES module ..." plus SyntaxError
    "Cannot use import statement outside a module"; an export-only .ts emits
    the warning plus SyntaxError "Unexpected token 'export'". CommonJS-syntax
    .ts (require/module.exports) works there.
  - .mts/.mjs are always ESM (a .mjs/.mts wrapper works from any package).
  For ESM rule modules set "type": "module" in the nearest package.json or use
  .mts/.mjs. ESM-in-CJS failures stay rule-module-load-failed with a scoped
  hint; arbitrary syntax/load errors never get that hint.

  --json failure envelope
                  Every post-parse failure (manifest discovery/load,
                  schemaVersion/shape validation, rule-module loading,
                  coverage or changed coverage, dead-code operational errors,
                  and unexpected caught errors) writes ONE compact JSON line to
                  stderr and leaves stdout empty, still exiting 2:
                    {"error":{"code":"manifest-not-found","message":"...","details":{}}}
                  Codes are kebab-case aligned with manifest/problem codes:
                  manifest-not-found, manifest-invalid-json, manifest-invalid,
                  manifest-validation-failed (details.problems carries
                  manifest-version-*/manifest-field-* etc),
                  rule-modules-invalid, rule-module-path-invalid,
                  rule-module-duplicate, rule-module-malformed,
                  rule-module-missing, rule-module-load-failed,
                  rule-module-unsupported-syntax, coverage-incomplete,
                  changed-coverage-incomplete, dead-code-operational-error, and
                  operational-error. details is always an object. For
                  manifest-not-found, upward-walk discovery carries origin and
                  searchedPaths (no manifestPath), while explicit-root/load
                  failures carry manifestPath (plus searchedPaths where
                  applicable); other post-resolution failures include
                  manifestPath when a manifest location was resolved.
                  Text/human and SARIF error output stay text. Usage errors
                  parsed before format validation (including --json with
                  --emit-skill/--emit-prompt/--explain), SARIF failures, and
                  --explain unknown-rule exit-1 text are text-only exclusions.
                  Node may precede the envelope with its own ESM/CJS Warning
                  lines for a .ts module-type failure; the last line is JSON.
                  On success there is no envelope: --json output goes to
                  stdout, and stderr carries only Node warnings when present
                  (an ESM-syntax .ts rule module under a typeless nearest
                  package.json emits a MODULE_TYPELESS_PACKAGE_JSON warning;
                  a CommonJS-syntax .ts module there can succeed with empty
                  stderr).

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
  Base selection: explicit --base <ref>; without one, a dirty tree compares
  against HEAD and a clean tree uses the tracked upstream or origin/main, main,
  origin/master, master. A branch name is also tried as origin/<ref>. Every
  explicit base resolves a merge base; no merge base is an operational error
  (exit 2), and it is never a HEAD-only fallback.
  - Explicit base: compare merge-base HEAD <ref> against HEAD, plus staged,
    unstaged and untracked changes when the working tree is dirty. The base is
    printed as "merge-base HEAD <ref> (<sha>)" (with " + dirty working tree"
    when dirty).
  - Dirty working tree (no base): compare against HEAD (tracked modifications
    plus untracked, non-ignored files); the base is printed as
    "HEAD (dirty working tree)".
  - Clean working tree (no base): compare against the merge base of HEAD and
    the upstream branch (or origin/main, main, origin/master, master); the base
    is printed as "merge-base HEAD <ref> (<sha>)".
  - No merge base: operational error (exit 2); never falls back to HEAD.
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
