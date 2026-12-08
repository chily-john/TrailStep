import { jsonSchema, nonEmptyOptional } from "@trailstep/authoring";

export type DelegateMode = "explore" | "implement" | "review" | "general";
export type DelegateStatus = "completed" | "blocked" | "cancelled";
export type DelegateTurnStatus = "completed" | "continue" | "question" | "blocked";

export interface DelegateArtifact extends Record<string, unknown> {
  readonly name: string;
  readonly path: string;
  readonly mediaType?: string;
}

export type DelegateWorktreeCleanup = "auto" | "never" | "always";

export interface DelegateWorktreeInput extends Record<string, unknown> {
  readonly enabled?: boolean;
  readonly path?: string;
  readonly baseRef?: string;
  /** @deprecated Use baseRef. */
  readonly baseBranch?: string;
  readonly branch?: string;
  readonly cleanup?: DelegateWorktreeCleanup;
  readonly forceCleanup?: boolean;
}

export interface DelegateInput extends Record<string, unknown> {
  readonly task: string;
  readonly context?: string;
  /**
   * Pre-rendered markdown for the target project's architecture rulings,
   * supplied by the caller. The text must include its own heading; it is
   * rendered verbatim as its own prompt section on every turn with no wrapper
   * heading added, and it is normative for the delegate's work. The caller
   * resolves it from the target project (for example its `architecture/`
   * directory).
   */
  readonly architecture?: string;
  readonly mode?: DelegateMode;
  readonly cwd?: string;
  readonly maxTurns?: number;
  readonly summarize?: boolean;
  readonly worktree?: DelegateWorktreeInput;
}

export interface DelegateOutput extends Record<string, unknown> {
  readonly status: DelegateStatus;
  readonly summary: string;
  readonly result?: string;
  readonly changedFiles?: readonly string[];
  readonly artifacts?: readonly DelegateArtifact[];
  readonly worktreePath?: string;
  readonly worktreeBranch?: string;
  readonly worktreeCleanup?: DelegateWorktreeCleanupDetails;
  readonly questionsAsked: number;
  readonly turns: number;
}

export interface DelegateTurnOutput extends Record<string, unknown> {
  readonly status: DelegateTurnStatus;
  readonly summary: string;
  readonly memoryPatch?: string;
  readonly question?: string;
  readonly result?: string;
  readonly changedFiles?: readonly string[];
  readonly artifacts?: readonly DelegateArtifact[];
}

export interface ParentAnswerOutput extends Record<string, unknown> {
  readonly answer: string;
}

export interface DelegateWorktreeCleanupDetails extends Record<string, unknown> {
  readonly requested: DelegateWorktreeCleanup;
  readonly status: "not-managed" | "kept" | "removed" | "kept-dirty" | "failed";
  readonly reason?: string;
}

export interface DelegateWorktreeOptions extends Record<string, unknown> {
  readonly enabled: boolean;
  readonly path?: string;
  readonly baseRef?: string;
  /** @deprecated Use baseRef. */
  readonly baseBranch?: string;
  readonly branch?: string;
  readonly cleanup: DelegateWorktreeCleanup;
  readonly forceCleanup: boolean;
}

export interface DelegateWorkflowDefaults extends Record<string, unknown> {
  readonly mode?: DelegateMode;
  readonly maxTurns?: number;
  readonly summarize?: boolean;
}

export interface NormalizedDelegateInput extends Record<string, unknown> {
  readonly task: string;
  readonly context?: string;
  readonly architecture?: string;
  readonly mode: DelegateMode;
  readonly cwd?: string;
  readonly maxTurns: number;
  readonly summarize: boolean;
  readonly worktree: DelegateWorktreeOptions;
}

export interface QuestionAnswer extends Record<string, unknown> {
  readonly question: string;
  readonly answer: string;
}

export interface DelegateTurnInput extends Record<string, unknown> {
  readonly task: string;
  readonly context?: string;
  readonly architecture?: string;
  readonly mode: DelegateMode;
  readonly executionCwd: string;
  readonly worktreePath?: string;
  readonly memory: string;
  readonly questionsAndAnswers: readonly QuestionAnswer[];
  readonly latestSummary?: string;
  readonly turn: number;
  readonly maxTurns: number;
  readonly summarize: boolean;
}

export interface PrepareDelegateTurnInput extends Record<string, unknown> {
  readonly turn: number;
}

export interface AskParentInput extends Record<string, unknown> {
  readonly question: string;
  readonly nextTurn: number;
}

export const delegateArtifactShape = {
  type: "object",
  properties: {
    name: { type: "string" },
    path: { type: "string" },
    mediaType: { type: "string" },
  },
  required: ["name", "path"],
  additionalProperties: false,
} as const;

