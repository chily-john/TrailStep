/**
 * The declared routing manifest for `@mountain/flows`.
 *
 * Routing in TrailStep is executable code: `defineWorkflow.start` is a function
 * and a step's `do()` returns the next step factory, so no import graph can
 * answer "is this step reachable?". This manifest is the declaration that makes
 * the route checkable: per registered workflow, the ordered step ids a run
 * visits for each terminal scenario.
 *
 * The declaration is not trusted by itself. `workflow-routing.test.ts` proves it
 * three ways:
 *
 * - inventory: every `step({ id: "..." })` string literal under `src/` appears
 *   here, and every id declared here exists in `src/` — a step cannot be born
 *   dead, and a dead id cannot be declared;
 * - registration coverage: the keys equal `package.json#trailstep.workflows`,
 *   and each registration's export is a workflow whose `id` is its key — a
 *   workflow cannot be registered without a declared route;
 * - dry run: a stubbed, in-process greenfield `architectureCharter` run visits
 *   exactly the declared ids in the declared order — the route is the path the
 *   runtime walks, not a comment.
 *
 * Scenario shape: a workflow with one terminal route declares a flat list; a
 * workflow that branches declares one route per scenario. A revisit repeats ids
 * that are already declared — a second story re-runs the story phases, a failed
 * review re-enters `draft-proposal` or `implement-green` — so loops add no new
 * entry. Scenarios that the dry run does not exercise are still declared from
 * the code path that reaches them, and the test names why each runnable one is
 * (or is not) driven.
 */

/** The workflow ids this package registers, as fixed by `package.json#trailstep.workflows`. */
export type CreateFlowsWorkflowId =
  | "agentCell"
  | "architectureCharter"
  | "grillItAway"
  | "implementationLoop"
  | "orchestrator"
  | "projectReview"
  | "retro"
  | "takeItAway"
  | "validation";

/** The ordered step ids one terminal scenario visits. */
export type WorkflowRoute = readonly string[];

/** The route of each named scenario a branching workflow can reach. */
export type WorkflowRoutes = Readonly<Record<string, WorkflowRoute>>;

/** A flat route when the workflow is linear, a per-scenario record when it branches. */
export type DeclaredWorkflowRouting = WorkflowRoute | WorkflowRoutes;

/**
 * The charter walks: inventory (greenfield skips reconnaissance) → optional
 * evidence research fan-out → conditional interactive discovery → draft render
 * review cycle → one human checkpoint → accepted render → publish.
 *
 * - `greenfield`: no repository inventory, so the product session always opens
 *   and no reconnaissance or research runs.
 * - `brownfield-evidence-only`: reconnaissance resolved every blocking question
 *   from repository evidence and a product context exists, so `compile-research`
 *   skips the interactive session.
 * - `brownfield-research`: one research branch is dispatched per blocking,
 *   evidence-answerable recon question; more questions repeat `research-question`
 *   on their own branch ids.
 * - `discovery-follow-up`: a draft requested user input, so it renders the
 *   proposal and launches one batched interactive follow-up before drafting
 *   again.
 *
 * A reviewer-revision cycle re-enters `draft-proposal` (then `render-proposal`,
 * `review-proposal`) and a checkpoint revision re-enters it from
 * `human-checkpoint`; both repeat declared ids. A brownfield run whose compiled
 * research leaves human-only questions also runs `discover` between
 * `compile-research` and `draft-proposal` — declared here through the
 * `brownfield-research`/`greenfield` union, not repeated as a fifth scenario.
 */
const charterDraftCycle = ["draft-proposal", "render-proposal", "review-proposal"] as const;
const charterAccept = [
  "human-checkpoint",
  "render-accepted-artifacts",
  "publish-accepted-artifacts",
] as const;

const architectureCharterRoutes = {
  greenfield: ["inventory", "discover", ...charterDraftCycle, ...charterAccept],
  "brownfield-evidence-only": [
    "inventory",
    "recon",
    "compile-research",
    ...charterDraftCycle,
    ...charterAccept,
  ],
  "brownfield-research": [
    "inventory",
    "recon",
    "research-question",
    "compile-research",
    ...charterDraftCycle,
    ...charterAccept,
  ],
  "discovery-follow-up": [
    "inventory",
    "discover",
    ...charterDraftCycle,
    "discover-follow-up",
    ...charterDraftCycle,
    ...charterAccept,
  ],
} as const satisfies WorkflowRoutes;

