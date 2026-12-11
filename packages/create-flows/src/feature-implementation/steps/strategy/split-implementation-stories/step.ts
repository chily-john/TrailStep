import type { ContinuationResult } from "@trailstep/authoring";
import { type Document, document, fail, state, step } from "@trailstep/authoring";
import {
  STORY_BOUNDARY,
  STORY_CONTEXT_END,
  STORY_CONTEXT_START,
} from "../../../../shared/shared.js";
import {
  resetStoryLocalState,
  STORY_STATE_KEYS,
  type StoryPhaseContexts,
  type StoryRoutedContextPhase,
} from "../../../shared/story/story.js";
import { storyRouterStep } from "../../story/story-router/story-router.js";
import {
  planningCheckpointStep,
  shouldPauseForPlanningCheckpoint,
} from "../planning-checkpoint/planning-checkpoint.js";
import {
  type ParsedStoryContextBlock,
  parseStoryContextBlocks,
  selectStoryContext,
} from "./story-context.js";

export interface SplitImplementationStoriesInput extends Record<string, unknown> {
  readonly implementationDoc: Document;
  readonly featureDoc?: Document;
}

export const splitImplementationStoriesStep = step({ id: "split-implementation-stories" }).do(
  async ({
    featureDoc,
    implementationDoc,
  }: SplitImplementationStoriesInput): Promise<ContinuationResult> => {
    const contextStartCount = countStandaloneMarkerLines(
      implementationDoc.content,
      STORY_CONTEXT_START,
    );
    const contextEndCount = countStandaloneMarkerLines(
      implementationDoc.content,
      STORY_CONTEXT_END,
    );

    if (contextStartCount !== contextEndCount) {
      return fail({
        code: "unbalanced_story_context",
        message: `Found ${contextStartCount} \`${STORY_CONTEXT_START}\` marker(s) and ${contextEndCount} \`${STORY_CONTEXT_END}\` marker(s) in implementation-doc.md. Context blocks must be balanced.`,
        details: { implementationDocPath: implementationDoc.path },
      });
    }

    const contextMatches = Array.from(implementationDoc.content.matchAll(storyContextPattern()));
    if (contextMatches.length !== contextStartCount) {
      return fail({
        code: "invalid_story_context_order",
        message: `Every \`${STORY_CONTEXT_START}\` marker in implementation-doc.md must be followed by a matching \`${STORY_CONTEXT_END}\` marker.`,
        details: { implementationDocPath: implementationDoc.path },
      });
    }

    const parsedContextBlocks = parseStoryContextBlocks(
      contextMatches.map(([, context]) => context ?? ""),
    );
    const contentWithoutContextBlocks = implementationDoc.content.replace(
      storyContextPattern(),
      "",
    );

    const chunks = contentWithoutContextBlocks
      .split(STORY_BOUNDARY)
      .slice(1) // drop overview-only text before the first boundary
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.length > 0);
    const storyContexts = chunks.map((chunk) =>
      buildStoryPhaseContexts(parsedContextBlocks, chunk),
    );

    if (chunks.length === 0) {
      return fail({
        code: "no_stories_found",
        message: `No \`${STORY_BOUNDARY}\`-delimited stories found in implementation-doc.md.`,
        details: { implementationDocPath: implementationDoc.path },
      });
    }

    const storyDocs: Document[] = [];
    for (const chunk of chunks) {
      storyDocs.push(await document(chunk));
    }

    // storyDocs.length === chunks.length, already guarded above to be > 0.
    const [firstStory, ...remaining] = storyDocs as [Document, ...Document[]];
    const [firstStoryContext = {}, ...remainingStoryContexts] = storyContexts;
    await state.set(STORY_STATE_KEYS.storyQueue, remaining);
    await state.set(STORY_STATE_KEYS.storyContextQueue, remainingStoryContexts);
    await state.set(STORY_STATE_KEYS.completedStories, []);
    await state.set(STORY_STATE_KEYS.activeStory, firstStory);
    await state.set(STORY_STATE_KEYS.activeStoryContext, firstStoryContext);
    await state.set(STORY_STATE_KEYS.activePhase, "story-router");
    await resetStoryLocalState({
      preserveActiveStoryStartCommit: true,
      preserveLatestStoryRouterState: true,
      preserveStoryBaseline: true,
    });

    if (featureDoc && (await shouldPauseForPlanningCheckpoint())) {
      return planningCheckpointStep({ featureDoc, implementationDoc });
    }

    return storyRouterStep({ reason: "start-story", currentStory: firstStory });
  },
);

function buildStoryPhaseContexts(
  blocks: readonly ParsedStoryContextBlock[],
  storyContent: string,
): StoryPhaseContexts {
  const phases: readonly StoryRoutedContextPhase[] = [
    "deterministic-context-preflight",
    "explore-story",
    "write-red-tests",
    "implement-green",
    "validate-story",
    "review-story-implementation",
  ];
  return Object.fromEntries(
    phases.map((phase) => [
      phase,
      selectStoryContext({
        blocks,
        storyContent,
        audience: phase === "review-story-implementation" ? "reviewer" : "implementer",
        phase,
      }),
    ]),
  ) as StoryPhaseContexts;
}

function countStandaloneMarkerLines(value: string, marker: string): number {
  return Array.from(value.matchAll(standaloneMarkerLinePattern(marker))).length;
}

function standaloneMarkerLinePattern(marker: string): RegExp {
  return new RegExp(`^[ \\t]*${escapeRegExp(marker)}[ \\t]*$`, "gm");
}

function storyContextPattern(): RegExp {
  return new RegExp(
    `^[ \\t]*${escapeRegExp(STORY_CONTEXT_START)}[ \\t]*\\r?\\n([\\s\\S]*?)^[ \\t]*${escapeRegExp(STORY_CONTEXT_END)}[ \\t]*$`,
    "gm",
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
