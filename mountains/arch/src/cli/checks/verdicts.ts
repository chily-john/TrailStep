/**
 * Human verdict lines for the blocking modes.
 *
 * Per-tree findings and repo-level package findings are counted separately so
 * a reader can tell which gate blocked. `cli.ts` keeps wiring and rendering;
 * this module keeps the wording out of the already-large entrypoint.
 */

import type { DemotionRecord } from "@mountains/policy";
import { renderFinding } from "../../arch/arch.js";
import { type ArchReport, treeFindings } from "./report.js";

/** The counts a check-mode verdict needs (strict tree findings vs G9). */
interface CheckVerdict {
  readonly blockingViolations: number;
  readonly operationalViolations: number;
  readonly packageViolations: number;
}

/** The check-mode verdict names tree findings, package findings, or both. */
function checkVerdict(verdict: CheckVerdict, blockingNames: string): string {
  const parts: string[] = [];
  if (verdict.blockingViolations > 0) {
    parts.push(
      `${verdict.blockingViolations} strict violation(s) in blocking tree(s) (${blockingNames})`,
    );
  }
  if (verdict.operationalViolations > 0) {
    parts.push(
      `${verdict.operationalViolations} operational finding(s) in blocking tree(s) (${blockingNames})`,
    );
  }
  if (verdict.packageViolations > 0) {
    parts.push(`${verdict.packageViolations} package-level violation(s)`);
  }
  if (parts.length === 0) {
    return `Verdict: no strict violations in blocking tree(s) (${blockingNames}) — clean.`;
  }
  return `Verdict: ${parts.join(" and ")} — blocking.`;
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
  readonly reportOperationalViolations: number;
}

/**
 * The full diagnostic list after the scorecard, grouped per tree so a
 * report-gate finding is visibly not part of the verdict.
 */
export function renderCheckDiagnostics(
  report: ArchReport,
  verdict: CheckDiagnosticsVerdict,
  activeDemotions: readonly DemotionRecord[] = [],
): string {
  const lines = ["", "Full diagnostics — all trees:"];
  for (const tree of report.trees) {
    lines.push(
      "",
      `Tree ${tree.tree.id} (layer: ${tree.tree.layer}, gate: ${tree.tree.gate}) — ${tree.tree.root}`,
    );
    const findings = treeFindings(tree);
    if (findings.length === 0) {
      lines.push("  No strict violations.");
    } else {
      lines.push(findings.map(renderFinding).join("\n\n"));
    }
  }
  lines.push("", "Packages (repo-level, not tree-scoped)");
  if (report.packages.diagnostics.length === 0) {
    lines.push("  No strict violations.");
  } else {
    lines.push(report.packages.diagnostics.map(renderFinding).join("\n\n"));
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
  if (verdict.reportOperationalViolations > 0) {
    lines.push(
      `Report trees: ${verdict.reportOperationalViolations} operational finding(s), visible but not blocking.`,
    );
  }
  lines.push("", "Active demotions:");
  if (activeDemotions.length === 0) {
    lines.push("  none");
  } else {
    for (const demotion of activeDemotions) {
      lines.push(
        `  ${demotion.rule} -> ${demotion.to} scope ${JSON.stringify(demotion.scope)} expires ${demotion.expiresAt} (noise ${demotion.noiseCount}, commit ${demotion.reviewedCommit}): ${demotion.reason}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