/**
 * The shared feature-implementation walk that both `takeItAway` and
 * `grillItAway` end in:
 *
 * bootstrap → strategy draft/review → story slicing → per-story implementation
 * → reviewed commit → pull request.
 *
 * - `completed`: default options (no planning checkpoint) with one passing
 *   story.
 * - `planning-checkpoint`: `planningCheckpoint.enabled`, approved.
 * - `strategy-review-retry`: the automated strategy review fails, the planning
 *   checkpoint is enabled, and the human revises; the automated budget restarts
 *   at attempt 1.
 * - `validation-doctor`: two failed validations reach the story-doctor
 *   threshold, the doctor repairs the story, and the third validation passes.
 *
 * A failed story review re-enters `implement-green` through `story-router`, and
 * a second story re-enters `story-router` from `commit-reviewed-story`; both
 * repeat declared ids.
 */
const featureBootstrap = [
  "initialize-take-it-away",
  "load-architecture-context",
  "create-feature-doc",
] as const;
const strategyCycle = [
  "create-or-improve-implementation-strategy",
  "review-implementation-strategy",
] as const;
const storySlices = ["slice-implementation-stories", "split-implementation-stories"] as const;
const storyCycle = [
  "story-router",
  "story-isolation-preflight",
  "deterministic-context-preflight",
  "write-red-tests",
  "implement-green",
  "validate-story",
] as const;
const storyFinish = [
  "review-story-implementation",
  "commit-reviewed-story",
  "open-pull-request",
] as const;

const featureCompleted = [
  ...featureBootstrap,
  ...strategyCycle,
  ...storySlices,
  ...storyCycle,
  ...storyFinish,
] as const;

const takeItAwayRoutes = {
  completed: featureCompleted,
  "planning-checkpoint": [
    ...featureBootstrap,
    ...strategyCycle,
    ...storySlices,
    "planning-checkpoint",
    ...storyCycle,
    ...storyFinish,
  ],
  "strategy-review-retry": [
    ...featureBootstrap,
    ...strategyCycle,
    "route-failed-review",
    "strategy-review-checkpoint",
    ...strategyCycle,
    ...storySlices,
    ...storyCycle,
    ...storyFinish,
  ],
  "validation-doctor": [
    ...featureBootstrap,
    ...strategyCycle,
    ...storySlices,
    ...storyCycle,
    "story-router",
    "implement-green",
    "validate-story",
    "story-router",
    "story-doctor",
    "validate-story",
    ...storyFinish,
  ],
} as const satisfies WorkflowRoutes;

/** `grillItAway` only adds the interactive grilling step before the shared route. */
const grillItAwayRoute = ["grill", ...featureCompleted] as const satisfies WorkflowRoute;

/**
 * `agentCell` runs one bounded cell loop: initialize once, prepare each turn,
 * then run `cell-turn` until it completes/blocks or asks its parent. A
 * `continue` result revisits `cell-turn` without adding a declared id, and a
 * `question` result visits `ask-parent` before returning to `cell-turn`.
 */
const agentCellRoute = ["initialize-cell", "prepare-cell-turn", "cell-turn"] as const;
const agentCellRoutes = {
  completed: agentCellRoute,
  question: [...agentCellRoute, "ask-parent"],
} as const satisfies WorkflowRoutes;

/**
 * `orchestrator` is a durable conductor loop: resolve the charter once, decide
 * an action, route dispatch/ask-human/verify back to decide, or finish directly
 * from decide. Dispatch, ask-human and verify loops revisit declared ids
 * without adding new ones; dispatch invokes `agentCell`, whose own ids are
 * declared on the `agentCell` route above.
 */
const orchestratorRoutes = {
  done: ["load-charter", "decide"],
  dispatch: ["load-charter", "decide", "dispatch", "decide"],
  "ask-human": ["load-charter", "decide", "ask-human", "decide"],
  verify: ["load-charter", "decide", "verify", "decide"],
  "dispatch-and-ask-human": ["load-charter", "decide", "dispatch", "decide", "ask-human", "decide"],
} as const satisfies WorkflowRoutes;

/**
 * `projectReview` runs one bounded read-only review pass: deterministic prep,
 * one typed review prompt, deterministic finalization into the typed output.
 */
const projectReviewRoute = [
  "prepare-review",
  "review",
  "finalize-review",
] as const satisfies WorkflowRoute;

/**
 * `retro` runs one bounded read-only retrospective: deterministic evidence
 * preparation, one typed analysis prompt, deterministic finalization.
 */
const retroRoute = [
  "prepare-evidence",
  "analyze",
  "finalize-retro",
] as const satisfies WorkflowRoute;

