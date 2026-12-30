/** Result of parsing one plain command string into an argv vector. */
export type ParsedCommand =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** Result of checking an argv vector against the generic executable policy. */
export type CommandValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };
