import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  architectureRefsForStep,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { createOrImproveImplementationStrategyPrompt } from "./prompt.js";

const strategyRelevantSections = [
  "charter#product-purpose",
  ...architectureRefsForStep("create-or-improve-implementation-strategy"),
] as const;

async function strategyPrompt(): Promise<string> {
  const architectureRoot = new URL(
    "../../../../shared/architecture-context/fixtures/accepted/architecture/",
    import.meta.url,
  );
  const charter = await readFile(new URL("charter.md", architectureRoot), "utf8");
  const resolved = resolveArchitectureContext({
    refs: [...strategyRelevantSections],
    files: { "charter.md": charter },
    stepId: "create-or-improve-implementation-strategy",
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }

  return createOrImproveImplementationStrategyPrompt({
    input: {
      featureDoc: {
        path: "feature-doc.md",
        content: "# Feature Doc\n\nShip the widget exporter.",
      },
      attempt: 1,
      architectureContext: resolved.context,
    },
  });
}

describe("createOrImproveImplementationStrategyPrompt", () => {
  it("injects the two declared charter sections with their provenance", async () => {
    const prompt = await strategyPrompt();

    expect(prompt).toContain("## Project architecture");
    expect(prompt).toContain("### Critical product guarantees (architecture/charter.md)");
    expect(prompt).toContain("Run continuity is a disk read");
    expect(prompt).toContain("### Named replaceable boundaries (architecture/charter.md)");
    expect(prompt).toContain("### @trailstep/core public namespace");
    expect(prompt).toContain("### Run store and durable artifacts");
  });

  it("keeps an undeclared charter section out of the prompt", async () => {
    const prompt = await strategyPrompt();

    expect(prompt).not.toContain("### Product purpose (architecture/charter.md)");
    expect(prompt).not.toContain("purpose section is present so a test can prove");
    expect(prompt).not.toContain("No hosted or multi-tenant service");
    expect(prompt).not.toContain("### Important non-goals (architecture/charter.md)");
  });

  it("treats the injected Project architecture block as normative guidance", async () => {
    const prompt = await strategyPrompt();

    expect(prompt).toContain("architecture/README.md");
    expect(prompt).toContain("normative");
    expect(prompt).toContain("If this prompt does not contain a `## Project architecture` section");
    expect(prompt).toContain("CLAUDE.md");
    expect(prompt).toContain("AGENTS.md");
    expect(prompt).toContain("ADRs");
  });
});
