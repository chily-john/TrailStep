import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  architectureRefsForStep,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { reviewImplementationStrategyPrompt } from "./prompt.js";

async function acceptedArchitectureContext(): Promise<ResolvedArchitectureContext> {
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
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

const featureDoc = { path: "feature-doc.md", content: "# Feature Doc\n\nShip the exporter." };
const implementationStrategy = {
  path: "implementation-strategy.md",
  content: "# Implementation Strategy\n\nSlice the exporter.",
};

describe("reviewImplementationStrategyPrompt", () => {
  it("renders the planner's two rulings with their provenance", async () => {
    const prompt = reviewImplementationStrategyPrompt({
      input: {
        featureDoc,
        implementationStrategy,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(prompt).toContain("## Project architecture");
    expect(prompt).toContain("### Critical product guarantees (architecture/charter.md)");
    expect(prompt).toContain("### Named replaceable boundaries (architecture/charter.md)");
  });

  it("names both rulings in the review instructions instead of only pasting them", async () => {
    const prompt = reviewImplementationStrategyPrompt({
      input: {
        featureDoc,
        implementationStrategy,
        attempt: 1,
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(prompt).toContain("respect for each Critical product guarantee above");
    expect(prompt).toContain("respect for each Named replaceable boundary above");
    expect(prompt).toContain("Cite the guarantee and boundary headings by name");
    expect(prompt).not.toContain("respect for each Product purpose above");
    expect(prompt).not.toContain("respect for each Important non-goals above");
  });
});
