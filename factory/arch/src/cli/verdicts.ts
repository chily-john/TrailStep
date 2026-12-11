/**
 * Human verdict lines for the blocking modes.
 *
 * Per-tree findings and repo-level package findings are counted separately so
 * a reader can tell which gate blocked. `cli.ts` keeps wiring and rendering;
 * this module keeps the wording out of the already-large entrypoint.
 */

import { renderDiagnostic } from "../arch/rules/rules.js";
import type { ArchReport } from "./report.js";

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

/** The check-mode diagnostic list's counts; the verdict line reuses `checkVerdict`. */
export interface CheckDiagnosticsVerdict extends CheckVerdict {
  readonly blocking: boolean;
  readonly reportViolations: number;
}

/**
 * The full diagnostic list after the scorecard, grouped per tree so a
 * report-gate finding is visibly not part of the verdict.
 */
export function renderCheckDiagnostics(
  report: ArchReport,
  verdict: CheckDiagnosticsVerdict,
): string {
  const lines = ["", "Full diagnostics — all trees:"];
  for (const tree of report.trees) {
    lines.push(
      "",
      `Tree ${tree.tree.id} (layer: ${tree.tree.layer}, gate: ${tree.tree.gate}) — ${tree.tree.root}`,
    );
    if (tree.diagnostics.length === 0) {
      lines.push("  No strict violations.");
    } else {
      lines.push(tree.diagnostics.map(renderDiagnostic).join("\n\n"));
    }
  }
  lines.push("", "Packages (repo-level, not tree-scoped)");
  if (report.packages.diagnostics.length === 0) {
    lines.push("  No strict violations.");
  } else {
    lines.push(report.packages.diagnostics.map(renderDiagnostic).join("\n\n"));
  }
  const blockingNames = report.trees
    .filter((tree) => tree.tree.gate === "block")
    .map((tree) => tree.tree.id)
    .join(", ");
  const verdictLine = verdict.blocking
    ? checkVerdict(verdict, blockingNames)
    : blockingNames === ""
      ? "Verdict: no blocking tree is declared — clean."
      : `Verdict: no strict violations in blocking tree(s) (${blockingNames}) — clean.`;
  lines.push("", verdictLine);
  if (verdict.reportViolations > 0) {
    lines.push(
      `Report trees: ${verdict.reportViolations} strict finding(s), visible but not blocking.`,
    );
  }
  return `${lines.join("\n")}\n`;
}
