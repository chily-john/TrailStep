/**
 * Ref grammar a step uses to declare which project architecture rulings its
 * prompt needs. Refs are plain strings so they stay readable in durable step
 * inputs and serializable in run state.
 */
type ArchitectureCharterRef = `charter#${string}`;
type ArchitectureDecisionRef = `decision/${string}`;
export type ArchitectureNamedFile = "open-questions" | "coverage" | "unchecked";
export type ArchitectureRef =
  | ArchitectureCharterRef
  | ArchitectureDecisionRef
  | ArchitectureNamedFile;

export const ARCHITECTURE_CONTEXT_FAILURE_CODES = {
  missing: "architecture_context_missing",
  missingState: "architecture_context_state_missing",
  incomplete: "architecture_context_incomplete",
  refUnknown: "architecture_context_ref_unknown",
  refAmbiguous: "architecture_context_ref_ambiguous",
} as const;

type ArchitectureContextFailureCode =
  (typeof ARCHITECTURE_CONTEXT_FAILURE_CODES)[keyof typeof ARCHITECTURE_CONTEXT_FAILURE_CODES];

export interface ArchitectureContextFailure {
  readonly code: ArchitectureContextFailureCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** One declared ref resolved against the files under `<project>/architecture/`. */
export interface ResolvedArchitectureRef {
  readonly ref: ArchitectureRef;
  /** Heading the ref names: a charter `##` heading, a decision title, or a file title. */
  readonly heading: string;
  /** Path relative to `<project>/architecture/`, e.g. `charter.md`. */
  readonly sourcePath: string;
  /** Markdown body of the referenced section or file, without the duplicated title. */
  readonly content: string;
}

/**
 * JSON-serializable on purpose: it is persisted in run state and passed through
 * durable step inputs, so it must not contain `Map`, class instances or functions.
 */
export interface ResolvedArchitectureContext {
  readonly refs: readonly ResolvedArchitectureRef[];
  /**
   * True only when the target project's accepted architecture or manifest
   * declares the TrailStep mechanical architecture gate. Absent/false means
   * the project declares none, so mechanical rules are never injected into its
   * prompts.
   */
  readonly mechanicalRulesDeclared?: boolean;
}

export type ArchitectureResolution =
  | { readonly ok: true; readonly context: ResolvedArchitectureContext }
  | { readonly ok: false; readonly failure: ArchitectureContextFailure };

/** File contents keyed by path relative to `<project>/architecture/`. */
export type ArchitectureFileContents = Readonly<Record<string, string>>;
