import type { ArchitectureRef } from "./architecture-context.types.js";

/**
 * Every architecture ref the feature-implementation flow injects, keyed by the
 * step that declares it.
 *
 * `load-architecture-context` resolves the union of this map once per run; each
 * prompt renders only its own entry. A step's refs live here, not in its prompt
 * module, so adding a ref for a new step extends the union automatically
 * instead of leaving the loader silently behind.
 */
export const FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP = {
  "create-or-improve-implementation-strategy": [
    "charter#critical-product-guarantees",
    "charter#named-replaceable-boundaries",
  ],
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
