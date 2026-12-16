import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { createFeatureDocPrompt } from "../../feature-implementation/steps/bootstrap/create-feature-doc/prompt.js";
import { reviewStoryImplementationPrompt } from "../../feature-implementation/steps/review/review-story-implementation/prompt.js";
import { implementGreenPrompt } from "../../feature-implementation/steps/story/implement-green/prompt.js";
import { storyDoctorPrompt } from "../../feature-implementation/steps/story/story-doctor/prompt.js";
import { writeRedTestsPrompt } from "../../feature-implementation/steps/story/write-red-tests/prompt.js";
import { createOrImproveImplementationStrategyPrompt } from "../../feature-implementation/steps/strategy/create-or-improve-implementation-strategy/prompt.js";
import { reviewImplementationStrategyPrompt } from "../../feature-implementation/steps/strategy/review-implementation-strategy/prompt.js";
import { sliceImplementationStoriesPrompt } from "../../feature-implementation/steps/strategy/slice-implementation-stories/prompt.js";
import type { ArchitectureRef, ResolvedArchitectureContext } from "./architecture-context.types.js";
import { declaresArchitectureRules } from "./architecture-rules.js";
import {
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP,
  type FeatureImplementationArchitectureStepId,
} from "./feature-implementation-refs.js";
import { resolveArchitectureContext } from "./resolve.js";

async function acceptedCharter(): Promise<string> {
  return readFile(new URL("./fixtures/accepted/architecture/charter.md", import.meta.url), "utf8");
}

