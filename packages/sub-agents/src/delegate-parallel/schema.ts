import { jsonSchema } from "@trailstep/authoring";
import type {
  DelegateInput,
  DelegateMode,
  DelegateOutput,
  DelegateWorktreeInput,
} from "../delegate/delegate.js";
import { architectureInputDescription, delegateWorktreeInputShape } from "../delegate/delegate.js";

export type DelegateParallelDelegate =
  | "delegate"
  | "simple-explore"
  | "architect-planner"
  | "quick-implementor"
  | "smart-implementor"
  | "relentless-debugger"
  | "fixer"
  | "schema-formatter";

/**
 * One parallel task: a delegate input plus the branch identity the batch needs.
 *
 * It extends `DelegateInput` rather than restating its eight fields (N-3): the
 * single-delegate input is the same request, and this module already imports
 * it. `architecture` here overrides the batch's shared ruling for this task;
 * normalization keeps the per-task value when present.
 */
export interface DelegateParallelTaskInput extends DelegateInput {
  readonly id: string;
  readonly delegate?: DelegateParallelDelegate;
}

export interface DelegateParallelInput extends Record<string, unknown> {
  readonly context?: string;
  /**
   * Shared architecture rulings applied to every task that does not supply
   * its own. The text must include its own heading and is rendered verbatim in
   * each task's delegate prompt.
   */
  readonly architecture?: string;
  readonly cwd?: string;
  readonly maxTurns?: number;
  readonly summarize?: boolean;
  readonly worktree?: DelegateWorktreeInput;
  readonly tasks: readonly DelegateParallelTaskInput[];
}

export interface DelegateParallelBranchOutput extends Record<string, unknown> {
  readonly status: "done" | "failed" | "cancelled";
  readonly output?: DelegateOutput;
}

export interface DelegateParallelOutput extends Record<string, unknown> {
  readonly status: "completed" | "blocked";
  readonly summary?: string;
  readonly branches?: Record<string, DelegateParallelBranchOutput>;
}

export interface NormalizedDelegateParallelTask extends Record<string, unknown> {
  readonly id: string;
  readonly mode: DelegateMode;
  readonly delegate?: DelegateParallelDelegate;
  readonly branchId: string;
  readonly input: DelegateInput;
}

export const delegateParallelInputShape = jsonSchema<DelegateParallelInput>({
  type: "object",
  properties: {
    context: { type: "string" },
    architecture: { type: "string", description: architectureInputDescription },
    cwd: { type: "string" },
    maxTurns: { type: "number" },
    summarize: { type: "boolean" },
    worktree: delegateWorktreeInputShape,
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          mode: { type: "string", enum: ["explore", "implement", "review", "general"] },
          delegate: {
            type: "string",
            enum: [
              "delegate",
              "simple-explore",
              "architect-planner",
              "quick-implementor",
              "smart-implementor",
              "relentless-debugger",
              "fixer",
              "schema-formatter",
            ],
          },
          task: { type: "string" },
          context: { type: "string" },
          architecture: { type: "string", description: architectureInputDescription },
          cwd: { type: "string" },
          maxTurns: { type: "number" },
          summarize: { type: "boolean" },
          worktree: delegateWorktreeInputShape,
        },
        anyOf: [{ required: ["mode"] }, { required: ["delegate"] }],
        required: ["id", "task"],
        additionalProperties: false,
      },
    },
  },
  required: ["tasks"],
  additionalProperties: false,
});

export const delegateParallelOutputShape = jsonSchema<DelegateParallelOutput>({
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "blocked"] },
    summary: { type: "string" },
    branches: { type: "object", additionalProperties: true },
  },
  required: ["status"],
  additionalProperties: false,
});
