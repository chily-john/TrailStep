import { type Document, state } from "@trailstep/authoring";
import {
  type ArchitectureContextFailure,
  type ArchitectureRef,
  architectureContextIncompleteFailure,
  architectureContextStateMissingFailure,
  type ResolvedArchitectureContext,
} from "../../../shared/architecture-context/architecture-context.js";
import { runGit } from "../git.js";

export const STORY_STATE_KEYS = {
  activePhase: "activePhase",
  activeStory: "activeStory",
  activeStoryContext: "activeStoryContext",
  activeStoryStartCommit: "activeStoryStartCommit",
  attemptsByPhase: "attemptsByPhase",
  completedStories: "completedStories",
  blockedReason: "blockedReason",
  latestExplorationBrief: "latestExplorationBrief",
  latestImplementationSummary: "latestImplementationSummary",
  latestPreflightStatus: "latestPreflightStatus",
  planningCheckpointCount: "planningCheckpointCount",
  strategyReviewCheckpointCount: "strategyReviewCheckpointCount",
  skipNextPlanningCheckpoint: "skipNextPlanningCheckpoint",
  latestRedTestSummary: "latestRedTestSummary",
  latestReviewResult: "latestReviewResult",
  latestStoryRouterState: "latestStoryRouterState",
  latestValidationSummary: "latestValidationSummary",
  architectureContext: "architectureContext",
  architectureRefs: "architectureRefs",
  storyBaseline: "storyBaseline",
  storyContextQueue: "storyContextQueue",
  storyQueue: "storyQueue",
  workflowOptions: "workflowOptions",
  workflowWarnings: "workflowWarnings",
} as const;

export type StoryPhase =
  | "story-router"
  | "story-isolation-preflight"
  | "deterministic-context-preflight"
  | "explore-story"
  | "write-red-tests"
  | "implement-green"
  | "story-doctor"
  | "validate-story"
  | "implement-story"
  | "review-story-implementation"
  | "commit-reviewed-story";

export type BlockedStoryPhase =
  | "explore-story"
  | "write-red-tests"
  | "implement-green"
  | "validate-story";

export type BlockedStoryRouteSourceReason =
  | "failed-exploration"
  | "failed-red-tests"
  | "failed-implementation"
  | "failed-validation";

export type StoryRouterRoute = "blocked" | "retrying" | "doctoring" | "exhausted";

export interface StoryRouterState {
  readonly route: StoryRouterRoute;
  readonly activeStory: Document;
  readonly targetPhase?: StoryPhase;
  readonly reviewRetryCount: number;
  readonly validationRetryCount: number;
  readonly retryLimit?: number;
  readonly blockedPhase?: BlockedStoryPhase;
  readonly blockedReason?: string;
  readonly exhaustedReason?: "review" | "validation";
  readonly latestReview?: {
    readonly score: number;
    readonly summary: string;
    readonly requiredImprovements: readonly string[];
  };
  readonly latestValidation?: {
    readonly summary: string;
    readonly commands: readonly { readonly command: string; readonly result: string }[];
  };
  readonly source: {
    readonly reason: BlockedStoryRouteSourceReason | "failed-review" | "failed-validation";
    readonly blocked?: true;
    readonly code: string;
    readonly metadata?: Record<string, unknown>;
  };
}

export interface StoryPreflightStatus {
  readonly ok: boolean;
  readonly code: string;
  readonly message: string;
  readonly baseline?: string;
}

export interface ActiveStoryStartCommit {
  readonly commit?: string;
  readonly warning?: string;
}

export type StoryRoutedContextPhase =
  | "deterministic-context-preflight"
  | "explore-story"
  | "write-red-tests"
  | "implement-green"
  | "validate-story"
  | "review-story-implementation";

export type StoryPhaseContexts = Partial<Record<StoryRoutedContextPhase, string>>;

export interface StoryReviewGitContext {
  readonly storyStartCommit?: string;
  readonly statusShort?: string;
  readonly changedFiles: readonly string[];
  readonly committedChangedFiles: readonly string[];
  readonly uncommittedChangedFiles: readonly string[];
  readonly committedDiffStat?: string;
  readonly uncommittedDiffStat?: string;
  readonly warnings: readonly string[];
}

export async function recordActiveStoryStartCommit(): Promise<ActiveStoryStartCommit> {
  const existing = await state.get<ActiveStoryStartCommit | null>(
    STORY_STATE_KEYS.activeStoryStartCommit,
  );
  if (existing?.commit || existing?.warning) {
    return existing;
  }

  const cwd = state.cwd;
  if (!cwd) {
    const missingCwd = {
      warning:
        "Workflow cwd is unavailable; the story reviewer cannot verify committed story changes from a durable git baseline.",
    };
    await state.set(STORY_STATE_KEYS.activeStoryStartCommit, missingCwd);
    return missingCwd;
  }

  const result = await runGit(["rev-parse", "HEAD"], cwd);
  if (!result.ok || result.stdout.length === 0) {
    const missingGitBaseline = {
      warning: `Unable to record story start commit with \`git rev-parse HEAD\`: ${result.ok ? "no commit was returned" : result.error}`,
    };
    await state.set(STORY_STATE_KEYS.activeStoryStartCommit, missingGitBaseline);
    return missingGitBaseline;
  }

  const baseline = { commit: result.stdout };
  await state.set(STORY_STATE_KEYS.activeStoryStartCommit, baseline);
  await state.set(STORY_STATE_KEYS.storyBaseline, result.stdout);
  return baseline;
}

