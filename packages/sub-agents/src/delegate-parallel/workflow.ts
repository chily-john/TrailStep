import { defineWorkflow, done, parallel, state, step } from "@trailstep/authoring";
import type { DelegateMode, DelegateWorktreeInput } from "../delegate/delegate.js";
import {
  delegate,
  delegateArchitectPlanner,
  delegateExplore,
  delegateImplement,
  delegateQuickImplementor,
  delegateRelentlessDebugger,
  delegateReview,
  delegateSchemaFormatter,
  delegateSimpleExplore,
  delegateSmartImplementor,
} from "../delegate/delegate.js";
import {
  type DelegateParallelDelegate,
  type DelegateParallelInput,
  type DelegateParallelOutput,
  delegateParallelInputShape,
  delegateParallelOutputShape,
  type NormalizedDelegateParallelTask,
} from "./schema.js";

export type {
  DelegateParallelBranchOutput,
  DelegateParallelInput,
  DelegateParallelOutput,
  DelegateParallelTaskInput,
  NormalizedDelegateParallelTask,
} from "./schema.js";

export const delegateParallel = defineWorkflow<DelegateParallelInput, DelegateParallelOutput>({
  id: "delegateParallel",
  description: `Fans out 2+ independent codebase tasks across parallel delegate workflows, one branch per task. Each task requires a stable \`id\`, a \`mode\`, and a \`task\` with the bounded work to attempt; shared \`context\`, \`architecture\`, \`cwd\`, \`maxTurns\`, \`summarize\`, and \`worktree\` values apply as defaults and task-level values override them. \`architecture\` is caller-resolved, pre-rendered markdown whose text must include its own heading; every task's delegate prompt renders it verbatim. A delegate that needs a decision returns a question, which you watch with \`trst_watch\`, answer with \`trst_answer\`, and continue the run with \`trst_resume\`.`,
  skill: delegateParallelSkill(),
  inputShape: delegateParallelInputShape,
  outputShape: delegateParallelOutputShape,
  start(input) {
    return initializeDelegateParallelStep(input);
  },
});

const initializeDelegateParallelStep = step({
  id: "initialize-delegate-parallel",
  title: "Initialize parallel delegates",
})
  .display(({ input }) => `Preparing ${(input as DelegateParallelInput).tasks.length} delegates`)
  .do((input: DelegateParallelInput) => {
    const normalized = normalizeDelegateParallelTasks(input, state.name);
    if (normalized.status === "blocked") {
      return done({ status: "blocked", summary: normalized.summary });
    }

    return parallel<DelegateParallelOutput>(
      normalized.tasks.map((task) =>
        delegateWorkflowForTask(task)(task.input, { branchId: task.branchId }),
      ),
    );
  });

