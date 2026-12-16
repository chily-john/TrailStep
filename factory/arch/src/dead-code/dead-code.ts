/**
 * The dead-code gate (V-10): knip's production findings split into the declared
 * public surface, test-only exports, required-by-rule exports and internal dead
 * exports, joined against an expiring allowlist.
 *
 * This folder owns one lane and one decision surface. The architecture checker
 * deliberately delegates dead exports to knip (the manifest's G7), so this door
 * does not add a rule, a scorecard row or a second detector: it runs knip's own
 * `--production` analysis, classifies each finding as declared public surface,
 * test-only, required-by-rule or internal dead export, joins the findings
 * against the committed allowlist, writes the grouped backlog artifact, and
 * decides an exit code.
 *
 * - Public surface: the TypeScript export closure of every published package's
 *   `src/index.ts`, plus its `src/api/` seam. A finding there is informational:
 *   a published package's API is supposed to have no in-repo consumer.
 * - Test-only: a symbol whose only consumers are tests or dev tooling
 *   (directly, through test-support modules, or through the typed supplements
 *   for pathToFileURL imports and dev configs). Never a deletion candidate.
 * - Required-by-rule: a symbol the strict N-3 concept roster requires to stay
 *   exported. Never a deletion candidate.
 * - Internal dead export: the fix backlog. `--fail-on-unallowlisted` fails on
 *   this list and on unallowlisted non-symbol `other` findings (files,
 *   dependencies, duplicates, ...).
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
 * - Promotion: `--gate` enforces allowlist validity and expiry. PB21 promoted
 *   V-10 to strict by wiring `--gate --fail-on-unallowlisted` into `pnpm verify`
 *   and CI; V-10 is the fourth strict instrument beside V-6b, N-3 and N-4, and
 *   a new unallowlisted internal dead export fails the gate.
 */

export type { DeadCodeCliOptions } from "./run.js";
export { runDeadCodeCli } from "./run.js";
