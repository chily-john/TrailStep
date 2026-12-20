import { promptSections, section } from "@trailstep/authoring";
import {
  architectureRefsForStep,
  architectureSection,
  type ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import featureDocFormatFragment from "../../../prompts/feature-doc-format.md?raw";
import methodologyFragment from "../../../prompts/feature-methodology.md?raw";

const fragments = {
  methodology: methodologyFragment.trimEnd(),
  featureDocFormat: featureDocFormatFragment.trimEnd(),
};

const FEATURE_DOC_ARCHITECTURE_REFS = architectureRefsForStep("create-feature-doc");

export interface CreateFeatureDocInput extends Record<string, unknown> {
  readonly conversation: string;
  readonly architectureContext: ResolvedArchitectureContext;
}

export function createFeatureDocPrompt({
  input,
}: {
  readonly input: CreateFeatureDocInput;
}): string {
  return promptSections(
    fragments.methodology,
    fragments.featureDocFormat,
    architectureSection(FEATURE_DOC_ARCHITECTURE_REFS, input.architectureContext),
    section("Conversation / feature request", input.conversation),
    section(
      "Distillation guardrails",
      [
        "Treat the conversation/request as evidence, not as permission to finish a product vision.",
        "Treat the project purpose and non-goals in the architecture rulings above as binding: do not promise work the charter rules out, and do not restate the charter.",
        "Preserve the user's actual must-have outcome, explicit constraints, uncertainty, and explicit non-goals; include implied scope limits only when tied to clear evidence.",
        "Do not invent scope, acceptance criteria, integrations, personas, product decisions, or polish that the user did not ask for.",
        "When a broad request includes brainstorming, ambitions, or adjacent possibilities, keep the confirmed current scope in the must-have/in-scope sections and move nonessential ideas to Optional / Future Ideas.",
        "Use Structured Scope Facts for compact planning metadata copied or derived directly from the conversation; do not let that fact list add new requirements.",
        "If a detail is unknown, record it as an assumption or open question instead of choosing an answer.",
        "A later planning agent may implement the must-have and in-scope sections; optional/future ideas are context only and must not become story scope unless explicitly promoted by the user.",
      ].join("\n"),
    ),
    section(
      "Task",
      "Write `feature-doc.md` following the format above, based on the conversation/request. Make it detailed enough that another agent can plan implementation without reading the original conversation, while preserving scope boundaries and uncertainty. Do not inflate the request into an idealized product spec.",
    ),
  );
}
