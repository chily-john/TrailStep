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

async function strategyContext(declaresMechanicalRules = true) {
  const architectureRoot = new URL(
    "../../../../shared/architecture-context/fixtures/accepted/architecture/",
    import.meta.url,
  );
  const charter = await readFile(new URL("charter.md", architectureRoot), "utf8");
  const resolved = resolveArchitectureContext({
    refs: [...strategyRelevantSections],
    files: { "charter.md": charter },
    stepId: "create-or-improve-implementation-strategy",
    declaresMechanicalRules,
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

async function strategyPrompt(declaresMechanicalRules = true): Promise<string> {
  return createOrImproveImplementationStrategyPrompt({
    input: {
      featureDoc: {
        path: "feature-doc.md",
        content: "# Feature Doc\n\nShip the widget exporter.",
      },
      attempt: 1,
      architectureContext: await strategyContext(declaresMechanicalRules),
    },
  });
}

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

describe("createOrImproveImplementationStrategyPrompt", () => {
  it("renders the declared architecture sections with provenance and excludes undeclared rulings", async () => {
    const prompt = await strategyPrompt();

    expect(prompt).toContain("## Project architecture");
    expect(prompt).toContain("### Critical product guarantees (architecture/charter.md)");
    expect(prompt).toContain("### Named replaceable boundaries (architecture/charter.md)");
    expect(prompt).toContain("Run continuity is a disk read");
    expect(prompt).toContain("### Run store and durable artifacts");

    expect(prompt).not.toContain("### Product purpose (architecture/charter.md)");
    expect(prompt).not.toContain("### Important non-goals (architecture/charter.md)");
  });

  it("injects mechanical rules only when the target architecture declares them", async () => {
    const declared = await strategyPrompt(true);
    const undeclared = await strategyPrompt(false);

    expect(section(declared, "Architecture gate (mechanical rules)")).toBeDefined();
    expect(declared).toContain("pnpm arch:check --changed");
    expect(section(undeclared, "Architecture gate (mechanical rules)")).toBeUndefined();
    expect(undeclared).not.toContain("pnpm arch:check");
  });

  it("includes the feature doc and creation guidance on the first attempt", async () => {
    const prompt = createOrImproveImplementationStrategyPrompt({
      input: {
        featureDoc: { path: "feature-doc.md", content: "FEATURE_DOC_TOKEN" },
        attempt: 1,
        architectureContext: await strategyContext(),
      },
    });

    expect(section(prompt, "Feature doc")).toContain("FEATURE_DOC_TOKEN");
    expect(section(prompt, "Task")).toContain("implementation-strategy.md");
    expect(section(prompt, "Task")).not.toContain("improvement attempt");
    expect(prompt).toContain("## Project architecture");
  });

  it("renders the previous review score, summary, and required improvements on retry", async () => {
    const prompt = createOrImproveImplementationStrategyPrompt({
      input: {
        featureDoc: { path: "feature-doc.md", content: "Ship the exporter." },
        attempt: 2,
        architectureContext: await strategyContext(),
        previousReview: {
          score: 3,
          summary: "PLAN_SUMMARY_TOKEN",
          methodologyRatings: {
            tdd: 3,
            verticalSlicing: 3,
            tracerBullet: 3,
            dependencies: 3,
            architecture: 3,
          },
          requiredImprovements: ["IMPROVEMENT_TOKEN"],
          testAudit: {
            redToGreen: "red-green",
            callerUsability: "caller",
            vacuousTests: [],
            duplicateImplementations: [],
          },
        },
      },
    });

    const task = section(prompt, "Task") ?? "";
    expect(task).toContain("attempt 2");
    expect(task).toContain("3/5");
    expect(task).toContain("PLAN_SUMMARY_TOKEN");
    expect(task).toContain("IMPROVEMENT_TOKEN");
  });

  it("pins the project-architecture fallback contract (wording pin: architecture/README.md and convention files are the contract fallback sources)", async () => {
    const prompt = await strategyPrompt();

    expect(prompt).toContain("architecture/README.md");
    expect(prompt).toContain("CLAUDE.md");
    expect(prompt).toContain("AGENTS.md");
    expect(prompt).toContain("ADRs");
  });
});
