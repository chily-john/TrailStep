import type { ContinuationResult } from "@trailstep/authoring";
import {
  type Document,
  fail,
  jsonSchema,
  type StepFactory,
  state,
  step,
} from "@trailstep/authoring";
import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import type { ReviewResult } from "../../../shared/story/story.js";
import { requireArchitectureContext, STORY_STATE_KEYS } from "../../../shared/story/story.js";
import { createOrImproveImplementationStrategyStep } from "../create-or-improve-implementation-strategy/create-or-improve-implementation-strategy.js";
import { sliceImplementationStoriesStep } from "../slice-implementation-stories/slice-implementation-stories.js";
import { humanRevisionReview, isPlanningCheckpointEnabled } from "./step.js";

/**
 * The failed-review retry, routed through the planning checkpoint's owner
 * folder so the strategy loop has exactly one dispatcher.
 *
 * The checkpoint-off path is the pre-dispatcher retry, unchanged: the reviewer
 * re-enters the review, so the reviewer's own refs are what this step verifies,
 * and the planner receives the same review at `attempt + 1`.
 */
export interface RouteFailedReviewInput extends Record<string, unknown> {
  readonly featureDoc: Document;
  readonly implementationStrategy: Document;
  readonly review: ReviewResult;
  readonly attempt: number;
}

interface StrategyReviewCheckpointAnswer extends Record<string, unknown> {
  readonly action: "approve" | "revise" | "abort";
  readonly notes?: string;
}

const STRATEGY_REVIEW_CHECKPOINT_WAIT_ID = "strategy-review-checkpoint";

const strategyReviewCheckpointAnswer = jsonSchema<StrategyReviewCheckpointAnswer>({
  type: "object",
  properties: {
    action: { type: "string", enum: ["approve", "revise", "abort"] },
    notes: { type: "string" },
  },
  required: ["action"],
  additionalProperties: false,
});

export const routeFailedReviewStep: StepFactory<RouteFailedReviewInput, RouteFailedReviewInput> =
  step({ id: "route-failed-review" }).do(
    async ({
      featureDoc,
      implementationStrategy,
      review,
      attempt,
    }): Promise<ContinuationResult> => {
      if (!(await isPlanningCheckpointEnabled())) {
        const architecture = await requireArchitectureContext(
          "review-implementation-strategy",
          architectureRefsForStep("review-implementation-strategy"),
        );
        if (!architecture.ok) {
          return fail(architecture.failure);
        }
        return createOrImproveImplementationStrategyStep({
          featureDoc,
          previousReview: review,
          attempt: attempt + 1,
          architectureContext: architecture.context,
        });
      }

      return strategyReviewCheckpointStep({
        featureDoc,
        implementationStrategy,
        review,
        attempt,
      });
    },
  );

/**
 * The human checkpoint a failed automated review parks on. It is a distinct
 * checkpoint from `planning-checkpoint`: the failed plan is named in the
 * message, `approve` is an explicit human override of the automated review,
 * and `revise` re-enters the planner at attempt 1 because a human entering the
 * loop restarts the automated review budget.
 */