async function acceptedContext(
  declaresMechanicalRules = true,
): Promise<ResolvedArchitectureContext> {
  const resolved = resolveArchitectureContext({
    refs: FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
    files: { "charter.md": await acceptedCharter() },
    stepId: "feature-implementation",
    declaresMechanicalRules,
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

const story = {
  path: "story-001.md",
  content: [
    "### Story 001: Active widget story",
    "",
    "#### Goal",
    "Build the widget exporter core.",
    "",
    "#### Acceptance Criteria",
    "- Exports widgets through the public API.",
  ].join("\n"),
};

const featureDoc = {
  path: "feature-doc.md",
  content: "# Feature Doc\n\nShip the widget exporter.",
};
const implementationStrategy = {
  path: "implementation-strategy.md",
  content: "# Implementation Strategy\n\nSlice the exporter.",
};
const gitContext = {
  changedFiles: [],
  committedChangedFiles: [],
  uncommittedChangedFiles: [],
  warnings: [],
};

/**
 * One entry per declared step id, so adding a step to the ref map without
 * deciding how its prompt is exercised is a type error rather than a silent
 * gap in coverage.
 */
type PromptCase =
  | {
      readonly kind: "prompt";
      readonly build: (architectureContext: ResolvedArchitectureContext) => string;
    }
  | { readonly kind: "no-prompt" };

const PROMPT_CASES: Record<FeatureImplementationArchitectureStepId, PromptCase> = {
  "create-feature-doc": {
    kind: "prompt",
    build: (architectureContext) =>
      createFeatureDocPrompt({
        input: { conversation: "We want a widget exporter.", architectureContext },
      }),
  },
  "create-or-improve-implementation-strategy": {
    kind: "prompt",
    build: (architectureContext) =>
      createOrImproveImplementationStrategyPrompt({
        input: { featureDoc, attempt: 1, architectureContext },
      }),
  },
  "review-implementation-strategy": {
    kind: "prompt",
    build: (architectureContext) =>
      reviewImplementationStrategyPrompt({
        input: { featureDoc, implementationStrategy, attempt: 1, architectureContext },
      }),
  },
  "slice-implementation-stories": {
    kind: "prompt",
    build: (architectureContext) =>
      sliceImplementationStoriesPrompt({
        input: { featureDoc, implementationStrategy, architectureContext },
      }),
  },
  "write-red-tests": {
    kind: "prompt",
    build: (architectureContext) =>
      writeRedTestsPrompt({ input: { currentStory: story, attempt: 1, architectureContext } }),
  },
  "review-story-implementation": {
    kind: "prompt",
    build: (architectureContext) =>
      reviewStoryImplementationPrompt({
        input: { currentStory: story, attempt: 1, gitContext, architectureContext },
      }),
  },
  "implement-green": {
    kind: "prompt",
    build: (architectureContext) =>
      implementGreenPrompt({ input: { currentStory: story, attempt: 1, architectureContext } }),
  },
  "story-doctor": {
    kind: "prompt",
    build: () =>
      storyDoctorPrompt({
        input: {
          currentStory: story,
          failedValidationSummary: "Focused validation failed.",
          failedValidationCommands: [],
          validationRetryCount: 2,
          retryLimit: 3,
        },
      }),
  },
  "validate-story": { kind: "no-prompt" },
  "story-router": { kind: "no-prompt" },
  "commit-reviewed-story": { kind: "no-prompt" },
  "open-pull-request": { kind: "no-prompt" },
};

/** A rendered ref starts with its provenance heading, e.g. `### Product purpose (architecture/charter.md)`. */
function provenanceLine(ref: ResolvedArchitectureContext["refs"][number]): string {
  return `### ${ref.heading} (architecture/${ref.sourcePath})`;
}

function promptFor(
  stepId: FeatureImplementationArchitectureStepId,
  context: ResolvedArchitectureContext,
): string | undefined {
  const promptCase = PROMPT_CASES[stepId];
  return promptCase.kind === "prompt" ? promptCase.build(context) : undefined;
}

describe("feature-implementation architecture refs", () => {
  it("unions every step's declared refs exactly once", () => {
    const declared = Object.values(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP).flat();

    expect(new Set(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS).size).toBe(
      FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS.length,
    );
    expect(new Set(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS)).toEqual(new Set(declared));
  });

  it("covers every declared step in the prompt registry", () => {
    expect(new Set(Object.keys(PROMPT_CASES))).toEqual(
      new Set(Object.keys(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP)),
    );
  });

  it("resolves every declared ref from the accepted fixture", async () => {
    const context = await acceptedContext();

    expect(context.refs.map((entry) => entry.ref)).toEqual([
      ...FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
    ]);
  });

  it("renders each declared ruling in the step prompt that declares it", async () => {
    const context = await acceptedContext();

    for (const [stepId, refs] of Object.entries(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP)) {
      const prompt = promptFor(stepId as FeatureImplementationArchitectureStepId, context);
      if (prompt === undefined) {
        expect(refs, `${stepId} has no prompt, so it must not declare refs`).toEqual([]);
        continue;
      }

      for (const ref of refs) {
        const resolved = context.refs.find((entry) => entry.ref === ref);
        expect(
          resolved,
          `${stepId} declares ${ref}, which the accepted fixture must resolve`,
        ).toBeDefined();
        if (resolved === undefined) {
          continue;
        }
        expect(prompt, `${stepId} must render ${ref}`).toContain(provenanceLine(resolved));
        expect(prompt, `${stepId} must render the ${ref} ruling text`).toContain(
          resolved.content.trim(),
        );
      }
    }
  });

  it("renders no ruling a step did not declare", async () => {
    const context = await acceptedContext();

    for (const [stepId, declared] of Object.entries(
      FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP,
    )) {
      const prompt = promptFor(stepId as FeatureImplementationArchitectureStepId, context);
      if (prompt === undefined) {
        continue;
      }
      const refs: readonly ArchitectureRef[] = declared;

      for (const resolved of context.refs) {
        if (refs.includes(resolved.ref)) {
          continue;
        }
        expect(prompt, `${stepId} must not render undeclared ${resolved.ref}`).not.toContain(
          provenanceLine(resolved),
        );
        expect(prompt).not.toContain(resolved.content.trim());
      }
    }
  });

  it("renders exactly one block per declared ref, so a loaded ref that is never rendered fails", async () => {
    const context = await acceptedContext();

    for (const [stepId, refs] of Object.entries(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP)) {
      const prompt = promptFor(stepId as FeatureImplementationArchitectureStepId, context);
      if (prompt === undefined) {
        continue;
      }

      const renderedHeadings = prompt.match(/^### .+ \(architecture\/[^)]+\)$/gmu) ?? [];
      expect(new Set(renderedHeadings).size, `${stepId} rendered headings`).toBe(
        new Set(refs).size,
      );
      if (refs.length === 0) {
        expect(prompt).not.toContain("## Project architecture");
      } else {
        expect(prompt).toContain("## Project architecture");
      }
    }
  });
});

/** The steps W2 declares as planning, reviewing or implementing module boundaries. */
const MECHANICAL_RULES_STEPS: ReadonlySet<FeatureImplementationArchitectureStepId> = new Set([
  "create-or-improve-implementation-strategy",
  "review-implementation-strategy",
  "write-red-tests",
  "implement-green",
]);

const MECHANICAL_RULES_HEADING = "## Architecture gate (mechanical rules)";

function mechanicalRuleSections(prompt: string): string[] {
  return prompt.match(/^## Architecture gate \(mechanical rules\)$/gmu) ?? [];
}

describe("feature-implementation mechanical architecture rules", () => {
  it("declares the section only for the planner, reviewer and implementer steps", () => {
    for (const stepId of Object.keys(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP)) {
      const id = stepId as FeatureImplementationArchitectureStepId;
      expect(declaresArchitectureRules(id), `${stepId} declaration`).toBe(
        MECHANICAL_RULES_STEPS.has(id),
      );
    }
  });

  it("renders the section exactly once in every declaring prompt when the target declares it", async () => {
    const context = await acceptedContext();

    for (const stepId of MECHANICAL_RULES_STEPS) {
      const prompt = promptFor(stepId, context);
      expect(prompt, `${stepId} must render a prompt`).toBeDefined();
      if (prompt === undefined) {
        continue;
      }
      expect(mechanicalRuleSections(prompt), `${stepId} section count`).toHaveLength(1);
      expect(prompt).toContain("pnpm arch:check --changed");
      expect(prompt).toContain("Normative source:");
    }
  });

  it("injects no mechanical rules into a target project that declares none", async () => {
    const context = await acceptedContext(false);

    for (const stepId of MECHANICAL_RULES_STEPS) {
      const prompt = promptFor(stepId, context);
      expect(prompt, `${stepId} must render a prompt`).toBeDefined();
      expect(mechanicalRuleSections(prompt ?? ""), `${stepId} section count`).toHaveLength(0);
      expect(prompt ?? "").not.toContain("pnpm arch:check --changed");
    }
  });

  it("keeps the section out of every prompt that does not declare it", async () => {
    const context = await acceptedContext();

    for (const stepId of Object.keys(FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP)) {
      const id = stepId as FeatureImplementationArchitectureStepId;
      if (MECHANICAL_RULES_STEPS.has(id)) {
        continue;
      }
      const prompt = promptFor(id, context);
      if (prompt === undefined) {
        continue;
      }
      expect(prompt, `${stepId} must not render the section`).not.toContain(
        MECHANICAL_RULES_HEADING,
      );
    }
  });
});
