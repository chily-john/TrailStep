import type { Document } from "@trailstep/authoring";
import { list, promptSections, section } from "@trailstep/authoring";
import {
  architectureRefsForStep,
  architectureRulesSectionForStep,
  architectureSection,
  type ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import methodologyFragment from "../../../prompts/feature-methodology.md?raw";
import implementationStrategyFormatFragment from "../../../prompts/implementation-strategy-format.md?raw";

const fragments = {
  methodology: methodologyFragment.trimEnd(),
  implementationStrategyFormat: implementationStrategyFormatFragment.trimEnd(),
};

/**
 * The planner cites these same two rulings. Rendering them again is the point:
 * the reviewer must judge the plan against the guarantees and boundaries it
 * claims to respect, not against general good taste.
 */
const REVIEW_ARCHITECTURE_REFS = architectureRefsForStep("review-implementation-strategy");

export interface ReviewImplementationStrategyInput extends Record<string, unknown> {
  readonly featureDoc: Document;
  readonly implementationStrategy: Document;
  readonly attempt: number;
  /** The rulings the planner cited; the reviewer renders the same two. */
  readonly architectureContext: ResolvedArchitectureContext;
}

export function reviewImplementationStrategyPrompt({
  input,
}: {
  readonly input: ReviewImplementationStrategyInput;
}): string {
  const reviewCriteria = list([
    "traceability to the feature doc",
    "sound architecture and integration planning",
    "explicit risk and uncertainty handling",
    "a clear tracer-bullet strategy",
    "hard dependency reasoning without over-constraining",
    "testing and validation strategy",
    "useful slicing guidance for a later story slicer",
    "respect for each Critical product guarantee above: name the guarantee the risky parts of the plan preserve, and flag a plan whose integration strategy would break one",
    "respect for each Named replaceable boundary above: name any boundary the plan crosses or changes, and flag work that quietly moves ownership across one",
    "absence of `<!-- trailstep-story-boundary -->` markers or executable story bodies",
  ]);

  return promptSections(
    fragments.methodology,
    fragments.implementationStrategyFormat,
    architectureSection(REVIEW_ARCHITECTURE_REFS, input.architectureContext),
    architectureRulesSectionForStep("review-implementation-strategy", input.architectureContext),
    section("Feature doc", input.featureDoc.content),
    section("Implementation strategy under review", input.implementationStrategy.content),
    section(
      "Task",
      `Critically review the implementation strategy above against the feature doc, the methodology, and the architecture rulings. Cite the guarantee and boundary headings by name when you judge the plan against them instead of restating their text. Review for:\n\n${reviewCriteria}\n\nReturn the structured review including \`testAudit\`: \`redToGreen\` names the focused command the plan relies on and how its red-then-green observations will be captured, \`callerUsability\` names the caller path the plan creates, and \`vacuousTests\` / \`duplicateImplementations\` list what you found at plan level (empty only when you found none).\n\nDo not edit the strategy. Respond only with the structured review.`,
    ),
  );
}
