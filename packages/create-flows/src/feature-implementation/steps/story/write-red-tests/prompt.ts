import { type Document, jsonSchema, promptSections, section } from "@trailstep/authoring";
import {
  architectureRefsForStep,
  architectureRulesSectionForStep,
  architectureSection,
  type ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import type { ExploreStoryOutput, WriteRedTestsOutput } from "../../../shared/shared.js";
import { storyViewForTestWriter } from "../../../shared/story/story.js";

const RED_TEST_ARCHITECTURE_REFS = architectureRefsForStep("write-red-tests");

export interface WriteRedTestsInput extends Record<string, unknown> {
  readonly currentStory: Document;
  readonly explorationBrief?: ExploreStoryOutput;
  readonly attempt: number;
  readonly implementationContext?: string;
  readonly architectureContext: ResolvedArchitectureContext;
}

export const writeRedTestsOutput = jsonSchema<WriteRedTestsOutput>({
  type: "object",
  properties: {
    blocked: { type: "boolean" },
    blockedReason: { type: "string" },
    summary: { type: "string" },
    redEvidence: {
      type: "string",
      description:
        "The exact focused command, the assertion that failed, the observed failure text, and the production module the test reaches.",
    },
    changedFiles: { type: "array", items: { type: "string" } },
  },
  required: ["blocked", "summary", "redEvidence", "changedFiles"],
  additionalProperties: false,
});

export function writeRedTestsPrompt({ input }: { readonly input: WriteRedTestsInput }): string {
  return promptSections(
    section(
      "Role",
      "You are the red-test writer. Create focused behavioral failing tests; do not implement production behavior or review the story.",
    ),
    section("Active story test view", storyViewForTestWriter(input.currentStory.content)),
    section("Implementation context", input.implementationContext),
    section("Exploration summary", input.explorationBrief?.summary ?? "Not provided."),
    section(
      "Exploration test seams",
      input.explorationBrief?.testSeams?.map((item) => `- ${item}`).join("\n") ?? "Not provided.",
    ),
    architectureSection(RED_TEST_ARCHITECTURE_REFS, input.architectureContext),
    architectureRulesSectionForStep("write-red-tests"),
    section(
      "Task",
      [
        "Write or update the focused behavioral red test for only this active story.",
        "Every test must contain the assertion that would fail if the behavior regressed. No assertion-free bodies, no `expect(true).toBe(true)` or equivalents, and no test whose only assertion is on a value the test's own stub configured.",
        "Where the story depends on determinism or durability, assert the expectation named in the architecture ruling above instead of inventing a weaker one.",
        "The test must fail for the intended product/integration behavior before green implementation.",
        "Run the exact focused command and capture three things: the command, the assertion that failed, and the observed failure text — plus the production module the test reaches. Put all of it in `redEvidence`. A command that ran zero tests (filter matched nothing, file skipped, suite skipped) is not red evidence.",
        "Do not implement production code except the absolute minimum needed to compile the red test harness.",
        "Do not include unrelated stories, green implementation work, or review scoring.",
        "If a safe red test cannot be written, set `blocked: true` and explain why.",
        "NOTE: If you experience a timeout (e.g., 96000ms) during this step, explicitly state in your response whether the timeout occurred during test writing, file inspection, or provider interaction, so the source can be located. The timeout is likely a provider-level agent timeout, not a create-flows step issue, unless evidence shows otherwise.",
      ].join("\n"),
    ),
  );
}