export type RequiredArchitectureContext =
  | { readonly ok: true; readonly context: ResolvedArchitectureContext }
  | { readonly ok: false; readonly failure: ArchitectureContextFailure };

/**
 * Reads the context `load-architecture-context` persisted earlier in the run and
 * verifies it covers the refs the current step is about to render. Only `.do()`
 * bodies call this; prompt builders receive the resolved context in their input
 * and never read run state or files.
 *
 * The coverage check makes both persisted keys load-bearing: without it, a step
 * whose ref the loader never resolved throws from the prompt renderer instead of
 * failing with a typed, actionable run failure. Branch-scoped consumers must be
 * given the context explicitly because branch state does not carry the main
 * track's persisted values.
 */
export async function requireArchitectureContext(
  stepId: string,
  refs: readonly ArchitectureRef[] = [],
): Promise<RequiredArchitectureContext> {
  const context = await readArchitectureState<ResolvedArchitectureContext>(
    STORY_STATE_KEYS.architectureContext,
  );
  if (context === undefined) {
    return { ok: false, failure: architectureContextStateMissingFailure(stepId) };
  }

  const declaredRefs = [...new Set(refs)];
  if (declaredRefs.length === 0) {
    return { ok: true, context };
  }

  const loadedRefs =
    (await readArchitectureState<readonly ArchitectureRef[]>(STORY_STATE_KEYS.architectureRefs)) ??
    [];
  const resolvedRefs = new Set(context.refs.map((entry) => entry.ref));
  const missingFromLoad = declaredRefs.filter((ref) => !loadedRefs.includes(ref));
  const missingFromContext = declaredRefs.filter((ref) => !resolvedRefs.has(ref));
  if (missingFromLoad.length > 0 || missingFromContext.length > 0) {
    return {
      ok: false,
      failure: architectureContextIncompleteFailure({
        stepId,
        refs: [...new Set([...missingFromLoad, ...missingFromContext])],
        missingFromLoad,
        missingFromContext,
      }),
    };
  }

  return { ok: true, context };
}

/**
 * A completed-step replay must use the value the original live run persisted,
 * not one a replayed do phase recomputed.
 */
async function readArchitectureState<T>(key: string): Promise<T | undefined> {
  return state.isReplayingCompletedStep ? state.getPersisted<T>(key) : state.get<T>(key);
}

export async function loadStoryPhaseContext(
  phase: StoryRoutedContextPhase,
): Promise<string | undefined> {
  const context = await state.get<string | StoryPhaseContexts | null>(
    STORY_STATE_KEYS.activeStoryContext,
  );
  if (!context) {
    return undefined;
  }

  if (typeof context === "string") {
    return context.length > 0 ? context : undefined;
  }

  const scopedContext = context[phase];
  return scopedContext && scopedContext.length > 0 ? scopedContext : undefined;
}

export async function incrementStoryPhaseAttempt(phase: StoryPhase): Promise<number> {
  const attempts =
    (await state.get<Record<string, number> | null>(STORY_STATE_KEYS.attemptsByPhase)) ?? {};
  const nextAttempt = (attempts[phase] ?? 0) + 1;
  await state.set(STORY_STATE_KEYS.attemptsByPhase, { ...attempts, [phase]: nextAttempt });
  return nextAttempt;
}

export async function resetActiveStoryStartCommit(): Promise<void> {
  await state.set(STORY_STATE_KEYS.activeStoryStartCommit, null);
}

interface ResetStoryLocalStateOptions {
  readonly preserveActiveStoryStartCommit?: boolean;
  readonly preserveLatestStoryRouterState?: boolean;
  readonly preserveStoryBaseline?: boolean;
}

export async function resetStoryLocalState(
  options: ResetStoryLocalStateOptions = {},
): Promise<void> {
  await resetStoryLocalStateFields(options);
}

export async function resetStoryLocalStateForNextStory(): Promise<void> {
  await resetStoryLocalStateFields({
    preserveActiveStoryStartCommit: false,
    preserveLatestStoryRouterState: false,
    preserveStoryBaseline: false,
  });
}

