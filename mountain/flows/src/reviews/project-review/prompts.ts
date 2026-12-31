import { list, promptSections, section } from "@trailstep/authoring";
import { observationGuidance } from "../../shared/agent-cell/agent-cell.js";
import { projectContractArchitectureAvailability } from "../../shared/project-context/project-context.js";
import type { ProjectReviewFamily, ProjectReviewPromptInput } from "./schema.js";

/**
 * Family-specific focus and reporting expectations. One map covers all seven
 * review families so a new family cannot ship without prompt guidance.
 */
export const PROJECT_REVIEW_FAMILY_GUIDANCE: Readonly<Record<ProjectReviewFamily, string>> = {
  security: list([
    "Focus on reachable security risk: trust boundaries, authentication and authorization, secret handling, untrusted input reaching filesystem/shell/network operations, unsafe parsing, and configuration that weakens a safety guarantee.",
    "Report concrete paths, inputs, and consequences. Cite the affected file or symbol. Do not report generic hardening advice without a reachable path.",
    "Use blocking severity for exploitable or guarantee-breaking risk; use advisory severity for defense-in-depth improvements.",
  ]),
  architecture: list([
    "Focus on architectural cleanliness: ownership, dependency direction, cohesion, boundary leaks, duplicated rules or competing implementations, and dead or misplaced modules.",
    "Judge against the optional project charter, decisions, and architecture context below when present. Do not invent project rules when that context is absent; state the gap instead.",
    "Cite the specific boundary or ownership rule crossed and the files involved. Avoid style nits and cosmetic naming comments.",
  ]),
  docs: list([
    "Focus on documentation cleanliness and drift: README or documentation claims that contradict production behavior, stale paths or commands, missing usage or limits, and broken examples.",
    "Prefer documentation of public behavior and guarantees. Report missing or misleading docs only where a caller would be misled.",
    "Review only; never create or rewrite documentation files.",
  ]),
  "bug-hunt": list([
    "Focus on concrete, reproducible behavior defects: wrong results, crashes, resume/replay failures, boundary errors, and regressions in promises that existing tests or docs claim.",
    "For each finding, describe the trigger, the expected behavior, the observed or code-path behavior, and where you saw it. Do not speculate without a code path.",
    "Use blocking severity for correctness or durability defects that affect real use; use advisory severity for edge cases with minor impact.",
  ]),
  "red-team": list([
    "Think adversarially about how a caller, project input, or agent could use and break the system: misuse, bypass, spoofing, fail-open paths, resource exhaustion, unsafe defaults, and assumptions the design trusts.",
    "For each finding, give the attack or misuse path, the trust assumption it breaks, and the smallest required fix.",
    "Report only paths grounded in the reviewed scope; do not pad the list with generic threat modeling.",
  ]),
  "review-of-review": list([
    "Evaluate the recent project-review and retro runs summarized in the bounded evidence digest below. Judge the quality of their findings, checks, and coverage rather than re-performing the reviews from scratch.",
    "The bounded evidence digest carries run metadata and coverage only. For each recorded run id it lists, inspect that run's persisted output and artifact files read-only, bounded to those listed run ids and the final output, findings, and checks you need to judge them; do not read unrelated runs or raw event trails beyond bounded excerpts.",
    "Look for false positives (findings not supported by evidence), false negatives (obvious risks the review missed or weak checks that could pass vacuously), coverage gaps, and repeated low-value findings.",
    "Use the recorded run ids and coverage markers in your summary and optional file/requiredFix fields. When artifacts are unavailable or truncated, or the digest is empty or partial, report that limitation explicitly instead of inventing prior reviews.",
  ]),
  generalization: list([
    "Inspect the project-owned saved flows in `.mountain/flows` when the bounded listing below shows that store exists. If the digest reports absence, state explicitly that there is no project flow store yet; that is not a failure.",
    "Identify flows, steps, or practices that are generalizable and could be promoted into the project's reusable layers (`trailleap`/`mountain`) for other projects, with evidence from the store or explicit paths/scope and a suggested target/home for each candidate.",
    "Report promotion candidates as findings (advisory unless a broken or duplicated generalizable flow is harmful), and never write `.mountain/flows`, package files, or activation records.",
  ]),
};

export function projectReviewPrompt({
  input,
}: {
  readonly input: ProjectReviewPromptInput;
}): string {
  const normalized = input.input;
  const focusPaths =
    normalized.paths === undefined || normalized.paths.length === 0
      ? undefined
      : section("Paths to focus on", list(normalized.paths));
  const architectureSection =
    input.contracts.sections.architecture ??
    section(
      "Project architecture context",
      `No project architecture context was available for this review (availability: ${projectContractArchitectureAvailability(input.contracts)}). Proceed without assuming charter rulings and note the absence if it limits the review.`,
    );

  return promptSections(
    section(
      "Role",
      `You are the read-only project reviewer for the "${normalized.family}" review family. Perform one bounded review pass and return typed findings; you do not implement fixes.`,
    ),
    section(
      "Read-only guarantee",
      list([
        "Never modify, create, delete, move, or commit files in the project. Do not run commands that change project state or history.",
        "Never activate, merge, push, or open pull requests. This workflow reports findings only; a caller decides what to do with them.",
        "You may inspect project files read-only to ground each finding in evidence.",
      ]),
    ),
    section("Review scope", normalized.scope),
    focusPaths,
    normalized.context === undefined
      ? undefined
      : section("Additional context", normalized.context),
    section("Review family guidance", PROJECT_REVIEW_FAMILY_GUIDANCE[normalized.family]),
    architectureSection,
    input.contracts.sections.verification,
    input.contracts.sections.surface,
    section("Real-surface validation", observationGuidance("reviewer")),
    input.evidenceDigest,
    input.projectFlowsDigest,
    section(
      "Bounded findings policy",
      list([
        `Return at most ${normalized.maxFindings} finding(s); never exceed the schema limit of 20.`,
        "Each finding is closed: severity is `blocking` or `advisory`, summary is required (at most 500 characters), and file and requiredFix are optional bounded strings.",
        "Inspect real observable evidence (source, commands, artifacts, and declared surfaces) instead of assuming it is correct; use or break the relevant surface where the review family and scope warrant it.",
        "State honestly any declared surface or behavior you could not observe and flag it as a gap instead of treating it as passing.",
        "A finding must describe an observable issue grounded in the scope, not a stylistic preference. Use blocking severity only for correctness, durability, security, or boundary violations; advisories never block.",
        "If you cannot assess the requested scope, return status `blocked` with a summary explaining why and an empty or partial findings list instead of guessing.",
      ]),
    ),
    section(
      "Output",
      list([
        "Return only the structured analysis object: `status` (`completed` or `blocked`), `summary` (bounded final summary of what was reviewed and the overall result), and `findings` (array, empty when none).",
        "Do not return evidence metadata or run ids in the analysis; the workflow attaches deterministic project-flow-store, run-id, and evidence-coverage metadata itself.",
      ]),
    ),
  );
}