export function normalizeDelegateParallelTasks(
  input: DelegateParallelInput,
  runName: string,
):
  | { readonly status: "ready"; readonly tasks: readonly NormalizedDelegateParallelTask[] }
  | { readonly status: "blocked"; readonly summary: string } {
  if (input.tasks.length === 0) {
    return { status: "blocked", summary: "delegateParallel requires at least one task." };
  }

  const seenIds = new Set<string>();
  const seenBranches = new Set<string>();
  const tasks: NormalizedDelegateParallelTask[] = [];

  for (const task of input.tasks) {
    const id = task.id.trim();
    const taskText = task.task.trim();
    if (id.length === 0) {
      return { status: "blocked", summary: "delegateParallel task ids must be non-empty." };
    }
    if (taskText.length === 0) {
      return {
        status: "blocked",
        summary: `delegateParallel task ${id} must include non-empty task text.`,
      };
    }
    if (seenIds.has(id)) {
      return { status: "blocked", summary: `delegateParallel task id '${id}' is duplicated.` };
    }
    seenIds.add(id);

    const branchId = `delegate-${stableSegment(id)}`;
    if (seenBranches.has(branchId)) {
      return {
        status: "blocked",
        summary: `delegateParallel task id '${id}' normalizes to duplicate branch id '${branchId}'.`,
      };
    }
    seenBranches.add(branchId);

    const delegateSelection = normalizeDelegateSelection(task.delegate);
    const mode = task.mode ?? defaultModeForDelegate(delegateSelection);
    const cwd = nonEmpty(task.cwd) ?? nonEmpty(input.cwd);
    const worktree = normalizeTaskWorktree({
      parent: input.worktree,
      task: task.worktree,
      cwd,
      runName,
      taskSegment: stableSegment(id),
    });
    const context = combineContext(input.context, task.context);
    const architecture = nonBlank(task.architecture) ?? nonBlank(input.architecture);
    const maxTurns = task.maxTurns ?? input.maxTurns;
    const summarize = task.summarize ?? input.summarize;

    tasks.push({
      id,
      mode,
      ...(delegateSelection === undefined ? {} : { delegate: delegateSelection }),
      branchId,
      input: {
        task: taskText,
        mode,
        ...(context === undefined ? {} : { context }),
        ...(architecture === undefined ? {} : { architecture }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(maxTurns === undefined ? {} : { maxTurns }),
        ...(summarize === undefined ? {} : { summarize }),
        ...(worktree === undefined ? {} : { worktree }),
      },
    });
  }

  return { status: "ready", tasks };
}

function delegateWorkflowForTask(task: NormalizedDelegateParallelTask): typeof delegate {
  switch (task.delegate) {
    case "simple-explore":
      return delegateSimpleExplore;
    case "architect-planner":
      return delegateArchitectPlanner;
    case "quick-implementor":
      return delegateQuickImplementor;
    case "smart-implementor":
      return delegateSmartImplementor;
    case "relentless-debugger":
    case "fixer":
      return delegateRelentlessDebugger;
    case "schema-formatter":
      return delegateSchemaFormatter;
    case "delegate":
    case undefined:
      return delegateWorkflowForMode(task.mode);
  }
}

function delegateWorkflowForMode(mode: DelegateMode): typeof delegate {
  switch (mode) {
    case "explore":
      return delegateExplore;
    case "implement":
      return delegateImplement;
    case "review":
      return delegateReview;
    case "general":
      return delegate;
  }
}

function normalizeDelegateSelection(
  value: DelegateParallelDelegate | undefined,
): DelegateParallelDelegate | undefined {
  return value === undefined ? undefined : value;
}

function defaultModeForDelegate(
  delegateSelection: DelegateParallelDelegate | undefined,
): DelegateMode {
  switch (delegateSelection) {
    case "simple-explore":
    case "architect-planner":
      return "explore";
    case "quick-implementor":
    case "smart-implementor":
    case "relentless-debugger":
    case "fixer":
      return "implement";
    case "schema-formatter":
    case "delegate":
    case undefined:
      return "general";
  }
}

function normalizeTaskWorktree(input: {
  readonly parent?: DelegateWorktreeInput;
  readonly task?: DelegateWorktreeInput;
  readonly cwd?: string;
  readonly runName: string;
  readonly taskSegment: string;
}): DelegateWorktreeInput | undefined {
  if (input.cwd !== undefined) {
    return input.task?.enabled === true ? input.task : undefined;
  }

  const enabled = input.task?.enabled ?? input.parent?.enabled;
  if (enabled !== true) {
    return input.task ?? input.parent;
  }

  const merged = { ...input.parent, ...input.task, enabled: true };
  return {
    ...merged,
    path: nonEmpty(merged.path) ?? `.trailstep/worktrees/${input.runName}/${input.taskSegment}`,
    branch: nonEmpty(merged.branch) ?? `trailstep/delegate/${input.runName}/${input.taskSegment}`,
  };
}

function combineContext(parent: string | undefined, task: string | undefined): string | undefined {
  const parentContext = nonEmpty(parent);
  const taskContext = nonEmpty(task);
  if (parentContext === undefined) {
    return taskContext;
  }
  if (taskContext === undefined) {
    return parentContext;
  }
  return `${parentContext}\n\n${taskContext}`;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}

function stableSegment(value: string): string {
  const segment = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return segment.length > 0 ? segment : `task-${hashString(value)}`;
}

function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function delegateParallelSkill(): string {
  return `---
name: trst-delegate-parallel
description: Use when you have 2+ independent codebase tasks that can run in parallel, such as exploring multiple areas, implementing multiple files, or splitting explore plus implement plus review. Prefer this over running single explore, implement, or review delegates sequentially.
x-trailstep-user-facing: false
---
# TrailStep delegateParallel workflow

Use this workflow when a parent agent already has a set of concrete, independent delegate tasks and wants to run them in parallel instead of sequentially. Reach for this when you need to investigate multiple areas, change multiple files, or split explore plus implement plus review work across delegates. It fans out directly to the existing delegate, delegateExplore, delegateReview, and delegateImplement workflows based on each task mode. It does not add a planning agent and does not merge results beyond returning the parallel branch outputs.

Each task must provide a stable \`id\`, \`mode\`, and \`task\` text. Shared \`context\`, \`architecture\`, \`cwd\`, \`maxTurns\`, \`summarize\`, and \`worktree\` values are applied as defaults; task-level values override them. \`architecture\` is caller-resolved, pre-rendered markdown whose text must include its own heading, and each task's delegate prompt renders it verbatim. Managed worktrees under \`worktree.enabled=true\` default per task to \`.trailstep/worktrees/<runName>/<taskId>\` and \`trailstep/delegate/<runName>/<taskId>\` to avoid collisions.`;
}
