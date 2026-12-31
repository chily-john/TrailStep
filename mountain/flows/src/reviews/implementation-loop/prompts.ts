import { list, promptSections, section } from "@trailstep/authoring";
import type { AgentCellFinding } from "../../shared/agent-cell/agent-cell.js";
import { observationGuidance } from "../../shared/agent-cell/agent-cell.js";
import { projectContractArchitectureAvailability } from "../../shared/project-context/project-context.js";
import type {
  FixPromptInput,
  ImplementationLoopPrepared,
  ImplementPromptInput,
  PlanPromptInput,
  PlanReviewPromptInput,
  ReviewPromptInput,
} from "./schema.js";

function architectureSection(prepared: ImplementationLoopPrepared): string {
  return (
    prepared.contracts.sections.architecture ??
    section(
      "Project architecture context",
      `No project architecture context was available (availability: ${projectContractArchitectureAvailability(prepared.contracts)}). Proceed without assuming charter rulings and note the absence if it limits the work.`,
    ) ??
    ""
  );
}

function preparedContextSections(
  prepared: ImplementationLoopPrepared,
  observationProfile: "general" | "implementer" | "reviewer",
): Array<string | undefined> {
  return [
    architectureSection(prepared),
    section(
      "Architecture discipline",
      [
        "If an architecture section is present above, it is normative for this task.",
        "If it is absent and the task changes module boundaries, read the target project's `.mountain/README.md` and architecture skill before planning; do not invent conventions.",
      ].join("\n"),
    ),
    prepared.contracts.sections.verification,
    prepared.contracts.sections.surface,
    section("Real-surface validation", observationGuidance(observationProfile)),
  ];
}

function renderFindings(findings: readonly AgentCellFinding[]): string {
  if (findings.length === 0) {
    return "No findings were recorded.";
  }
  return findings
    .map((finding) => {
      const location = finding.file === undefined ? "" : ` (${finding.file})`;
      const fix = finding.requiredFix === undefined ? "" : ` Required fix: ${finding.requiredFix}`;
      return `- [${finding.severity}]${location} ${finding.summary}${fix}`;
    })
    .join("\n");
}

export function implementationLoopPlanPrompt({
  input,
}: {
  readonly input: PlanPromptInput;
}): string {
  const { prepared } = input;
  const normalized = prepared.input;
  const previous =
    input.previousFindings === undefined || input.previousFindings.length === 0
      ? undefined
      : section(
          "Previous plan review feedback",
          [
            input.previousSummary === undefined ? "" : input.previousSummary,
            renderFindings(input.previousFindings),
          ]
            .filter((line) => line.length > 0)
            .join("\n\n"),
        );
  return promptSections(
    section(
      "Role",
      "You are the read-only implementation planner. Turn the request into a concrete, bounded implementation plan and return typed output; you do not edit project files.",
    ),
    section(
      "Read-only guarantee",
      list([
        "Never modify, create, delete, move, or commit files in the project. Do not run commands that change project state or history.",
        "Never implement the change; produce a plan a separate implementer can follow.",
      ]),
    ),
    section("Request", normalized.request),
    normalized.context === undefined
      ? undefined
      : section("Additional context", normalized.context),
    previous,
    ...preparedContextSections(prepared, "general"),
    section(
      "Planning guidance",
      list([
        "Name the files or modules to change, the ordered steps, the risks, and the tests and real-surface checks that will prove the work.",
        "Use the optional architecture, verification and surface context above when present; state honestly when it is absent or degraded instead of inventing project rules.",
        "Keep the plan in scope for the request; no commit, merge, push, or pull-request step is part of this workflow.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured plan object: `status` (`completed` or `blocked`), `summary` (bounded), and `plan` (the concrete implementation plan).",
        "Return status `blocked` with a summary when the request cannot be planned safely from the available context.",
      ]),
    ),
  );
}

