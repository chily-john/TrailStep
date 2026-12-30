import { nonEmptyOptional } from "@trailstep/authoring";
import type {
  AgentCellInput,
  AgentCellMode,
  AgentCellProfileId,
  AgentCellWorktreeOptions,
  NormalizedAgentCellInput,
} from "./schema.js";

export interface AgentCellProfile {
  readonly id: AgentCellProfileId;
  readonly description: string;
  readonly defaultMode: AgentCellMode;
  readonly defaultMaxTurns: number;
  readonly defaultSummarize: boolean;
  /**
   * Read-only profiles investigate, plan, or review without editing the
   * project. They default to no managed worktree unless the caller explicitly
   * enables one.
   */
  readonly readOnly: boolean;
  readonly focus: string;
}

export const DEFAULT_AGENT_CELL_PROFILE: AgentCellProfileId = "general";

/**
 * The single profile catalog for `agentCell`. Every profile supplies default
 * mode, turn budget and summarize behavior plus prompt focus guidance; explicit
 * input values always override those defaults. One `agentCell` workflow serves
 * every profile — there are no per-profile preset workflows.
 */
export const AGENT_CELL_PROFILES: Readonly<Record<AgentCellProfileId, AgentCellProfile>> = {
  general: {
    id: "general",
    description:
      "Balanced fallback for tasks that do not fit a more specific profile while preserving run-local continuity.",
    defaultMode: "general",
    defaultMaxTurns: 10,
    defaultSummarize: true,
    readOnly: false,
    focus:
      "Use judgment to complete the requested task with focused, bounded work. Investigate what you need, make only the changes the task requires, and report exact evidence.",
  },
  explorer: {
    id: "explorer",
    description:
      "Read-only investigation that maps files, behavior, and constraints in the target project.",
    defaultMode: "explore",
    defaultMaxTurns: 6,
    defaultSummarize: true,
    readOnly: true,
    focus:
      "Stay read-only: map the relevant files, behavior, and constraints; summarize findings with source paths and evidence; do not edit project files.",
  },
  planner: {
    id: "planner",
    description:
      "Read-only planning that turns the task into a concrete plan with ownership, ordered steps, risks, and tests.",
    defaultMode: "explore",
    defaultMaxTurns: 8,
    defaultSummarize: true,
    readOnly: true,
    focus:
      "Stay read-only: produce a concrete plan naming file ownership, ordered steps, risks, and the tests that will prove the change; do not implement.",
  },
  "plan-reviewer": {
    id: "plan-reviewer",
    description:
      "Independent read-only review of a plan, separating blocking findings from advisory findings.",
    defaultMode: "review",
    defaultMaxTurns: 6,
    defaultSummarize: false,
    readOnly: true,
    focus:
      "Independently review the plan without editing it or the project: separate blocking findings from advisory findings and tie each to concrete evidence.",
  },
  implementer: {
    id: "implementer",
    description:
      "Bounded implementation in the configured cwd or managed worktree with focused verification and exact evidence.",
    defaultMode: "implement",
    defaultMaxTurns: 12,
    defaultSummarize: false,
    readOnly: false,
    focus:
      "Make the smallest safe implementation progress in the configured cwd or managed worktree, run focused verification, and report changed files with exact command evidence.",
  },
  reviewer: {
    id: "reviewer",
    description:
      "Independent edit-avoidant review of implementation or diff against the task, architecture charter, and tests.",
    defaultMode: "review",
    defaultMaxTurns: 6,
    defaultSummarize: false,
    readOnly: true,
    focus:
      "Independently review the implementation or diff against the task, architecture charter, and tests; avoid edits unless the caller explicitly requests a fix; report concrete issues with evidence.",
  },
  validator: {
    id: "validator",
    description:
      "Use-and-break validation through real interfaces (CLI, API, tests, or UI) that produces reproducible findings and artifacts.",
    defaultMode: "implement",
    defaultMaxTurns: 12,
    defaultSummarize: false,
    readOnly: false,
    focus:
      "Validate by using and breaking the change through its real interface (CLI, API, tests, or UI); produce reproducible findings and artifacts; avoid unrelated product edits.",
  },
};

export function agentCellProfile(profileId: AgentCellProfileId): AgentCellProfile {
  const profile = AGENT_CELL_PROFILES[profileId];
  return profile ?? AGENT_CELL_PROFILES[DEFAULT_AGENT_CELL_PROFILE];
}

/** True only when `value` names a profile in the single agent-cell catalog. */
export function isAgentCellProfileId(value: unknown): value is AgentCellProfileId {
  return typeof value === "string" && Object.hasOwn(AGENT_CELL_PROFILES, value);
}

export function normalizeAgentCellInput(input: AgentCellInput): NormalizedAgentCellInput {
  const profile = agentCellProfile(input.profile ?? DEFAULT_AGENT_CELL_PROFILE);
  const mode = input.mode ?? profile.defaultMode;
  const context = nonEmptyOptional(input.context);
  const cwd = nonEmptyOptional(input.cwd);
  const worktreePath = nonEmptyOptional(input.worktree?.path);
  const baseRef = nonEmptyOptional(input.worktree?.baseRef ?? input.worktree?.baseBranch);
  const baseBranch = nonEmptyOptional(input.worktree?.baseBranch);
  const branch = nonEmptyOptional(input.worktree?.branch);
  const worktree: AgentCellWorktreeOptions = {
    // Read-only profiles default to no worktree; any profile may still request
    // one explicitly. Identity uniqueness for managed worktrees is resolved at
    // creation time (see worktree.ts).
    enabled: input.worktree?.enabled ?? false,
    ...(worktreePath === undefined ? {} : { path: worktreePath }),
    ...(baseRef === undefined ? {} : { baseRef }),
    ...(baseBranch === undefined ? {} : { baseBranch }),
    ...(branch === undefined ? {} : { branch }),
    cleanup: input.worktree?.cleanup ?? "auto",
    forceCleanup: input.worktree?.forceCleanup ?? false,
  };

  return {
    profile: profile.id,
    task: input.task,
    ...(context === undefined ? {} : { context }),
    ...(input.architecture === undefined || input.architecture.trim().length === 0
      ? {}
      : { architecture: input.architecture }),
    ...(input.verification === undefined || input.verification.trim().length === 0
      ? {}
      : { verification: input.verification }),
    mode,
    ...(cwd === undefined ? {} : { cwd }),
    maxTurns: normalizeMaxTurns(input.maxTurns ?? profile.defaultMaxTurns),
    summarize: input.summarize ?? profile.defaultSummarize,
    worktree,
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
