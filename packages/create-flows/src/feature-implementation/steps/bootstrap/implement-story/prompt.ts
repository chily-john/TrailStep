import { type Document, jsonSchema, list, promptSections, section } from "@trailstep/authoring";
import {
  architectureRefsForStep,
  architectureRulesSectionForStep,
  architectureSection,
  type ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import type { ReviewResult } from "../../../shared/story/review-schema.js";
import { storyViewForImplementer } from "../../../shared/story/story-view.js";

const IMPLEMENT_STORY_ARCHITECTURE_REFS = architectureRefsForStep("implement-story");

export interface ImplementStoryInput extends Record<string, unknown> {
  readonly currentStory: Document;
  readonly attempt: number;
  readonly previousStoryReview?: ReviewResult;
  readonly architectureContext: ResolvedArchitectureContext;
}

export interface ImplementStoryOutput extends Record<string, unknown> {
  readonly blocked: boolean;
  readonly blockedReason?: string;
  readonly summary: string;
}

export const implementStoryOutput = jsonSchema<ImplementStoryOutput>({
  type: "object",
  properties: {
    blocked: { type: "boolean" },
    blockedReason: { type: "string" },
    summary: {
      type: "string",
      description: "Files changed, commands run, and their results.",
    },
  },
  required: ["blocked", "summary"],
  additionalProperties: false,
});

export function implementStoryPrompt({ input }: { readonly input: ImplementStoryInput }): string {
  const taskBody =
    input.previousStoryReview === undefined
      ? "Implement this story."
      : promptSections(
          `This is retry attempt ${input.attempt} for this story. A previous review scored the implementation ${input.previousStoryReview.score}/5: ${input.previousStoryReview.summary}`,
          `Required improvements to address, without discarding what already works:\n\n${list(input.previousStoryReview.requiredImprovements)}`,
        );

  return promptSections(
    section(
      "Role",
      "You are the story implementer. This legacy prompt should stay scoped to the active story only.",
    ),
    section("Story implementation view", storyViewForImplementer(input.currentStory.content)),
    architectureSection(IMPLEMENT_STORY_ARCHITECTURE_REFS, input.architectureContext),
    architectureRulesSectionForStep("implement-story"),
    section(
      "Task",
      `${taskBody}\n\nWrite focused behavioral tests first when needed, make the smallest production change, and run focused validation when feasible. Keep the change inside the named replaceable boundaries above and preserve the determinism/durability expectations it names. Set \`blocked: true\` with a clear \`blockedReason\` instead of guessing or pretending the story is complete. Otherwise set \`blocked: false\` and use \`summary\` to report files changed, commands run, and concise results.`,
    ),
  );
}
