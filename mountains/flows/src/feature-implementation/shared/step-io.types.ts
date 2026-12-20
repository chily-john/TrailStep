/**
 * The story pipeline's step-to-step output shapes (rank 0).
 *
 * A step's output shape is the seam to the next step, not the step's own
 * business: the red-test writer reads the explorer's brief, the validator reads
 * the green implementation's summary, and the router reads the validation
 * result. Kept beside each `prompt.ts`, those imports pointed every step at a
 * later one and closed a cycle around the dispatcher. Only the shapes a
 * neighbouring flow must read live here; each `prompt.ts` keeps its own
 * `<X>Input`, its `jsonSchema` value and its prompt builder.
 *
 * `ValidationCommandResult` travels with `ValidateStoryOutput` because that
 * output carries the command evidence; leaving it behind would make this module
 * import `validate-story` and reopen the same loop.
 *
 * This module imports nothing, so it can never close a cycle.
 */

export interface ExploreStoryOutput extends Record<string, unknown> {
  readonly blocked: boolean;
  readonly blockedReason?: string;
  readonly summary: string;
  readonly relevantFiles: readonly string[];
  readonly testSeams: readonly string[];
  readonly recommendedValidationCommands: readonly string[];
}

export interface WriteRedTestsOutput extends Record<string, unknown> {
  readonly blocked: boolean;
  readonly blockedReason?: string;
  readonly summary: string;
  readonly redEvidence: string;
  readonly changedFiles: readonly string[];
}

export interface ImplementGreenOutput extends Record<string, unknown> {
  readonly blocked: boolean;
  readonly blockedReason?: string;
  readonly summary: string;
  readonly changedFiles: readonly string[];
}

export interface ValidationCommandResult extends Record<string, unknown> {
  readonly command: string;
  readonly result: string;
}

export interface ValidateStoryOutput extends Record<string, unknown> {
  readonly blocked: boolean;
  readonly blockedReason?: string;
  readonly summary: string;
  readonly commands: readonly ValidationCommandResult[];
  readonly validationPassed: boolean;
}
