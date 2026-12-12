/**
 * The dead-code gate (V-10): knip's production findings split into the declared
 * public surface, test-only exports and internal dead exports, joined against
 * an expiring allowlist.
 *
 * This folder owns one lane and one decision surface. The architecture checker
 * deliberately delegates dead exports to knip (the manifest's G7), so this door
 * does not add a rule, a scorecard row or a second detector: it runs knip's own
 * `--production` analysis, classifies each finding as declared public surface,
 * test-only or internal dead export, joins the findings against the committed
 * allowlist,
 * writes the grouped backlog artifact, and decides an exit code.
 *
 * - Public surface: the TypeScript export closure of every published package's
 *   `src/index.ts`, plus its `src/api/` seam. A finding there is informational:
 *   a published package's API is supposed to have no in-repo consumer.
 * - Test-only: a symbol whose only consumers are tests (directly or through
 *   test-support modules). Never a deletion candidate.
 * - Internal dead export: the fix backlog. `--fail-on-unallowlisted` fails on
 *   this list only.
 * - Allowlist: `dead-code.allowlist.json` at the repo root, beside `knip.jsonc`.
 *   It is repo-wide policy for this lane, so it sits with the lane's config
 *   rather than inside the checker package; `knip.jsonc`'s header comment is
 *   the config-side pointer. The entry shape and the 90-day expiry ceiling live
 *   in `allowlist.ts`; an optional `surface` says which list it suppresses. A
 *   `test` entry with reason `test-only fixture` may omit `expires` and is
 *   permanent.
 * - Backlog: `.trailstep/arch/dead-code-backlog.json` by default (gitignored
 *   run output). `--report` always writes it; `--gate` writes it too, so a
 *   failure leaves the evidence behind.
 * - Promotion: `--gate` enforces allowlist validity and expiry today. The
 *   internal dead-export backlog stays report-only until the fix pass lands;
 *   the promotion switch is `--fail-on-unallowlisted`, documented in the CLI
 *   help and printed by report mode.
 */

export type { DeadCodeCliOptions } from "./run.js";
export { runDeadCodeCli } from "./run.js";
