import { jsonSchema } from "@trailstep/authoring";

export type AgentCellMode = "explore" | "implement" | "review" | "general";
export type AgentCellProfileId =
  | "general"
  | "explorer"
  | "planner"
  | "plan-reviewer"
  | "implementer"
  | "reviewer"
  | "validator";

type AgentCellStatus = "completed" | "blocked" | "cancelled";
type AgentCellTurnStatus = "completed" | "continue" | "question" | "blocked";

export interface AgentCellArtifact extends Record<string, unknown> {
  readonly name: string;
  readonly path: string;
  readonly mediaType?: string;
}

type AgentCellWorktreeCleanup = "auto" | "never" | "always";

export interface AgentCellWorktreeInput extends Record<string, unknown> {
  readonly enabled?: boolean;
  readonly path?: string;
  readonly baseRef?: string;
  /** @deprecated Use baseRef. */
  readonly baseBranch?: string;
  readonly branch?: string;
  readonly cleanup?: AgentCellWorktreeCleanup;
  readonly forceCleanup?: boolean;
}

export interface AgentCellInput extends Record<string, unknown> {
  readonly task: string;
  /**
   * Named profile from the agent-cell catalog. Omitted input falls back to
   * `general`, whose defaults apply unless the caller overrides them.
   */
  readonly profile?: AgentCellProfileId;
  readonly context?: string;
  /**
   * Pre-rendered markdown for the target project's architecture rulings,
   * supplied by the caller. The text must include its own heading; it is
   * rendered verbatim as its own prompt section on every turn with no wrapper
   * heading added, and it is normative for the cell's work. The caller resolves
   * it from the target project (for example its `.mountain/` directory).
   */
  readonly architecture?: string;
  readonly mode?: AgentCellMode;
  readonly cwd?: string;
  readonly maxTurns?: number;
  readonly summarize?: boolean;
  readonly worktree?: AgentCellWorktreeInput;
}

export interface AgentCellOutput extends Record<string, unknown> {
  readonly status: AgentCellStatus;
  readonly summary: string;
  readonly result?: string;
  readonly changedFiles?: readonly string[];
  readonly artifacts?: readonly AgentCellArtifact[];
  readonly worktreePath?: string;
  readonly worktreeBranch?: string;
  readonly worktreeCleanup?: AgentCellWorktreeCleanupDetails;
  readonly questionsAsked: number;
  readonly turns: number;
}

export interface AgentCellTurnOutput extends Record<string, unknown> {
  readonly status: AgentCellTurnStatus;
  readonly summary: string;
  readonly memoryPatch?: string;
  readonly question?: string;
  readonly result?: string;
  readonly changedFiles?: readonly string[];
  readonly artifacts?: readonly AgentCellArtifact[];
}

export interface ParentAnswerOutput extends Record<string, unknown> {
  readonly answer: string;
}

export interface AgentCellWorktreeCleanupDetails extends Record<string, unknown> {
  readonly requested: AgentCellWorktreeCleanup;
  readonly status: "not-managed" | "kept" | "removed" | "kept-dirty" | "failed";
  readonly reason?: string;
}

export interface AgentCellWorktreeOptions extends Record<string, unknown> {
  readonly enabled: boolean;
  readonly path?: string;
  readonly baseRef?: string;
  /** @deprecated Use baseRef. */
  readonly baseBranch?: string;
  readonly branch?: string;
  readonly cleanup: AgentCellWorktreeCleanup;
  readonly forceCleanup: boolean;
}

export interface NormalizedAgentCellInput extends Record<string, unknown> {
  readonly profile: AgentCellProfileId;
  readonly task: string;
  readonly context?: string;
  readonly architecture?: string;
  readonly mode: AgentCellMode;
  readonly cwd?: string;
  readonly maxTurns: number;
  readonly summarize: boolean;
  readonly worktree: AgentCellWorktreeOptions;
}

export interface QuestionAnswer extends Record<string, unknown> {
  readonly question: string;
  readonly answer: string;
}

export interface AgentCellTurnInput extends Record<string, unknown> {
  readonly profile: AgentCellProfileId;
  readonly task: string;
  readonly context?: string;
  readonly architecture?: string;
  readonly mode: AgentCellMode;
  readonly executionCwd: string;
  readonly worktreePath?: string;
  readonly memory: string;
  readonly questionsAndAnswers: readonly QuestionAnswer[];
  readonly latestSummary?: string;
  readonly turn: number;
  readonly maxTurns: number;
  readonly summarize: boolean;
}

export interface PrepareCellTurnInput extends Record<string, unknown> {
  readonly turn: number;
}

export interface AskParentInput extends Record<string, unknown> {
  readonly question: string;
  readonly nextTurn: number;
}

export const AGENT_CELL_STATE_KEYS = {
  initialized: "cell.initialized",
  input: "cell.input",
  memory: "cell.memory",
  turns: "cell.turns",
  questions: "cell.questions",
  answers: "cell.answers",
  latestSummary: "cell.latestSummary",
  artifacts: "cell.artifacts",
  changedFiles: "cell.changedFiles",
  result: "cell.result",
  worktreePath: "cell.worktreePath",
  worktreeBranch: "cell.worktreeBranch",
  worktreeCleanup: "cell.worktreeCleanup",
} as const;

const agentCellArtifactShape = {
  type: "object",
  properties: {
    name: { type: "string" },
    path: { type: "string" },
    mediaType: { type: "string" },
  },
  required: ["name", "path"],
  additionalProperties: false,
} as const;

const agentCellWorktreeInputShape = {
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

const architectureInputDescription =
  "Pre-rendered markdown section for the target project's architecture rulings, supplied by the caller. The supplied text must include its own heading; agent-cell prompts render it verbatim (no wrapper heading is added) before the Profile section, and these rulings are normative for the cell's work. The caller resolves them from the target project (for example its `.mountain/` directory); omit this field when the project has no rulings to carry.";

export const agentCellInputShape = jsonSchema<AgentCellInput>({
  type: "object",
  properties: {
    task: { type: "string" },
    profile: {
      type: "string",
      enum: [
        "general",
        "explorer",
        "planner",
        "plan-reviewer",
        "implementer",
        "reviewer",
        "validator",
      ],
    },
    context: { type: "string" },
    architecture: {
      type: "string",
      description: architectureInputDescription,
    },
    mode: { type: "string", enum: ["explore", "implement", "review", "general"] },
    cwd: { type: "string" },
    maxTurns: { type: "number" },
    summarize: { type: "boolean" },
    worktree: agentCellWorktreeInputShape,
  },
  required: ["task"],
  additionalProperties: false,
});

export const agentCellOutputShape = jsonSchema<AgentCellOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "blocked", "cancelled"] },
    summary: { type: "string" },
    result: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    artifacts: { type: "array", items: agentCellArtifactShape },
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

export const agentCellTurnOutputShape = jsonSchema<AgentCellTurnOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "continue", "question", "blocked"] },
    summary: { type: "string" },
    memoryPatch: { type: "string" },
    question: { type: "string" },
    result: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    artifacts: { type: "array", items: agentCellArtifactShape },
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
