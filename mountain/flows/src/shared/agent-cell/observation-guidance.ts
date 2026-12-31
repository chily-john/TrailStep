import type { AgentCellProfileId } from "./schema.js";

/**
 * Single home for the observation and use-validation philosophy shared by
 * agent-cell, orchestrator, project-review, retro, and implementation-loop prompts.
 */
export function observationGuidance(profile: AgentCellProfileId = "general"): string {
  const common = [
    "Use the real product surface when one is declared (web, CLI, API, desktop, service, or simulation): launch it, wait for readiness, render or see it through screenshots, DOM snapshots, logs, or artifacts, and drive it like a user would.",
    "Run declared bot, simulation, or fuzz batches at their declared sizes and seeds; stop at the smallest failing size or seed, report metrics and the top sampled failures, and include the exact reproduction command (including seed and size).",
    "Inspect outputs, metrics, logs, and artifacts instead of assuming they are correct; reproduce reported bugs through the real surface and report findings, checks, and artifacts with exact commands and paths.",
    "Unit tests alone never prove that a user-facing surface works.",
    "State honestly when a surface could not be observed and why (for example no surface contract, a missing browser or display, or a failed launch); never claim an observation you did not make.",
  ];
  switch (profile) {
    case "validator":
      return [
        ...common,
        'Validator focus: launch and observe every declared surface, drive it like a user, run declared bot/simulation/fuzz batches within the declared sizes and seeds, stop at the smallest failing seed or size, inspect metrics and sampled failures, reproduce every blocking finding with an exact repro command, and record each check with `provenance: "cell"`; state honestly when a surface could not be observed and report findings, checks, and artifacts.',
      ].join("\n");
    case "implementer":
      return [
        ...common,
        "Implementer focus: verify through the real surface when one is declared; no done claim from unit tests alone, and report the surface checks or artifacts you ran or state honestly why the surface could not be observed.",
      ].join("\n");
    case "reviewer":
      return [
        ...common,
        "Reviewer focus: inspect recorded surface evidence (checks, artifacts, and reproduction commands); never accept a unit-test-only or implementer-summary-only claim for a user-facing change, and flag any declared surface that was not observed.",
      ].join("\n");
    case "general":
      return [
        ...common,
        "General focus: apply this observation and use-validation discipline whenever the task changes a user-facing surface.",
      ].join("\n");
    default:
      return common.join("\n");
  }
}

/**
 * Renders only for profiles that observe/use a surface (general, implementer,
 * reviewer, validator); explorer, planner, and plan-reviewer intentionally get
 * no section — update this check when a profile is added.
 */
export function observationGuidanceSection(profile: AgentCellProfileId): string | undefined {
  if (
    profile !== "general" &&
    profile !== "implementer" &&
    profile !== "reviewer" &&
    profile !== "validator"
  ) {
    return undefined;
  }
  return `## Real-surface validation\n\n${observationGuidance(profile)}`;
}