export function implementationLoopPlanReviewPrompt({
  input,
}: {
  readonly input: PlanReviewPromptInput;
}): string {
  const { prepared, plan } = input;
  return promptSections(
    section(
      "Role",
      "You are the read-only plan reviewer. Review the proposed implementation plan against the request, context and project standards, and return typed findings; you do not edit the plan or the project.",
    ),
    section(
      "Read-only guarantee",
      list([
        "Never modify, create, delete, move, or commit files in the project. Do not run commands that change project state or history.",
        "Never implement fixes or rewrite the plan; report findings for a bounded revision.",
      ]),
    ),
    section("Request", prepared.input.request),
    prepared.input.context === undefined
      ? undefined
      : section("Additional context", prepared.input.context),
    section("Proposed plan", `Summary: ${plan.summary}\n\n${plan.plan}`),
    ...preparedContextSections(prepared, "reviewer"),
    section(
      "Bounded findings policy",
      list([
        "Use `blocking` only for plan defects that would make implementation unsafe, incorrect, or unable to prove the change; use `advisory` for improvements.",
        "Each finding uses the shared finding shape: required `severity` (`blocking` or `advisory`) and `summary`, optional `file` and `requiredFix`.",
        "Cite concrete gaps in the plan; do not invent project rules when context is absent.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured review object: `status` (`completed` or `blocked`), `summary` (bounded), and `findings` (array, empty when none).",
        "Return status `blocked` when the plan cannot be assessed; otherwise return `completed` with blocking findings only when a revision is required.",
      ]),
    ),
  );
}

export function implementationLoopImplementPrompt({
  input,
}: {
  readonly input: ImplementPromptInput;
}): string {
  const { prepared, plan } = input;
  return promptSections(
    section(
      "Role",
      "You are the editing loopImplementer. Implement the approved plan in the configured project working directory and return typed output; you are not given a managed worktree and must not create one.",
    ),
    section(
      "Edit boundary",
      list([
        "You may edit project files within the bounded request. Do not commit, merge, push, open pull requests, or run destructive history commands.",
        "Do not write scratch files outside the project or the run temp directory provided by the environment.",
        "Read-only behavior for reviewers and planners is prompt-enforced workflow design, not an operating-system sandbox.",
      ]),
    ),
    section("Request", prepared.input.request),
    prepared.input.context === undefined
      ? undefined
      : section("Additional context", prepared.input.context),
    section("Approved plan", `Summary: ${plan.summary}\n\n${plan.plan}`),
    ...preparedContextSections(prepared, "implementer"),
    section(
      "Verification discipline",
      list([
        "When the project verification contract is present above, run the edit-loop and focused checks for the files you changed; do not run the full gate or real-surface suite by default.",
        "Verify through the real product surface when one is declared; no done claim from unit tests alone. State honestly if the surface could not be observed.",
        "Include the exact changed file paths in `changedFiles` and report the evidence you ran in `summary`.",
        "Do not claim checks you did not run; report evidence and any gaps in `summary`.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured result object: `status` (`completed` or `blocked`), `summary` (bounded), and optional `changedFiles` (array of exact paths).",
        "Return status `blocked` honestly when the plan cannot be implemented safely or verification leaves an unresolved blocker.",
      ]),
    ),
  );
}

