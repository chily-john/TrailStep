import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import {
  architectureRefsForStep,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { createFeatureDocPrompt } from "./prompt.js";

async function acceptedArchitectureContext(): Promise<ResolvedArchitectureContext> {
  const charter = await readFile(
    new URL(
      "../../../../shared/architecture-context/fixtures/accepted/architecture/charter.md",
      import.meta.url,
    ),
    "utf8",
  );
  const resolved = resolveArchitectureContext({
    refs: architectureRefsForStep("create-feature-doc"),
    files: { "charter.md": charter },
    stepId: "create-feature-doc",
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

const sectionContent = (document: string, heading: string): string => {
  const marker = `## ${heading}`;
  const start = document.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);

  const contentStart = start + marker.length;
  const nextHeading = document.indexOf("\n## ", contentStart);
  return document.slice(contentStart, nextHeading === -1 ? undefined : nextHeading).trim();
};

describe("createFeatureDocPrompt", () => {
  it("renders the methodology, format contract, architecture rulings, conversation and task sections in order", async () => {
    const conversation = await readFile(
      new URL("./fixtures/broad-request-conversation.md", import.meta.url),
      "utf8",
    );
    const prompt = createFeatureDocPrompt({
      input: { conversation, architectureContext: await acceptedArchitectureContext() },
    });

    const headings = [...prompt.matchAll(/^## (?!#)(.+)$/gmu)].map((match) => match[1]?.trim());
    expect(headings).toEqual(
      expect.arrayContaining([
        "Project architecture",
        "Conversation / feature request",
        "Distillation guardrails",
        "Task",
      ]),
    );
    const projectIndex = prompt.indexOf("## Project architecture");
    const conversationIndex = prompt.indexOf("## Conversation / feature request");
    const taskIndex = prompt.indexOf("## Task");
    expect(projectIndex).toBeLessThan(conversationIndex);
    expect(conversationIndex).toBeLessThan(taskIndex);

    expect(prompt).toContain("### Product purpose (architecture/charter.md)");
    expect(prompt).toContain("### Important non-goals (architecture/charter.md)");
    expect(prompt).toContain(conversation.trim());
    expect(prompt).toContain("feature-doc.md");
  });

  it("does not render architecture rulings the step did not declare", async () => {
    const prompt = createFeatureDocPrompt({
      input: {
        conversation: "We want a widget exporter.",
        architectureContext: await acceptedArchitectureContext(),
      },
    });

    expect(prompt).not.toContain("### Critical product guarantees (architecture/charter.md)");
    expect(prompt).not.toContain("### Named replaceable boundaries (architecture/charter.md)");
  });

  it("declares the required feature-doc output headings in its format contract", async () => {
    const format = await readFile(
      new URL("../../../prompts/feature-doc-format.md", import.meta.url),
      "utf8",
    );

    const headings = [...format.matchAll(/^## (?!#)(.+)$/gmu)].map((match) => match[1]?.trim());
    expect(headings).toEqual([
      "Must-Have Outcome",
      "Users / Jobs / Pain",
      "In-Scope Proposed Behavior",
      "Explicit Non-Goals",
      "Examples and Acceptance Criteria",
      "Edge Cases and Failure Modes",
      "Affected Areas and Integration Points",
      "Testing Expectations",
      "Documentation / Migration / Rollout Notes",
      "Assumptions and Open Questions",
      "Conversation Context Worth Preserving",
      "Optional / Future Ideas",
      "Structured Scope Facts",
    ]);
  });

  it("keeps the recorded feature-doc fixture within the format's scope boundaries", async () => {
    const featureDoc = await readFile(
      new URL("./fixtures/broad-request-feature-doc.md", import.meta.url),
      "utf8",
    );

    const mustHave = sectionContent(featureDoc, "Must-Have Outcome");
    const nonGoals = sectionContent(featureDoc, "Explicit Non-Goals");
    const openQuestions = sectionContent(featureDoc, "Assumptions and Open Questions");
    const preservedContext = sectionContent(featureDoc, "Conversation Context Worth Preserving");
    const optionalFuture = sectionContent(featureDoc, "Optional / Future Ideas");
    const structuredScope = sectionContent(featureDoc, "Structured Scope Facts");

    expect(mustHave).toContain("existing weekly summary table as a CSV");
    expect(mustHave).not.toMatch(/AI insight|scheduled|data warehouse|richer charts/i);
    expect(nonGoals).toContain("Do not build a full analytics product");
    expect(openQuestions).toContain("Should CSV include hidden columns?");
    expect(preservedContext).toContain("stay small");
    expect(optionalFuture).toContain("AI insight summaries");
    expect(optionalFuture).toContain("Syncing reports to a data warehouse");
    expect(structuredScope).toContain("Actor: admins");
    expect(structuredScope).toContain("Surface: existing dashboard weekly summary table");
    expect(structuredScope).toContain("Open decision: hidden columns in CSV");
    expect(structuredScope).not.toMatch(/AI insight summaries|richer charts/);
  });
});
