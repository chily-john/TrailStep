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
/**
 * Shared typed review-analysis shape (`status`, bounded `summary`, shared
 * findings array) reused by project review and implementation-loop review
 * steps instead of declaring competing copies.
 */
export interface FindingReviewResult extends Record<string, unknown> {
  readonly status: "completed" | "blocked";
  readonly summary: string;
  readonly findings: readonly AgentCellFinding[];
}

export const MAX_AGENT_CELL_CHECKS = 20;
export const AGENT_CELL_ARTIFACT_NAME_MAX_LENGTH = 200;
export const AGENT_CELL_ARTIFACT_PATH_MAX_LENGTH = 500;
export const AGENT_CELL_ARTIFACT_MEDIA_TYPE_MAX_LENGTH = 200;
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
  /**
   * Pre-rendered markdown for the target project's surface contract and
   * observation expectations, supplied by the caller (the orchestrator
   * forwards its rendered `## Project surface contract` section). The text
   * must include its own heading; it is rendered verbatim after Verification
   * discipline, and agent-cell never reads `.mountain/` itself. Omit when no
   * surface contract is declared.
   */
  readonly validation?: string;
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
  readonly validation?: string;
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
  readonly validation?: string;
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
  findings: "cell.findings",
  checks: "cell.checks",
  findingsPresent: "cell.findingsPresent",
  checksPresent: "cell.checksPresent",
  result: "cell.result",
  worktreePath: "cell.worktreePath",
  worktreeBranch: "cell.worktreeBranch",
  worktreeCleanup: "cell.worktreeCleanup",
} as const;

/**
 * Shared JSON-schema fragment for one bounded `AgentCellArtifact`. Other
 * workflows that report artifact references reuse this fragment and type
 * instead of declaring a competing artifact shape.
 */
export const agentCellArtifactJsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", maxLength: AGENT_CELL_ARTIFACT_NAME_MAX_LENGTH },
    path: { type: "string", maxLength: AGENT_CELL_ARTIFACT_PATH_MAX_LENGTH },
    mediaType: { type: "string", maxLength: AGENT_CELL_ARTIFACT_MEDIA_TYPE_MAX_LENGTH },
  },
  required: ["name", "path"],
  additionalProperties: false,
} as const;

/**
 * Shared JSON-schema fragment for one bounded `AgentCellFinding`. Other
 * workflows that report findings (for example `projectReview`) reference this
 * fragment instead of declaring a competing finding schema or severity list.
 */
export const agentCellFindingJsonSchema = {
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

/** Shared JSON-schema fragment for bounded findings arrays (at most 20 items). */
export const agentCellFindingsJsonSchema = {
  type: "array",
  items: agentCellFindingJsonSchema,
  maxItems: MAX_AGENT_CELL_FINDINGS,
} as const;

export const agentCellCheckJsonSchema = {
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

const agentCellCheckShape = agentCellCheckJsonSchema;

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

const validationInputDescription =
  "Pre-rendered markdown section for the target project's surface contract (rendered from `.mountain/validation.json`), supplied by the caller. The supplied text must include its own heading; agent-cell prompts render it verbatim after the verification contract on every turn (no wrapper heading is added), and agent-cell never reads `.mountain/` itself. Omit this field when no surface contract is declared.";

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
    validation: {
      type: "string",
      description: validationInputDescription,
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
    artifacts: { type: "array", items: agentCellArtifactJsonSchema },
    findings: agentCellFindingsJsonSchema,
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
    artifacts: { type: "array", items: agentCellArtifactJsonSchema },
    findings: agentCellFindingsJsonSchema,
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

function readAgentCellFinding(value: unknown): AgentCellFinding | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    !hasOnlyKeys(record, FINDING_KEYS) ||
    !Object.hasOwn(record, "severity") ||
    !Object.hasOwn(record, "summary")
  ) {
    return undefined;
  }
  const severity = record.severity;
  if (severity !== "blocking" && severity !== "advisory") {
    return undefined;
  }
  const summary = boundedNonEmptyText(record.summary, AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH);
  if (summary === undefined) {
    return undefined;
  }
  if (Object.hasOwn(record, "file") && typeof record.file !== "string") {
    return undefined;
  }
  if (Object.hasOwn(record, "requiredFix") && typeof record.requiredFix !== "string") {
    return undefined;
  }
  const file = boundedNonEmptyText(record.file, AGENT_CELL_FINDING_FILE_MAX_LENGTH);
  const requiredFix = boundedNonEmptyText(
    record.requiredFix,
    AGENT_CELL_FINDING_REQUIRED_FIX_MAX_LENGTH,
  );
  return {
    severity,
    summary,
    ...(file === undefined ? {} : { file }),
    ...(requiredFix === undefined ? {} : { requiredFix }),
  };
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
    const finding = readAgentCellFinding(item);
    if (finding !== undefined) {
      findings.push(finding);
    }
  }
  return findings;
}

