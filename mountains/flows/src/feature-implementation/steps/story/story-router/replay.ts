import type { ContinuationResult, Document } from "@trailstep/authoring";
import { fail, state } from "@trailstep/authoring";

import { architectureRefsForStep } from "../../../../shared/architecture-context/architecture-context.js";
import { MAX_STORY_VALIDATION_ATTEMPTS } from "../../../../shared/shared.js";
import type {
  ExploreStoryOutput,
  ImplementGreenOutput,
  ValidateStoryOutput,
  WriteRedTestsOutput,
} from "../../../shared/shared.js";
import {
  incrementStoryPhaseAttempt,
  loadStoryPhaseContext,
  type ReviewResult,
  requireArchitectureContext,
  STORY_STATE_KEYS,
  type StoryRouterState,
} from "../../../shared/story/story.js";
import { implementGreenStep } from "../implement-green/implement-green.js";
import { storyDoctorStep } from "../story-doctor/story-doctor.js";
import { validateStoryStep } from "../validate-story/validate-story.js";
import { writeRedTestsStep } from "../write-red-tests/write-red-tests.js";
import type { RetryRouteSourceReason } from "./router.types.js";
import {
  formatExhaustedRetryRouteFailure,
  hasReviewMetadata,
  hasValidationMetadata,
  inconsistentRetryState,
  isNonNegativeInteger,
  isPositiveInteger,
  retryStateMismatch,
  routerStateEvidenceMatchesLatest,
  storiesMatch,
} from "./state.js";

/**
 * A blocked story route is recoverable: a retry that re-executes the failed
 * router resumes at the blocked phase as a fresh step occurrence
 * instead of replaying the terminal blocked failure. Clearing the blocked
 * route before dispatching the phase means the re-entered phase is not mistaken
 * for a completed-step replay and its agent (or deterministic check) runs again.
 */
export async function resumeBlockedStoryRoute(
  currentStory?: Document,
): Promise<ContinuationResult | null> {
  const routerState = await state.get<StoryRouterState | null>(
    STORY_STATE_KEYS.latestStoryRouterState,
  );
  if (routerState?.route !== "blocked") {
    return null;
  }

  const activeStory =
    (await state.get<Document | null>(STORY_STATE_KEYS.activeStory)) ?? currentStory;
  if (!activeStory) {
    return fail({
      code: "story_router_no_active_story",
      message:
        "Cannot resume blocked story routing because durable router state exists but no active story is available.",
      details: { routerState },
    });
  }

  if (!storiesMatch(routerState.activeStory, activeStory)) {
    return fail({
      code: "story_router_blocked_state_mismatch",
      message:
        "Cannot resume blocked story routing because durable router state does not match the active story.",
      details: { storyPath: activeStory.path, routerState },
    });
  }

  const blockedPhase = routerState.blockedPhase ?? "validate-story";
  await state.set(STORY_STATE_KEYS.activeStory, activeStory);
  await state.set(STORY_STATE_KEYS.latestStoryRouterState, null);
  await state.set(STORY_STATE_KEYS.blockedReason, null);

  const explorationBrief =
    (await state.get<ExploreStoryOutput | null>(STORY_STATE_KEYS.latestExplorationBrief)) ??
    undefined;
  const redTestSummary =
    (await state.get<WriteRedTestsOutput | null>(STORY_STATE_KEYS.latestRedTestSummary)) ??
    undefined;
  const implementationSummary =
    (await state.get<ImplementGreenOutput | null>(STORY_STATE_KEYS.latestImplementationSummary)) ??
    undefined;
  const persistedReview =
    (await state.get<ReviewResult | null>(STORY_STATE_KEYS.latestReviewResult)) ?? undefined;
  const persistedValidation =
    (await state.get<ValidateStoryOutput | null>(STORY_STATE_KEYS.latestValidationSummary)) ??
    undefined;
  const latestReview = routerState.latestReview ?? persistedReview;
  const latestValidation = routerState.latestValidation ?? persistedValidation;

  if (blockedPhase === "write-red-tests") {
    const architecture = await requireArchitectureContext(
      "story-router",
      architectureRefsForStep("write-red-tests"),
    );
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    await state.set(STORY_STATE_KEYS.activePhase, "write-red-tests");
    const attempt = await incrementStoryPhaseAttempt("write-red-tests");
    return writeRedTestsStep({
      currentStory: activeStory,
      explorationBrief,
      attempt,
      implementationContext: await loadStoryPhaseContext("write-red-tests"),
      architectureContext: architecture.context,
    });
  }

  if (blockedPhase === "implement-green") {
    const architecture = await requireArchitectureContext("implement-green");
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    await state.set(STORY_STATE_KEYS.activePhase, "implement-green");
    const attempt = await incrementStoryPhaseAttempt("implement-green");
    return implementGreenStep({
      currentStory: activeStory,
      explorationBrief,
      redTestSummary,
      attempt,
      previousReviewSummary: latestReview?.summary,
      requiredImprovements: latestReview?.requiredImprovements,
      failedValidationSummary: latestValidation?.summary,
      failedValidationCommands: latestValidation?.commands,
      implementationContext: await loadStoryPhaseContext("implement-green"),
      architectureContext: architecture.context,
    });
  }

  await state.set(STORY_STATE_KEYS.activePhase, "validate-story");
  const attempt = await incrementStoryPhaseAttempt("validate-story");
  return validateStoryStep({
    currentStory: activeStory,
    explorationBrief,
    redTestSummary,
    implementationSummary,
    attempt,
  });
}

