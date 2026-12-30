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

export interface AgentCellFinding extends Record<string, unknown> {
  readonly severity: "blocking" | "advisory";
  readonly summary: string;
  readonly file?: string;
  readonly requiredFix?: string;
}

export interface AgentCellCheck extends Record<string, unknown> {
  readonly command: string;
  readonly passed: boolean;
  readonly provenance: "runner" | "cell";
  readonly outputExcerpt?: string;
}

export const MAX_AGENT_CELL_FINDINGS = 20;
export const MAX_AGENT_CELL_CHECKS = 20;
export const AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH = 500;
const AGENT_CELL_FINDING_FILE_MAX_LENGTH = 500;
const AGENT_CELL_FINDING_REQUIRED_FIX_MAX_LENGTH = 1_000;
export const AGENT_CELL_CHECK_COMMAND_MAX_LENGTH = 500;
const AGENT_CELL_CHECK_OUTPUT_EXCERPT_MAX_LENGTH = 1_000;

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
  /**
   * Pre-rendered markdown for the target project's verification contract,
   * supplied by the caller (the orchestrator forwards its rendered
   * `## Project verification contract` section). The text must include its own
   * heading; it is rendered verbatim on every turn after Architecture
   * discipline, and agent-cell never reads `.mountain/` itself.
   */
  readonly verification?: string;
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
  readonly findings?: readonly AgentCellFinding[];
  readonly checks?: readonly AgentCellCheck[];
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
  readonly findings?: readonly AgentCellFinding[];
  readonly checks?: readonly AgentCellCheck[];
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
  readonly verification?: string;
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
  readonly verification?: string;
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

const agentCellFindingShape = {
  type: "object",
  properties: {
    severity: { type: "string", enum: ["blocking", "advisory"] },
    summary: { type: "string", maxLength: AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH },
    file: { type: "string", maxLength: AGENT_CELL_FINDING_FILE_MAX_LENGTH },
    requiredFix: { type: "string", maxLength: AGENT_CELL_FINDING_REQUIRED_FIX_MAX_LENGTH },
  },
  required: ["severity", "summary"],
  additionalProperties: false,
} as const;

const agentCellCheckShape = {
  type: "object",
  properties: {
    command: { type: "string", maxLength: AGENT_CELL_CHECK_COMMAND_MAX_LENGTH },
    passed: { type: "boolean" },
    provenance: { type: "string", enum: ["runner", "cell"] },
    outputExcerpt: { type: "string", maxLength: AGENT_CELL_CHECK_OUTPUT_EXCERPT_MAX_LENGTH },
  },
  required: ["command", "passed", "provenance"],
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

const verificationInputDescription =
  "Pre-rendered markdown section for the target project's verification contract, supplied by the caller. The supplied text must include its own heading; agent-cell prompts render it verbatim after Architecture discipline on every turn (no wrapper heading is added), and agent-cell never reads `.mountain/` itself. Omit this field when no contract section is available.";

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
    verification: {
      type: "string",
      description: verificationInputDescription,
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
    findings: {
      type: "array",
      items: agentCellFindingShape,
      maxItems: MAX_AGENT_CELL_FINDINGS,
    },
    checks: {
      type: "array",
      items: agentCellCheckShape,
      maxItems: MAX_AGENT_CELL_CHECKS,
    },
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
    findings: {
      type: "array",
      items: agentCellFindingShape,
      maxItems: MAX_AGENT_CELL_FINDINGS,
    },
    checks: {
      type: "array",
      items: agentCellCheckShape,
      maxItems: MAX_AGENT_CELL_CHECKS,
    },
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

function boundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function boundedNonEmptyText(value: unknown, maxLength: number): string | undefined {
  const bounded = boundedText(value, maxLength);
  return bounded === undefined || bounded.trim().length === 0 ? undefined : bounded;
}

/**
 * Single normalizer for structured cell findings. Items are validated closed:
 * unknown nested keys, inherited or missing required fields, and wrong field
 * types drop the whole item instead of being sanitized. String fields of valid
 * items are bounded to the schema limits; the returned array is capped at
 * MAX_AGENT_CELL_FINDINGS.
 */
export function normalizeAgentCellFindings(value: unknown): readonly AgentCellFinding[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const findings: AgentCellFinding[] = [];
  for (const item of value) {
    if (findings.length >= MAX_AGENT_CELL_FINDINGS) {
      break;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (!hasOnlyKeys(record, FINDING_KEYS)) {
      continue;
    }
    if (!Object.hasOwn(record, "severity") || !Object.hasOwn(record, "summary")) {
      continue;
    }
    const severity = record.severity;
    if (severity !== "blocking" && severity !== "advisory") {
      continue;
    }
    const summary = boundedNonEmptyText(record.summary, AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH);
    if (summary === undefined) {
      continue;
    }
    if (Object.hasOwn(record, "file") && typeof record.file !== "string") {
      continue;
    }
    if (Object.hasOwn(record, "requiredFix") && typeof record.requiredFix !== "string") {
      continue;
    }
    const file = boundedNonEmptyText(record.file, AGENT_CELL_FINDING_FILE_MAX_LENGTH);
    const requiredFix = boundedNonEmptyText(
      record.requiredFix,
      AGENT_CELL_FINDING_REQUIRED_FIX_MAX_LENGTH,
    );
    findings.push({
      severity,
      summary,
      ...(file === undefined ? {} : { file }),
      ...(requiredFix === undefined ? {} : { requiredFix }),
    });
  }
  return findings;
}

/**
 * Single normalizer for structured cell checks. Items are validated closed:
 * unknown nested keys, inherited or missing required fields, and wrong field
 * types drop the whole item instead of being sanitized. String fields of valid
 * items are bounded to the schema limits; the returned array is capped at
 * MAX_AGENT_CELL_CHECKS.
 */
export function normalizeAgentCellChecks(value: unknown): readonly AgentCellCheck[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const checks: AgentCellCheck[] = [];
  for (const item of value) {
    if (checks.length >= MAX_AGENT_CELL_CHECKS) {
      break;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (!hasOnlyKeys(record, CHECK_KEYS)) {
      continue;
    }
    if (
      !Object.hasOwn(record, "command") ||
      !Object.hasOwn(record, "passed") ||
      !Object.hasOwn(record, "provenance")
    ) {
      continue;
    }
    const command = boundedNonEmptyText(record.command, AGENT_CELL_CHECK_COMMAND_MAX_LENGTH);
    if (command === undefined) {
      continue;
    }
    if (typeof record.passed !== "boolean") {
      continue;
    }
    const provenance = record.provenance;
    if (provenance !== "runner" && provenance !== "cell") {
      continue;
    }
    if (Object.hasOwn(record, "outputExcerpt") && typeof record.outputExcerpt !== "string") {
      continue;
    }
    const outputExcerpt = boundedNonEmptyText(
      record.outputExcerpt,
      AGENT_CELL_CHECK_OUTPUT_EXCERPT_MAX_LENGTH,
    );
    checks.push({
      command,
      passed: record.passed,
      provenance,
      ...(outputExcerpt === undefined ? {} : { outputExcerpt }),
    });
  }
  return checks;
}

const FINDING_KEYS: ReadonlySet<string> = new Set(["severity", "summary", "file", "requiredFix"]);
const CHECK_KEYS: ReadonlySet<string> = new Set([
  "command",
  "passed",
  "provenance",
  "outputExcerpt",
]);

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}