export function implementationLoopReviewPrompt({
  input,
}: {
  readonly input: ReviewPromptInput;
}): string {
  const { prepared, plan, validation, changedFiles } = input;
  const checks =
    validation.checks.length === 0
      ? "No deterministic validation checks ran."
      : validation.checks
          .map(
            (check) => `- ${check.passed ? "PASS" : "FAIL"} [${check.provenance}] ${check.command}`,
          )
          .join("\n");
  return promptSections(
    section(
      "Role",
      "You are the read-only reviewer. Review the implemented change against the request, context, plan, changed files and deterministic validation evidence, and return generic typed findings; you do not edit project files.",
    ),
    section(
      "Read-only guarantee",
      list([
        "Never modify, create, delete, move, or commit files in the project. Do not run commands that change project state or history.",
        "Never fix the findings yourself; report them for the bounded fix loop.",
      ]),
    ),
    section("Request", prepared.input.request),
    prepared.input.context === undefined
      ? undefined
      : section("Additional context", prepared.input.context),
    section("Approved plan", `Summary: ${plan.summary}\n\n${plan.plan}`),
    section(
      "Changed files",
      changedFiles.length === 0 ? "No changed files were reported." : list(changedFiles),
    ),
    section(
      "Deterministic validation evidence",
      [checks, "", "Validation findings:", renderFindings(validation.findings)].join("\n"),
    ),
    ...preparedContextSections(prepared, "reviewer"),
    section(
      "Review discipline",
      list([
        "Judge only the requested change and the recorded evidence; this workflow applies no feature-specific scoring rubric.",
        "Inspect real observable evidence (source, changed files, validation checks, artifacts, and declared surfaces) instead of accepting a summary alone; use or break the changed surface where scope warrants.",
        "State honestly any declared surface or behavior that was not observed and flag it as a gap rather than treating it as passing.",
      ]),
    ),
    section(
      "Bounded findings policy",
      list([
        "Each finding uses the shared finding shape: required `severity` (`blocking` or `advisory`) and `summary`, optional `file` and `requiredFix`.",
        "Use `blocking` only for correctness, durability, security, boundary, or unverified-surface defects that must be fixed; advisories never block.",
        "When deterministic validation failed, account for those failures instead of reporting the change as complete.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured review object: `status` (`completed` or `blocked`), `summary` (bounded), and `findings` (array, empty when none).",
        "Return status `blocked` only when the change cannot be assessed; otherwise return `completed` with any blocking findings.",
      ]),
    ),
  );
}

export function implementationLoopFixPrompt({ input }: { readonly input: FixPromptInput }): string {
  const { prepared, plan, validation, review, changedFiles } = input;
  const triggerEvidence =
    input.trigger === "review" && review !== undefined
      ? `Blocking review findings:\n${renderFindings(review.findings)}\n\nReview summary: ${review.summary}`
      : [
          `Deterministic validation failed:\n${renderFindings(validation.findings)}`,
          "",
          "Validation checks:",
          validation.checks.length === 0
            ? "No checks ran."
            : validation.checks
                .map(
                  (check) =>
                    `- ${check.passed ? "PASS" : "FAIL"} [${check.provenance}] ${check.command}`,
                )
                .join("\n"),
        ].join("\n");
  return promptSections(
    section(
      "Role",
      "You are the editing loopImplementer performing one bounded fix attempt. Repair the reported blocking validation or review failures in the configured project working directory and return typed output.",
    ),
    section(
      "Edit boundary",
      list([
        "You may edit project files to address the reported blockers. Do not commit, merge, push, open pull requests, or create a managed worktree.",
        "Keep the fix focused on the reported failures and the approved plan; do not expand scope.",
      ]),
    ),
    section("Request", prepared.input.request),
    prepared.input.context === undefined
      ? undefined
      : section("Additional context", prepared.input.context),
    section("Approved plan", `Summary: ${plan.summary}\n\n${plan.plan}`),
    section("Fix trigger", input.trigger),
    section("Blocking evidence to fix", triggerEvidence),
    section(
      "Changed files so far",
      changedFiles.length === 0 ? "No changed files were reported." : list(changedFiles),
    ),
    ...preparedContextSections(prepared, "implementer"),
    section(
      "Verification discipline",
      list([
        "Re-run focused checks for the files you changed when possible; do not run the full gate or real-surface suite by default unless the failure requires it.",
        "Verify through the real product surface when one is declared; state honestly when a surface could not be observed.",
        "Report exact `changedFiles` and put evidence or remaining gaps in `summary`.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured result object: `status` (`completed` or `blocked`), `summary` (bounded), and optional `changedFiles`.",
        "Return status `blocked` honestly when the reported failures cannot be fixed safely.",
      ]),
    ),
  );
}
