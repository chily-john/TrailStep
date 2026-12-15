import { type Document, jsonSchema, promptSections, section } from "@trailstep/authoring";
import { architectureRulesSectionForStep } from "../../../../shared/architecture-context/architecture-context.js";
import type {
  ExploreStoryOutput,
  ImplementGreenOutput,
  WriteRedTestsOutput,
} from "../../../shared/shared.js";
import { storyViewForImplementer } from "../../../shared/story/story.js";

interface ImplementGreenValidationCommand extends Record<string, unknown> {
  readonly command: string;
  readonly result: string;
}

export interface ImplementGreenInput extends Record<string, unknown> {
  readonly currentStory: Document;
  readonly explorationBrief?: ExploreStoryOutput;
  readonly redTestSummary?: WriteRedTestsOutput;
  readonly attempt: number;
  readonly implementationContext?: string;
  readonly previousReviewSummary?: string;
  readonly requiredImprovements?: readonly string[];
  readonly failedValidationSummary?: string;
  readonly failedValidationCommands?: readonly ImplementGreenValidationCommand[];
}

export const implementGreenOutput = jsonSchema<ImplementGreenOutput>({
  type: "object",
  properties: {
    blocked: { type: "boolean" },
    blockedReason: { type: "string" },
    summary: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
  },
  required: ["blocked", "summary", "changedFiles"],
  additionalProperties: false,
});

export function implementGreenPrompt({ input }: { readonly input: ImplementGreenInput }): string {
  const validationCommandEvidence = (input.failedValidationCommands ?? [])
    .map(({ command, result }) => `- ${command}: ${result}`)
    .join("\n");

  return promptSections(
    section(
      "Role",
      "You are the green implementer. Make the smallest production change that satisfies the focused red test; do not broaden scope.",
    ),
    section(
      "Active story implementation view",
      storyViewForImplementer(input.currentStory.content),
    ),
    section("Implementation context", input.implementationContext),
    section("Exploration summary", input.explorationBrief?.summary ?? "Not provided."),
    section("Red-test summary", input.redTestSummary?.summary ?? "Not provided."),
    section("Red evidence", input.redTestSummary?.redEvidence ?? "Not provided."),
    architectureRulesSectionForStep("implement-green"),
    input.previousReviewSummary
      ? section(
          "Previous review summary",
          `${input.previousReviewSummary}\n\nRequired improvements:\n${(input.requiredImprovements ?? []).map((item) => `- ${item}`).join("\n") || "- None"}`,
        )
      : "",
    input.failedValidationSummary
      ? section(
          "Previous validation failure",
          `${input.failedValidationSummary}\n\nCommand evidence:\n${validationCommandEvidence || "- Not provided."}`,
        )
      : "",
    section(
      "Task",
      [
        "Implement the smallest production-code slice needed to make the focused behavioral red test pass.",
        "Run the focused test and report the exact command plus the observed result.",
        "Do not edit the red test to fit the implementation. If the red test asserted the wrong behavior, stop and report that instead of weakening the test.",
        "A command that ran zero tests is not a pass; rerun without the filter or name the file that exercises the behavior.",
        "Preserve the red test and avoid broad refactoring until the focused behavior is green.",
        "Before adding a second implementation of any rule, name the existing home (path resolution, config writing, terminal state, attempt accounting, schema versioning, run identity) and reuse or extend it; if you add a second one anyway, name it and the reason in the summary.",
        "Keep the caller's path one call. If making the test pass would force callers to assemble or sequence helpers, change the seam instead of documenting the sequence.",
        "Do not write new unrelated stories, broad polish, or accumulated-diff cleanup.",
        "When this prompt includes a previous validation failure, treat that failure as the primary task: fix the root cause and rerun the failing command when feasible before returning.",
        "Do not claim the story is complete if focused validation is still red; either keep fixing it or set `blocked: true` with a concrete reason.",
        "If implementation is unsafe or ambiguous, set `blocked: true` and explain why.",
        "NOTE: If you experience a timeout (e.g., 96000ms) during this step, explicitly state in your response whether the timeout occurred during code generation, test execution, or file reading, so the source can be located. Do not assume it is in the create-flows steps themselves unless your evidence shows that.",
      ].join("\n"),
    ),
  );
}