export async function replayPersistedRetryRoute(
  reason: RetryRouteSourceReason,
  currentStory?: Document,
  previousActivePhase?: string | null,
): Promise<ContinuationResult | null> {
  const routerState = state.isReplayingCompletedStep
    ? await state.getPersisted<Partial<StoryRouterState> | null>(
        STORY_STATE_KEYS.latestStoryRouterState,
      )
    : await state.get<Partial<StoryRouterState> | null>(STORY_STATE_KEYS.latestStoryRouterState);
  if (!routerState || !isPersistedRetryRoute(routerState.route)) {
    return null;
  }

  if (routerState.source?.reason !== reason) {
    return null;
  }

  const activeStory =
    (await state.get<Document | null>(STORY_STATE_KEYS.activeStory)) ?? currentStory;
  if (!activeStory) {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because no active story is available.",
      { routerState },
    );
  }

  if (!routerState.activeStory) {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because the durable router state is missing its active story.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (!storiesMatch(routerState.activeStory, activeStory)) {
    return retryStateMismatch(routerState, activeStory);
  }

  const shapeFailure = validatePersistedRetryRouteShape(routerState, reason, activeStory);
  if (shapeFailure) {
    return shapeFailure;
  }

  if (routerState.route === "exhausted") {
    return fail(formatExhaustedRetryRouteFailure(routerState, activeStory));
  }

  if (
    !state.isReplayingCompletedStep &&
    routerState.route !== "doctoring" &&
    routerState.targetPhase !== previousActivePhase &&
    previousActivePhase !== "story-router"
  ) {
    return null;
  }

  if (!(await persistedRetryEvidenceMatches(reason, routerState))) {
    return null;
  }

  if (routerState.route === "retrying") {
    const architecture = await requireArchitectureContext("implement-green");
    if (!architecture.ok) {
      return fail(architecture.failure);
    }
    await state.set(STORY_STATE_KEYS.activeStory, activeStory);
    await state.set(STORY_STATE_KEYS.activePhase, "implement-green");
    const attempt = await incrementStoryPhaseAttempt("implement-green");
    return implementGreenStep({
      currentStory: activeStory,
      explorationBrief: (await state.get(STORY_STATE_KEYS.latestExplorationBrief)) ?? undefined,
      redTestSummary: (await state.get(STORY_STATE_KEYS.latestRedTestSummary)) ?? undefined,
      attempt,
      previousReviewSummary:
        reason === "failed-review" ? routerState.latestReview?.summary : undefined,
      requiredImprovements:
        reason === "failed-review" ? routerState.latestReview?.requiredImprovements : undefined,
      failedValidationSummary:
        reason === "failed-validation" ? routerState.latestValidation?.summary : undefined,
      failedValidationCommands:
        reason === "failed-validation" ? routerState.latestValidation?.commands : undefined,
      implementationContext: await loadStoryPhaseContext("implement-green"),
      architectureContext: architecture.context,
    });
  }

  if (routerState.route === "doctoring") {
    await state.set(STORY_STATE_KEYS.activeStory, activeStory);
    await state.set(STORY_STATE_KEYS.activePhase, "story-doctor");
    await incrementStoryPhaseAttempt("story-doctor");
    return storyDoctorStep({
      currentStory: activeStory,
      explorationBrief: (await state.get(STORY_STATE_KEYS.latestExplorationBrief)) ?? undefined,
      redTestSummary: (await state.get(STORY_STATE_KEYS.latestRedTestSummary)) ?? undefined,
      implementationSummary:
        (await state.get(STORY_STATE_KEYS.latestImplementationSummary)) ?? undefined,
      failedValidationSummary: routerState.latestValidation?.summary ?? "",
      failedValidationCommands: routerState.latestValidation?.commands ?? [],
      validationRetryCount: routerState.validationRetryCount ?? 0,
      retryLimit: routerState.retryLimit ?? MAX_STORY_VALIDATION_ATTEMPTS,
    });
  }

  return inconsistentRetryState(
    "Cannot replay persisted story retry route with an unknown route.",
    {
      storyPath: activeStory.path,
      routerState,
    },
  );
}