async function resetStoryLocalStateFields(options: ResetStoryLocalStateOptions): Promise<void> {
  await state.set(STORY_STATE_KEYS.attemptsByPhase, {});
  if (!options.preserveStoryBaseline) {
    await state.set(STORY_STATE_KEYS.storyBaseline, null);
  }
  if (!options.preserveActiveStoryStartCommit) {
    await resetActiveStoryStartCommit();
  }
  await state.set(STORY_STATE_KEYS.latestPreflightStatus, null);
  await state.set(STORY_STATE_KEYS.latestExplorationBrief, null);
  await state.set(STORY_STATE_KEYS.latestRedTestSummary, null);
  await state.set(STORY_STATE_KEYS.latestImplementationSummary, null);
  await state.set(STORY_STATE_KEYS.latestValidationSummary, null);
  await state.set(STORY_STATE_KEYS.latestReviewResult, null);
  if (!options.preserveLatestStoryRouterState) {
    await state.set(STORY_STATE_KEYS.latestStoryRouterState, null);
  }
  await state.set(STORY_STATE_KEYS.blockedReason, null);
}

export async function loadStoryReviewGitContext(): Promise<StoryReviewGitContext> {
  const baseline = await state.get<ActiveStoryStartCommit | null>(
    STORY_STATE_KEYS.activeStoryStartCommit,
  );
  const warnings: string[] = [];

  if (baseline?.warning) {
    warnings.push(baseline.warning);
  }

  const cwd = state.cwd;
  if (!cwd) {
    warnings.push(
      "Workflow cwd is unavailable; reviewer must treat committed story-change context as missing.",
    );
    return {
      storyStartCommit: baseline?.commit,
      changedFiles: [],
      committedChangedFiles: [],
      uncommittedChangedFiles: [],
      warnings,
    };
  }

  const status = await runGit(["status", "--short"], cwd);
  if (!status.ok) {
    warnings.push(`Unable to inspect \`git status --short\`: ${status.error}`);
  }

  const uncommittedChangedFilesResult = await runGit(["diff", "--name-only"], cwd);
  if (!uncommittedChangedFilesResult.ok) {
    warnings.push(
      `Unable to inspect uncommitted changed files with \`git diff --name-only\`: ${uncommittedChangedFilesResult.error}`,
    );
  }

  const uncommittedDiffStatResult = await runGit(["diff", "--stat"], cwd);
  if (!uncommittedDiffStatResult.ok) {
    warnings.push(
      `Unable to inspect uncommitted diffstat with \`git diff --stat\`: ${uncommittedDiffStatResult.error}`,
    );
  }

  const storyStartCommit = baseline?.commit;
  let committedChangedFiles: readonly string[] = [];
  let committedDiffStat: string | undefined;
  if (!storyStartCommit) {
    warnings.push(
      "No durable story start commit is recorded; reviewer must not silently review only the current working tree diff.",
    );
  } else {
    const baselineReachable = await runGit(["cat-file", "-e", `${storyStartCommit}^{commit}`], cwd);
    if (!baselineReachable.ok) {
      warnings.push(
        `Recorded story start commit \`${storyStartCommit}\` is invalid or unreachable: ${baselineReachable.error}`,
      );
    } else {
      const committedChangedFilesResult = await runGit(
        ["diff", "--name-only", `${storyStartCommit}..HEAD`],
        cwd,
      );
      if (!committedChangedFilesResult.ok) {
        warnings.push(
          `Unable to inspect committed changed files with \`git diff --name-only ${storyStartCommit}..HEAD\`: ${committedChangedFilesResult.error}`,
        );
      } else {
        committedChangedFiles = splitGitLines(committedChangedFilesResult.stdout);
      }

      const committedDiffStatResult = await runGit(
        ["diff", "--stat", `${storyStartCommit}..HEAD`],
        cwd,
      );
      if (!committedDiffStatResult.ok) {
        warnings.push(
          `Unable to inspect committed diffstat with \`git diff --stat ${storyStartCommit}..HEAD\`: ${committedDiffStatResult.error}`,
        );
      } else {
        committedDiffStat = committedDiffStatResult.stdout;
      }
    }
  }

  const uncommittedTrackedFiles = uncommittedChangedFilesResult.ok
    ? splitGitLines(uncommittedChangedFilesResult.stdout)
    : [];
  const uncommittedStatusFiles = status.ok ? parseStatusChangedFiles(status.stdout) : [];
  const uncommittedChangedFiles = uniqueFiles([
    ...uncommittedTrackedFiles,
    ...uncommittedStatusFiles,
  ]);

  return {
    storyStartCommit,
    statusShort: status.ok ? status.stdout : undefined,
    changedFiles: uniqueFiles([...committedChangedFiles, ...uncommittedChangedFiles]),
    committedChangedFiles,
    uncommittedChangedFiles,
    committedDiffStat,
    uncommittedDiffStat: uncommittedDiffStatResult.ok
      ? uncommittedDiffStatResult.stdout
      : undefined,
    warnings,
  };
}

function splitGitLines(stdout: string): readonly string[] {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function parseStatusChangedFiles(stdout: string): readonly string[] {
  return splitGitLines(stdout).flatMap((line) => {
    const path = line.slice(3).trim();
    if (path.length === 0) {
      return [];
    }

    const renamedPath = path.split(" -> ").at(-1)?.trim();
    return renamedPath ? [renamedPath] : [];
  });
}

function uniqueFiles(files: readonly string[]): readonly string[] {
  return Array.from(new Set(files));
}