const strategyReviewCheckpointStep: StepFactory<RouteFailedReviewInput, RouteFailedReviewInput> =
  step({ id: "strategy-review-checkpoint" })
    .wait(async (context) => {
      const input = context.input as RouteFailedReviewInput;
      const waitId = await nextStrategyReviewCheckpointWaitId();
      const requiredImprovements =
        input.review.requiredImprovements.length === 0
          ? "- (the reviewer named no specific improvement)"
          : input.review.requiredImprovements.map((improvement) => `- ${improvement}`).join("\n");
      return {
        id: waitId,
        kind: "input",
        message: [
          `The automated review rejected implementation-strategy.md with score ${input.review.score}/5: ${input.review.summary}`,
          "Required improvements:",
          requiredImprovements,
          `This review attempt was ${input.attempt}.`,
          'Answer with {"action":"revise","notes":"..."} to return the plan to the planner. A human revision restarts the automated review budget at attempt 1.',
          'Answer with {"action":"approve","notes":"..."} to accept the strategy despite the failed automated review and slice it as-is. This is a human override of the reviewer.',
          'Answer with {"action":"abort","notes":"..."} to stop the workflow.',
        ].join("\n"),
        output: strategyReviewCheckpointAnswer,
      };
    })
    .do(async (context, input): Promise<ContinuationResult> => {
      const answer = readStrategyReviewCheckpointAnswer(context.waits);

      if (!answer) {
        return fail({
          code: "strategy_review_checkpoint_missing_answer",
          message: "Strategy review checkpoint resumed without a recorded human answer.",
        });
      }

      if (answer.action === "abort") {
        return fail({
          code: "strategy_review_checkpoint_aborted",
          message: answer.notes?.trim() || "Human aborted at the strategy review checkpoint.",
          details: { implementationStrategyPath: input.implementationStrategy.path },
        });
      }

      if (answer.action === "revise") {
        // A human entering the loop restarts the automated review budget: the
        // planner is prompted at attempt 1 with the human's notes as the review.
        const architecture = await requireArchitectureContext(
          "review-implementation-strategy",
          architectureRefsForStep("create-or-improve-implementation-strategy"),
        );
        if (!architecture.ok) {
          return fail(architecture.failure);
        }
        return createOrImproveImplementationStrategyStep({
          featureDoc: input.featureDoc,
          previousReview: humanRevisionReview(answer.notes),
          attempt: 1,
          architectureContext: architecture.context,
        });
      }

      // `approve` is a human override of the failed automated review: the
      // strategy is sliced as-is, so the slicer's own ref pair is verified here
      // just like the review step's pass path.
      const architecture = await requireArchitectureContext(
        "review-implementation-strategy",
        architectureRefsForStep("slice-implementation-stories"),
      );
      if (!architecture.ok) {
        return fail(architecture.failure);
      }
      return sliceImplementationStoriesStep({
        featureDoc: input.featureDoc,
        implementationStrategy: input.implementationStrategy,
        architectureContext: architecture.context,
      });
    });

/**
 * The checkpoint gets its own durable counter so its ids cannot collide with
 * `planning-checkpoint` / `planning-checkpoint-N` in the same run.
 */
async function nextStrategyReviewCheckpointWaitId(): Promise<string> {
  const previousCount =
    (await state.get<number | null>(STORY_STATE_KEYS.strategyReviewCheckpointCount)) ?? 0;
  const nextCount = previousCount + 1;
  await state.set(STORY_STATE_KEYS.strategyReviewCheckpointCount, nextCount);
  return strategyReviewCheckpointWaitId(nextCount);
}

function strategyReviewCheckpointWaitId(count: number): string {
  return count === 1
    ? STRATEGY_REVIEW_CHECKPOINT_WAIT_ID
    : `${STRATEGY_REVIEW_CHECKPOINT_WAIT_ID}-${count}`;
}

/**
 * Reads this step occurrence's answer: the highest-numbered checkpoint id it
 * actually recorded. The global counter cannot pick the id here, because replay
 * of an earlier occurrence sees the counter at its latest value; within one
 * occurrence the only wait output is its own. A stale answer cannot satisfy a
 * later checkpoint, because every occurrence gets a fresh id.
 */
function readStrategyReviewCheckpointAnswer(
  waits: Readonly<Record<string, unknown>>,
): StrategyReviewCheckpointAnswer | undefined {
  let selected:
    | { readonly count: number; readonly answer: StrategyReviewCheckpointAnswer }
    | undefined;
  for (const [waitId, value] of Object.entries(waits)) {
    const count = strategyReviewCheckpointWaitCount(waitId);
    if (count === undefined || !isStrategyReviewCheckpointAnswer(value)) {
      continue;
    }
    if (selected === undefined || count > selected.count) {
      selected = { count, answer: value };
    }
  }
  return selected?.answer;
}

/** `strategy-review-checkpoint` is count 1, `strategy-review-checkpoint-N` is N. */
function strategyReviewCheckpointWaitCount(waitId: string): number | undefined {
  if (waitId === STRATEGY_REVIEW_CHECKPOINT_WAIT_ID) {
    return 1;
  }
  const prefix = `${STRATEGY_REVIEW_CHECKPOINT_WAIT_ID}-`;
  if (!waitId.startsWith(prefix)) {
    return undefined;
  }
  const suffix = waitId.slice(prefix.length);
  return /^[1-9][0-9]*$/.test(suffix) ? Number(suffix) : undefined;
}

function isStrategyReviewCheckpointAnswer(value: unknown): value is StrategyReviewCheckpointAnswer {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const action = (value as { readonly action?: unknown }).action;
  return action === "approve" || action === "revise" || action === "abort";
}