function isPersistedRetryRoute(
  route: unknown,
): route is Extract<StoryRouterState["route"], "retrying" | "doctoring" | "exhausted"> {
  return route === "retrying" || route === "doctoring" || route === "exhausted";
}

function validatePersistedRetryRouteShape(
  routerState: Partial<StoryRouterState>,
  reason: RetryRouteSourceReason,
  activeStory: Document,
): ContinuationResult | null {
  if (typeof routerState.source?.code !== "string" || routerState.source.code.length === 0) {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because the durable router state is missing its source code.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (!isNonNegativeInteger(routerState.reviewRetryCount)) {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because the review retry count is missing or invalid.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (!isNonNegativeInteger(routerState.validationRetryCount)) {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because the validation retry count is missing or invalid.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (!isPositiveInteger(routerState.retryLimit)) {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because the retry limit is missing or invalid.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (routerState.route === "retrying" && routerState.targetPhase !== "implement-green") {
    return inconsistentRetryState(
      "Cannot replay persisted story retry route because retrying routes must target implement-green.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (routerState.route === "doctoring" && routerState.targetPhase !== "story-doctor") {
    return inconsistentRetryState(
      "Cannot replay persisted story doctor route because doctoring routes must target story-doctor.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (reason === "failed-review" && !hasReviewMetadata(routerState.latestReview)) {
    return inconsistentRetryState(
      "Cannot replay persisted story review retry route because latest review evidence is missing or invalid.",
      { storyPath: activeStory.path, routerState },
    );
  }

  if (reason === "failed-validation" && !hasValidationMetadata(routerState.latestValidation)) {
    return inconsistentRetryState(
      "Cannot replay persisted story validation retry route because latest validation evidence is missing or invalid.",
      { storyPath: activeStory.path, routerState },
    );
  }

  return null;
}

async function persistedRetryEvidenceMatches(
  reason: RetryRouteSourceReason,
  routerState: Partial<StoryRouterState>,
): Promise<boolean> {
  if (routerState.source?.reason !== reason) {
    return false;
  }

  if (state.isReplayingCompletedStep) {
    return true;
  }

  return routerStateEvidenceMatchesLatest(routerState);
}
