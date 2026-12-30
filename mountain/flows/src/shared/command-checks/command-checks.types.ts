/** Result of parsing one plain command string into an argv vector. */
export type ParsedCommand =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** Result of checking an argv vector against the generic executable policy. */
export type CommandValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export type CommandCheckClassification = "passed" | "failed" | "vacuous" | "skipped";

/** Uniform result from the shared deterministic command-check runner. */
export interface CommandCheckResult {
  readonly command: string;
  readonly classification: CommandCheckClassification;
  readonly passed: boolean;
  /** Truncated combined stdout/stderr (head and tail kept) on success. */
  readonly output?: string;
  /** Failure text for `classification: "failed"`. */
  readonly detail?: string;
  /** Skip reason or machine failure reason (`timeout` | `nonzero_exit`). */
  readonly reason?: string;
}
