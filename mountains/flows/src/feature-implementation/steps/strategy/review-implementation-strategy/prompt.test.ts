import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  architectureRefsForStep,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { reviewImplementationStrategyPrompt } from "./prompt.js";

async function acceptedArchitectureContext(
  declaresMechanicalRules = true,
): Promise<ResolvedArchitectureContext> {
  const charter = await readFile(
    new URL(
      "../../../../shared/architecture-context/fixtures/accepted/architecture/charter.md",
      import.meta.url,
    ),
    "utf8",
  );
  const resolved = resolveArchitectureContext({
    refs: architectureRefsForStep("review-implementation-strategy"),
    files: { "charter.md": charter },
    stepId: "review-implementation-strategy",
    declaresMechanicalRules,
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

const featureDoc = { path: "feature-doc.md", content: "# Feature Doc\n\nFEATURE_DOC_TOKEN" };
const implementationStrategy = {
  path: "implementation-strategy.md",
  content: "# Implementation Strategy\n\nSTRATEGY_TOKEN",
};

function section(prompt: string, heading: string): string | undefined {
  const entries = [...prompt.matchAll(/^## (?!#)(.+)$/gmu)];
  const index = entries.findIndex((match) => match[1]?.trim() === heading);
  if (index === -1) {
    return undefined;
  }
  const match = entries[index];
  const start = (match?.index ?? 0) + (match?.[0].length ?? 0);
  const next = entries[index + 1];
  return prompt.slice(start, next?.index ?? prompt.length).trim();
}

describe("reviewImplementationStrategyPrompt", () => {
  it("renders the planner's two rulings, the inputs, and the review task", async () => {
    const prompt = reviewImplementationStrategyPrompt({
      input: {
        featureDoc,
        implementationStrategy,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(section(prompt, "Project architecture")).toContain(
      "### Critical product guarantees (architecture/charter.md)",
    );
    expect(section(prompt, "Project architecture")).toContain(
      "### Named replaceable boundaries (architecture/charter.md)",
    );
    expect(section(prompt, "Feature doc")).toContain("FEATURE_DOC_TOKEN");
    expect(section(prompt, "Implementation strategy under review")).toContain("STRATEGY_TOKEN");
    expect(section(prompt, "Task")).toBeDefined();
  });

  it("injects mechanical rules only when the target architecture declares them", async () => {
    const declared = reviewImplementationStrategyPrompt({
      input: {
        featureDoc,
        implementationStrategy,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(true),
      },
    });
    const undeclared = reviewImplementationStrategyPrompt({
      input: {
        featureDoc,
        implementationStrategy,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(false),
      },
    });

    expect(section(declared, "Architecture gate (mechanical rules)")).toBeDefined();
    expect(section(undeclared, "Architecture gate (mechanical rules)")).toBeUndefined();
  });

  it("keeps the review criteria aligned with the injected ruling headings", async () => {
    const prompt = reviewImplementationStrategyPrompt({
      input: {
        featureDoc,
        implementationStrategy,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    const task = section(prompt, "Task") ?? "";
    expect(task).toContain("respect for each Critical product guarantee above");
    expect(task).toContain("respect for each Named replaceable boundary above");
    expect(task).not.toContain("respect for each Product purpose above");
    expect(task).not.toContain("respect for each Important non-goals above");
    // Wording pin (contract): testAudit keys and the story-boundary marker are schema/marker contract.
    expect(task).toContain("redToGreen");
    expect(task).toContain("callerUsability");
    expect(task).toContain("vacuousTests");
    expect(task).toContain("duplicateImplementations");
    expect(task).toContain("<!-- trailstep-story-boundary -->");
  });
});