export const delegateWorktreeInputShape = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    path: { type: "string" },
    baseRef: { type: "string" },
    baseBranch: { type: "string" },
    branch: { type: "string" },
    cleanup: { type: "string", enum: ["auto", "never", "always"] },
    forceCleanup: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const architectureInputDescription =
  "Pre-rendered markdown section for the target project's architecture rulings, supplied by the caller. The supplied text must include its own heading; delegate prompts render it verbatim (no wrapper heading is added) before the Mode section, and these rulings are normative for the delegate's work. The caller resolves them from the target project (for example its `architecture/` directory); omit this field when the project has no rulings to carry.";

export const delegateInputShape = jsonSchema<DelegateInput>({
  type: "object",
  properties: {
    task: { type: "string" },
    context: { type: "string" },
    architecture: {
      type: "string",
      description: architectureInputDescription,
    },
    mode: { type: "string", enum: ["explore", "implement", "review", "general"] },
    cwd: { type: "string" },
    maxTurns: { type: "number" },
    summarize: { type: "boolean" },
    worktree: delegateWorktreeInputShape,
  },
  required: ["task"],
  additionalProperties: false,
});

export const delegateOutputShape = jsonSchema<DelegateOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "blocked", "cancelled"] },
    summary: { type: "string" },
    result: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    artifacts: { type: "array", items: delegateArtifactShape },
    worktreePath: { type: "string" },
    worktreeBranch: { type: "string" },
    worktreeCleanup: {
      type: "object",
      properties: {
        requested: { type: "string", enum: ["auto", "never", "always"] },
        status: {
          type: "string",
          enum: ["not-managed", "kept", "removed", "kept-dirty", "failed"],
        },
        reason: { type: "string" },
      },
      required: ["requested", "status"],
      additionalProperties: false,
    },
    questionsAsked: { type: "number" },
    turns: { type: "number" },
  },
  required: ["status", "summary", "questionsAsked", "turns"],
  additionalProperties: false,
});

export const delegateTurnOutputShape = jsonSchema<DelegateTurnOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "continue", "question", "blocked"] },
    summary: { type: "string" },
    memoryPatch: { type: "string" },
    question: { type: "string" },
    result: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    artifacts: { type: "array", items: delegateArtifactShape },
  },
  required: ["status", "summary"],
  additionalProperties: false,
});

export const parentAnswerShape = jsonSchema<ParentAnswerOutput>({
  type: "object",
  properties: {
    answer: { type: "string" },
  },
  required: ["answer"],
  additionalProperties: false,
});

export function normalizeDelegateInput(
  input: DelegateInput,
  defaults: DelegateWorkflowDefaults = {},
): NormalizedDelegateInput {
  const mode = input.mode ?? defaults.mode ?? "general";
  return {
    task: input.task,
    ...(nonEmptyOptional(input.context) === undefined
      ? {}
      : { context: nonEmptyOptional(input.context) }),
    ...(input.architecture === undefined || input.architecture.trim().length === 0
      ? {}
      : { architecture: input.architecture }),
    mode,
    ...(nonEmptyOptional(input.cwd) === undefined ? {} : { cwd: nonEmptyOptional(input.cwd) }),
    maxTurns: normalizeMaxTurns(input.maxTurns ?? defaults.maxTurns),
    summarize: input.summarize ?? defaults.summarize ?? (mode === "explore" || mode === "general"),
    worktree: {
      enabled: input.worktree?.enabled ?? false,
      ...(nonEmptyOptional(input.worktree?.path) === undefined
        ? {}
        : { path: nonEmptyOptional(input.worktree?.path) }),
      ...(nonEmptyOptional(input.worktree?.baseRef ?? input.worktree?.baseBranch) === undefined
        ? {}
        : { baseRef: nonEmptyOptional(input.worktree?.baseRef ?? input.worktree?.baseBranch) }),
      ...(nonEmptyOptional(input.worktree?.baseBranch) === undefined
        ? {}
        : { baseBranch: nonEmptyOptional(input.worktree?.baseBranch) }),
      ...(nonEmptyOptional(input.worktree?.branch) === undefined
        ? {}
        : { branch: nonEmptyOptional(input.worktree?.branch) }),
      cleanup: input.worktree?.cleanup ?? "auto",
      forceCleanup: input.worktree?.forceCleanup ?? false,
    },
  };
}

function normalizeMaxTurns(value: number | undefined): number {
  if (value === undefined) {
    return 10;
  }

  if (!Number.isFinite(value)) {
    return 10;
  }

  return Math.max(1, Math.floor(value));
}