/**
 * `implementationLoop` runs one bounded implementation loop: deterministic
 * preparation, planner -> plan reviewer (one bounded plan revision), editing
 * implementation, deterministic validation, read-only review, and bounded fix
 * attempts on failed validation or blocking review findings. `done` aggregates
 * the typed output; attempts that exhaust the fix budget route directly to
 * `done` blocked.
 *
 * Scenarios cover every terminal branch class with the minimal repetition
 * needed to reach it (one plan revision, one fix attempt): planner blocked,
 * plan review blocked on the first attempt or after revision, implementer
 * blocked, validation blocked with zero fixes, fix blocked after either
 * validation or review triggering it, validation-fix exhaustion after one fix,
 * review-fix followed by failed validation exhaustion, and both fix paths
 * completing. Every branch is also declared with the plan-revision prefix
 * because plan attempt 2 can block, implement, validate, fix, exhaust or
 * complete independently. Further fix attempts within `maxFixAttempts` repeat
 * the already declared `validate` -> `fix` / `review` -> `fix` ids, so they add
 * no new route entry.
 */
const implementationLoopPlan = ["prepare-loop", "plan", "plan-review"] as const;
const implementationLoopImplemented = [...implementationLoopPlan, "implement"] as const;
const implementationLoopRevisedPlan = [
  "prepare-loop",
  "plan",
  "plan-review",
  "plan",
  "plan-review",
] as const;
const implementationLoopRevisedImplemented = [
  ...implementationLoopRevisedPlan,
  "implement",
] as const;
const implementationLoopRoutes = {
  "contract-blocked": ["prepare-loop", "done"],
  completed: [...implementationLoopImplemented, "validate", "review", "done"],
  "plan-revision": [...implementationLoopRevisedImplemented, "validate", "review", "done"],
  "validation-fix": [
    ...implementationLoopImplemented,
    "validate",
    "fix",
    "validate",
    "review",
    "done",
  ],
  "review-fix": [
    ...implementationLoopImplemented,
    "validate",
    "review",
    "fix",
    "validate",
    "review",
    "done",
  ],
  "plan-blocked": ["prepare-loop", "plan", "done"],
  "plan-blocked-revision": ["prepare-loop", "plan", "plan-review", "plan", "done"],
  "plan-review-blocked-immediate": ["prepare-loop", "plan", "plan-review", "done"],
  "plan-review-blocked": [...implementationLoopRevisedPlan, "done"],
  "implement-blocked": [...implementationLoopImplemented, "done"],
  "implement-blocked-revision": [...implementationLoopRevisedImplemented, "done"],
  "validation-blocked": [...implementationLoopImplemented, "validate", "done"],
  "validation-blocked-revision": [...implementationLoopRevisedImplemented, "validate", "done"],
  "validation-fix-blocked": [...implementationLoopImplemented, "validate", "fix", "done"],
  "validation-fix-blocked-revision": [
    ...implementationLoopRevisedImplemented,
    "validate",
    "fix",
    "done",
  ],
  "validation-fix-exhausted": [
    ...implementationLoopImplemented,
    "validate",
    "fix",
    "validate",
    "done",
  ],
  "validation-fix-exhausted-revision": [
    ...implementationLoopRevisedImplemented,
    "validate",
    "fix",
    "validate",
    "done",
  ],
  "validation-fix-revision": [
    ...implementationLoopRevisedImplemented,
    "validate",
    "fix",
    "validate",
    "review",
    "done",
  ],
  "review-fix-blocked": [...implementationLoopImplemented, "validate", "review", "fix", "done"],
  "review-fix-blocked-revision": [
    ...implementationLoopRevisedImplemented,
    "validate",
    "review",
    "fix",
    "done",
  ],
  "review-fix-validation-exhausted": [
    ...implementationLoopImplemented,
    "validate",
    "review",
    "fix",
    "validate",
    "done",
  ],
  "review-fix-validation-exhausted-revision": [
    ...implementationLoopRevisedImplemented,
    "validate",
    "review",
    "fix",
    "validate",
    "done",
  ],
  "review-fix-revision": [
    ...implementationLoopRevisedImplemented,
    "validate",
    "review",
    "fix",
    "validate",
    "review",
    "done",
  ],
} as const satisfies WorkflowRoutes;

/** `validation` is one deterministic linear route with no agent step. */
const validationRoute = [
  "load-project-contracts",
  "plan-validation",
  "run-validation",
  "report-validation",
] as const satisfies WorkflowRoute;

export const workflows = {
  agentCell: agentCellRoutes,
  architectureCharter: architectureCharterRoutes,
  grillItAway: grillItAwayRoute,
  implementationLoop: implementationLoopRoutes,
  orchestrator: orchestratorRoutes,
  projectReview: projectReviewRoute,
  retro: retroRoute,
  takeItAway: takeItAwayRoutes,
  validation: validationRoute,
} as const satisfies Record<CreateFlowsWorkflowId, DeclaredWorkflowRouting>;
