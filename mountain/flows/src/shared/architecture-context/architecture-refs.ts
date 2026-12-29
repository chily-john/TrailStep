import type { ArchitectureRef } from "./architecture-context.types.js";

/**
 * Every architecture ref the feature-implementation flow injects, keyed by the
 * step that declares it.
 *
 * `load-architecture-context` resolves the union of this map once per run; each
 * prompt renders only its own entry. A step's refs live here, not in its prompt
 * module, so adding a ref for a new step extends the union automatically
 * instead of leaving the loader silently behind.
 *
 * A ref belongs here only when that step's decision would change if the ruling
 * changed. Steps that declare nothing are listed with an empty entry so the
 * omission is a recorded decision, not an oversight.
 */
export const FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP = {
  // Purpose and non-goals bound what the distilled doc may promise: a request
  // that contradicts a declared non-goal belongs in non-goals or open
  // questions, not in must-have scope.
  "create-feature-doc": ["charter#product-purpose", "charter#important-non-goals"],
  // The planner picks module boundaries and claims guarantees, so it must argue
  // from the accepted ones; the reviewer then judges the plan against the same
  // two rulings.
  "create-or-improve-implementation-strategy": [
    "charter#critical-product-guarantees",
    "charter#named-replaceable-boundaries",
  ],
  // Re-renders exactly the planner's rulings so the review can check the plan
  // against the guarantees and boundaries it claims to respect.
  "review-implementation-strategy": [
    "charter#critical-product-guarantees",
    "charter#named-replaceable-boundaries",
  ],
  // Story seams decide where a boundary is crossed, and the variation axes are
  // the only reason to keep a seam open for later replacement.
  "slice-implementation-stories": [
    "charter#named-replaceable-boundaries",
    "charter#credible-near-term-axes-of-variation",
  ],
  // Red tests turn determinism/durability expectations into assertions; the
  // ruling decides what is allowed to be non-deterministic.
  "write-red-tests": ["charter#determinism-and-durability-expectations"],
  // The pass/fail decision turns on whether the story broke a guarantee.
  "review-story-implementation": ["charter#critical-product-guarantees"],
  // No refs: the green change is derived from the red test, the story and the
  // previous review; boundary and determinism rulings already shaped the red
  // test, so repeating them would only widen the prompt.
  "implement-green": [],
  // No refs: a deterministic command runner with no agent prompt, so no ruling
  // can change its decision.
  "validate-story": [],
  // No refs: recovery works from one concrete validation failure, and the
  // charter does not change how that failure is diagnosed.
  "story-doctor": [],
  // No refs: pure routing between steps, with no prompt to render.
  "story-router": [],
  // No refs: git commit mechanics with no product decision to make.
  "commit-reviewed-story": [],
  // No refs: pull-request plumbing with no product decision to make.
  "open-pull-request": [],
} as const satisfies Readonly<Record<string, readonly ArchitectureRef[]>>;

export type FeatureImplementationArchitectureStepId =
  keyof typeof FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP;

/** The refs one step declares and renders. */
export function architectureRefsForStep(
  stepId: FeatureImplementationArchitectureStepId,
): readonly ArchitectureRef[] {
  return FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP[stepId];
}

/** The union `load-architecture-context` resolves for the whole flow. */
export const FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS: readonly ArchitectureRef[] = Array.from(
  new Set(
    Object.values(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP).flatMap(
      (refs) => refs as readonly ArchitectureRef[],
    ),
  ),
);

/**
 * Every architecture ref the orchestrator flow injects, keyed by the step that
 * declares it.
 *
 * `load-charter` resolves the union of this map once per run and persists it;
 * the conductor decision prompt renders exactly the refs its step declares. A
 * deterministic step declares no refs because no ruling can change its route.
 */
export const ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP = {
  // The conductor decides sequencing, delegation, owner gates and the final
  // honest status, so every charter ruling that can change those decisions is
  // rendered with the request.
  decide: [
    "charter#product-purpose",
    "charter#important-non-goals",
    "charter#critical-product-guarantees",
    "charter#named-replaceable-boundaries",
    "charter#determinism-and-durability-expectations",
    "charter#credible-near-term-axes-of-variation",
  ],
  // Deterministic loader: resolves the union above before any agent prompt and
  // makes no product decision of its own.
  "load-charter": [],
  // Deterministic dispatch plumbing: maps the conductor's action to cell
  // inputs; no prompt is built here.
  dispatch: [],
  // Deterministic durable owner wait: carries the question and answer; no
  // ruling changes its behavior.
  "ask-human": [],
} as const satisfies Readonly<Record<string, readonly ArchitectureRef[]>>;

export type OrchestratorArchitectureStepId = keyof typeof ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP;

/** The refs one orchestrator step declares and renders. */
export function orchestratorArchitectureRefsForStep(
  stepId: OrchestratorArchitectureStepId,
): readonly ArchitectureRef[] {
  return ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP[stepId];
}

/** The union `load-charter` resolves for the whole orchestrator run. */
export const ORCHESTRATOR_ARCHITECTURE_REFS: readonly ArchitectureRef[] = Array.from(
  new Set(
    Object.values(ORCHESTRATOR_ARCHITECTURE_REFS_BY_STEP).flatMap(
      (refs) => refs as readonly ArchitectureRef[],
    ),
  ),
);
