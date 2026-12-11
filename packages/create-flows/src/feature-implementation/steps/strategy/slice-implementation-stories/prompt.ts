import type { Document } from "@trailstep/authoring";
import { promptSections, section } from "@trailstep/authoring";
import {
  architectureRefsForStep,
  architectureSection,
  type ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import methodologyFragment from "../../../prompts/feature-methodology.md?raw";
import implementationDocFormatFragment from "../../../prompts/implementation-doc-format.md?raw";

const fragments = {
  methodology: methodologyFragment.trimEnd(),
  implementationDocFormat: implementationDocFormatFragment.trimEnd(),
};

const SLICE_ARCHITECTURE_REFS = architectureRefsForStep("slice-implementation-stories");

export interface SliceImplementationStoriesInput extends Record<string, unknown> {
  readonly featureDoc: Document;
  readonly implementationStrategy: Document;
  readonly architectureContext: ResolvedArchitectureContext;
}

export function sliceImplementationStoriesPrompt({
  input,
}: {
  readonly input: SliceImplementationStoriesInput;
}): string {
  return promptSections(
    fragments.methodology,
    fragments.implementationDocFormat,
    architectureSection(SLICE_ARCHITECTURE_REFS, input.architectureContext),
    section("Feature doc", input.featureDoc.content),
    section("Reviewed implementation strategy", input.implementationStrategy.content),
    section(
      "Task",
      "Generate only the implementation-ready story document to be mechanically split for execution. Consume the feature doc and reviewed strategy, but do not copy broad architecture/risk planning into overview prose that implementers will not see. Use `<!-- trailstep-story-boundary -->` only to delimit story bodies. Keep each story self-contained for its implementer; put genuinely shared implementer-only phase context in balanced `<context>` blocks with metadata. Place story seams only inside the named replaceable boundaries above: a seam that moves ownership across one needs its own story and an explicit reason. Keep a seam open for later replacement only where the credible near-term axes of variation above justify it. Do not add a separate strategy section, reviewer notes, or non-story planning artifact content.",
    ),
  );
}
