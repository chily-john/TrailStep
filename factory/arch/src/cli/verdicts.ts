/**
 * Human verdict lines for the blocking modes.
 *
 * Per-tree findings and repo-level package findings are counted separately so
 * a reader can tell which gate blocked. `cli.ts` keeps wiring and rendering;
 * this module keeps the wording out of the already-large entrypoint.
 */

/** The counts a check-mode verdict needs (strict tree findings vs G9). */
export interface CheckVerdict {
  readonly blockingViolations: number;
  readonly packageViolations: number;
}

/** The check-mode verdict names tree findings, package findings, or both. */
export function checkVerdict(verdict: CheckVerdict, blockingNames: string): string {
  if (verdict.packageViolations === 0) {
    return `Verdict: ${verdict.blockingViolations} strict violation(s) in blocking tree(s) (${blockingNames}) — blocking.`;
  }
  if (verdict.blockingViolations === 0) {
    return `Verdict: ${verdict.packageViolations} package-level violation(s) — blocking.`;
  }
  return `Verdict: ${verdict.blockingViolations} strict violation(s) in blocking tree(s) (${blockingNames}) and ${verdict.packageViolations} package-level violation(s) — blocking.`;
}

/** The changed-mode verdict names tree findings, package findings, or both. */
export function changedVerdict(blockedCount: number, packageCount: number): string {
  if (packageCount === 0) {
    return `Verdict: ${blockedCount} finding(s) in a blocking tree — blocking.\n`;
  }
  if (blockedCount === 0) {
    return `Verdict: ${packageCount} package-level finding(s) — blocking.\n`;
  }
  return `Verdict: ${blockedCount} finding(s) in a blocking tree and ${packageCount} package-level finding(s) — blocking.\n`;
}