/**
 * Strict fail-closed check for persisted findings arrays: every item must be a
 * closed AgentCellFinding in bounds with no clipping, and the array may not
 * exceed MAX_AGENT_CELL_FINDINGS. Malformed items are never accepted as empty.
 */
export function isValidAgentCellFindings(value: unknown): value is readonly AgentCellFinding[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_AGENT_CELL_FINDINGS &&
    value.every((item) => {
      const finding = readAgentCellFinding(item);
      if (finding === undefined) {
        return false;
      }
      const record = item as Record<string, unknown>;
      return (
        record.summary === finding.summary &&
        sameOptionalString(record, "file", finding.file) &&
        sameOptionalString(record, "requiredFix", finding.requiredFix)
      );
    })
  );
}

function readAgentCellCheck(value: unknown): AgentCellCheck | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    !hasOnlyKeys(record, CHECK_KEYS) ||
    !Object.hasOwn(record, "command") ||
    !Object.hasOwn(record, "passed") ||
    !Object.hasOwn(record, "provenance")
  ) {
    return undefined;
  }
  const command = boundedNonEmptyText(record.command, AGENT_CELL_CHECK_COMMAND_MAX_LENGTH);
  if (command === undefined) {
    return undefined;
  }
  if (typeof record.passed !== "boolean") {
    return undefined;
  }
  const provenance = record.provenance;
  if (provenance !== "runner" && provenance !== "cell") {
    return undefined;
  }
  if (Object.hasOwn(record, "outputExcerpt") && typeof record.outputExcerpt !== "string") {
    return undefined;
  }
  const outputExcerpt = boundedNonEmptyText(
    record.outputExcerpt,
    AGENT_CELL_CHECK_OUTPUT_EXCERPT_MAX_LENGTH,
  );
  return {
    command,
    passed: record.passed,
    provenance,
    ...(outputExcerpt === undefined ? {} : { outputExcerpt }),
  };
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
    const check = readAgentCellCheck(item);
    if (check !== undefined) {
      checks.push(check);
    }
  }
  return checks;
}

/**
 * Strict fail-closed check for persisted checks arrays: every item must be a
 * closed AgentCellCheck in bounds with no clipping, and the array may not
 * exceed MAX_AGENT_CELL_CHECKS. An explicit empty outputExcerpt is accepted as
 * a bounded string.
 */
export function isValidAgentCellChecks(value: unknown): value is readonly AgentCellCheck[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_AGENT_CELL_CHECKS &&
    value.every((item) => {
      const check = readAgentCellCheck(item);
      if (check === undefined) {
        return false;
      }
      const record = item as Record<string, unknown>;
      const excerptMatches =
        !Object.hasOwn(record, "outputExcerpt") ||
        record.outputExcerpt === "" ||
        record.outputExcerpt === check.outputExcerpt;
      return record.command === check.command && excerptMatches;
    })
  );
}

function sameOptionalString(
  record: Record<string, unknown>,
  key: string,
  expected: string | undefined,
): boolean {
  return Object.hasOwn(record, key) ? record[key] === expected : expected === undefined;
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
