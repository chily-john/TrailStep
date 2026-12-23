/**
 * The declared routing manifest for `@trailstep/sub-agents`.
 *
 * Routing in TrailStep is executable code: `defineWorkflow.start` is a function
 * and a step's `do()` returns the next step factory, so no import graph can
 * answer "is this step reachable?". This manifest is the declaration that makes
 * the route checkable: per registered workflow, the step ids a run visits, in
 * order, for each terminal scenario.
 *
 * The declaration is not trusted by itself. `workflow-routing.test.ts` proves
 * it three ways:
 *
 * - inventory: every `step({ id: "..." })` string literal under `src/` appears
 *   here, and every id declared here exists in `src/` — a step cannot be born
 *   dead, and a dead id cannot be declared;
 * - registration coverage: the keys equal `package.json#trailstep.workflows`,
 *   and each registration's export is a workflow whose `id` is its key — a
 *   workflow cannot be registered without a declared route;
 * - dry run: stubbed, in-process runs of `delegate` and `delegateParallel` visit
 *   exactly the declared ids in the declared order — the route is the path the
 *   runtime walks, not a comment.
 *
 * Scenario shape: a flat list cannot express a branch, so each entry declares
 * the terminal `completed` route and the `question` route taken when a delegate
 * turn asks its parent for a decision. The question route is the completed
 * route plus the `ask-parent` wait step.
 */

/** The workflow ids this package registers, as fixed by `package.json#trailstep.workflows`. */
export type SubAgentWorkflowId =
  | "delegate"
  | "delegateExplore"
  | "delegateSimpleExplore"
  | "delegateArchitectPlanner"
  | "delegateReview"
  | "delegateImplement"
  | "delegateQuickImplementor"
  | "delegateSmartImplementor"
  | "delegateRelentlessDebugger"
  | "delegateSchemaFormatter"
  | "delegateParallel";

/** The ordered step ids one workflow visits for one terminal scenario. */
export interface WorkflowRoute {
  /** Steps visited when the run reaches a terminal `completed` result. */
  readonly completed: readonly string[];
  /** Steps visited when a delegate turn asks the parent: the completed route plus the wait. */
  readonly question: readonly string[];
}

/**
 * The ten `defineDelegateWorkflow` workflows run the same route: they share
 * `initializeDelegateStep`, so `steps.ts` decides their routing once. The shared
 * object below is that invariant, not a shortcut — a workflow that diverged from
 * it would fail the dry run against its own declaration.
 */
const delegateSteps = ["initialize-delegate", "prepare-delegate-turn", "delegate-turn"] as const;

const delegateRoute: WorkflowRoute = {
  completed: delegateSteps,
  question: [...delegateSteps, "ask-parent"],
};

/**
 * `delegateParallel` fans out one branch per task, and each branch runs a
 * delegate route, so its ordered list is only deterministic for one task. The
 * declaration pins that single-task route; additional tasks repeat the delegate
 * steps on their own branch ids in a scheduler-chosen order.
 */
export const workflows = {
  delegate: delegateRoute,
  delegateExplore: delegateRoute,
  delegateSimpleExplore: delegateRoute,
  delegateArchitectPlanner: delegateRoute,
  delegateReview: delegateRoute,
  delegateImplement: delegateRoute,
  delegateQuickImplementor: delegateRoute,
  delegateSmartImplementor: delegateRoute,
  delegateRelentlessDebugger: delegateRoute,
  delegateSchemaFormatter: delegateRoute,
  delegateParallel: {
    completed: ["initialize-delegate-parallel", ...delegateSteps],
    question: ["initialize-delegate-parallel", ...delegateSteps, "ask-parent"],
  },
} as const satisfies Record<SubAgentWorkflowId, WorkflowRoute>;
