import { Document } from "@trailstep/authoring";
import { describe, expect, it } from "vitest";
import {
  baseDecision,
  baseProposal,
} from "../../../../test/fixtures/architecture-charter/fixtures.js";
import { fixtureInventory } from "../../../../test/fixtures/architecture-charter/inventory-fixtures.js";
import { buildInitialCoverage } from "../../shared/coverage.js";
import type { ArchitectureProposal, ArchitectureReviewResult } from "../../shared/schemas.js";
import type { ReviewStepInput } from "../../shared/step-io.types.js";
import { reviewPrompt } from "./prompt.js";

function reviewInput(overrides: Partial<ReviewStepInput> = {}): ReviewStepInput {
  const proposal: ArchitectureProposal = baseProposal();
  return {
    entryPoint: "initial",
    mode: "greenfield",
    projectName: "Task Log",
    context: "A durable task log for a small team.",
    transcript: "User: A durable task log.\nArchitect: What must survive a restart?",
    observations: [],
    blockingQuestions: [],
    proposal,
    artifacts: {
      charter: new Document(
        "# Proposed charter\n\nDurable tasks.",
        "steps/0003/render/document-1.md",
      ),
      openQuestions: new Document(
        "# Proposed questions\n\nNone.",
        "steps/0003/render/document-2.md",
      ),
      decisions: [
        {
          id: "ARCH-001",
          document: new Document(
            "# ARCH-001: Keep durable state behind a store\n\nDecision text.",
            "steps/0003/render/document-3.md",
          ),
        },
      ],
    },
    idLedger: {
      usedDecisionIds: ["ARCH-001"],
      retiredDecisionIds: [],
      usedQuestionIds: [],
      retiredQuestionIds: [],
    },
    resolvedBlockingIds: [],
    nextFollowUpNumber: 1,
    draftAttempt: 2,
    reviewCycle: 1,
    ...overrides,
  };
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

function headings(prompt: string): string[] {
  return [...prompt.matchAll(/^## (?!#)(.+)$/gmu)].map((match) => match[1]?.trim() ?? "");
}

describe("architecture review prompt", () => {
  it("renders the required sections in order and maps run context inputs", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    for (const heading of [
      "Role",
      "Independence and read-only behavior",
      "Run context",
      "Initial context",
      "Raw discovery transcript",
      "Structured observations and evidence",
      "Structured proposal",
      "Rendered proposal artifacts",
      "Open blocking questions",
      "What to review",
      "Coverage and rule-authority checks",
      "Deterministic pass rule and finding severity",
      "Verification of prior findings",
      "Output",
    ]) {
      expect(headings(prompt), `heading ${heading}`).toContain(heading);
    }

    const runContext = section(prompt, "Run context") ?? "";
    expect(runContext).toContain("Mode: greenfield");
    expect(runContext).toContain("Project: Task Log");
    expect(runContext).toContain("Review cycle: 1");
    expect(runContext).toContain("Draft attempt within this cycle: 2 of 3");
    expect(section(prompt, "Initial context")).toContain("A durable task log for a small team.");
    expect(section(prompt, "Raw discovery transcript")).toContain("User: A durable task log.");
    expect(section(prompt, "Structured observations and evidence")).toContain(
      "No repository observations were recorded.",
    );
    expect(section(prompt, "Open blocking questions")).toContain(
      "No unresolved blocking questions",
    );
  });

  it("includes the structured proposal as the source of truth and renders artifact content and paths", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    expect(section(prompt, "Structured proposal")).toContain(
      JSON.stringify(baseProposal(), null, 2),
    );
    const artifacts = section(prompt, "Rendered proposal artifacts") ?? "";
    expect(artifacts).toContain("Path: steps/0003/render/document-1.md");
    expect(artifacts).toContain("Durable tasks.");
    expect(artifacts).toContain("Path: steps/0003/render/document-2.md");
    expect(artifacts).toContain("Path: steps/0003/render/document-3.md");
    expect(artifacts).toContain("Decision text.");
    expect(artifacts).toContain("Proposed decision ARCH-001");
  });

  it("carries the independence and read-only contract (wording pins: independent responsibility, read-only target, no product-tradeoff approval)", () => {
    const prompt = reviewPrompt({ input: reviewInput({ mode: "brownfield" }) });
    const independence = section(prompt, "Independence and read-only behavior") ?? "";

    expect(independence).toContain("fresh invocation with a separate responsibility");
    expect(independence).toContain("do not edit it");
    expect(independence).toContain("Do not approve product tradeoffs");
    expect(independence).toContain("inspect the target project read-only");
    expect(independence).toContain("Never edit, create, delete, move, or commit files");
  });

  it("omits conditional sections that were not supplied", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    for (const heading of [
      "Interactive discovery decision",
      "Reconnaissance evidence and candidate questions",
      "Research ledger",
      "Human confirmations of inference-based resolutions",
      "Coverage ledger and manifest vocabulary",
      "Previous review(s)",
      "Previous proposal (as reviewed last round)",
      "Consistency re-prompt",
    ]) {
      expect(headings(prompt), `absent ${heading}`).not.toContain(heading);
    }
  });

  it("renders the consistency re-prompt only with the previous empty rejection", () => {
    const previousEmptyReview: ArchitectureReviewResult = {
      passed: false,
      summary: "No concrete finding was provided.",
      requiredImprovements: [],
      verification: [],
    };
    const prompt = reviewPrompt({
      input: reviewInput({ consistencyRetried: true, previousEmptyReview }),
    });

    const consistency = section(prompt, "Consistency re-prompt") ?? "";
    expect(consistency).toBeDefined();
    expect(consistency).toContain("No concrete finding was provided.");
    expect(consistency).toContain("zero requiredImprovements");
    expect(prompt).toContain(JSON.stringify(previousEmptyReview, null, 2));
  });

  it("carries prior reviews and the previous proposal only when supplied", () => {
    const previousReview: ArchitectureReviewResult = {
      passed: false,
      summary: "Recovery has no owner.",
      requiredImprovements: [
        {
          severity: "blocking",
          category: "poor-ownership",
          location: "charter.boundaries[0]",
          finding: "Recovery has no owner.",
          requiredChange: "Name the recovery owner.",
        },
      ],
      verification: [],
    };
    const previousProposal = {
      ...baseProposal(),
      charter: {
        ...baseProposal().charter,
        purpose: "The previous proposal purpose.",
      },
    };

    const withoutPrior = reviewPrompt({ input: reviewInput() });
    expect(headings(withoutPrior)).not.toContain("Previous review(s)");
    expect(headings(withoutPrior)).not.toContain("Previous proposal (as reviewed last round)");

    const withPrior = reviewPrompt({
      input: reviewInput({
        previousProposal,
        priorReviews: [{ draftAttempt: 1, review: previousReview }],
      }),
    });

    expect(section(withPrior, "Previous review(s)")).toContain(
      JSON.stringify([{ draftAttempt: 1, review: previousReview }], null, 2),
    );
    expect(section(withPrior, "Previous proposal (as reviewed last round)")).toContain(
      JSON.stringify(previousProposal, null, 2),
    );
    const verificationSection = section(withPrior, "Verification of prior findings") ?? "";
    expect(verificationSection).toContain("exactly one verification entry");
    expect(verificationSection).toContain("addressed");
    expect(verificationSection).toContain("not-addressed");
    expect(verificationSection).toContain("regressed");
  });

  it("includes deterministic discovery, recon, research, and confirmation inputs when supplied", () => {
    const prompt = reviewPrompt({
      input: reviewInput({
        mode: "brownfield",
        discoveryDecision: { route: "run", reason: "Human-only questions remain." },
        recon: {
          observations: [
            {
              claim: "The CLI writes before acknowledging.",
              evidence: [{ path: "src/cli.ts", locator: "runTask", note: "observed write" }],
            },
          ],
          questions: [],
          futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
        },
        compiledResearch: {
          resolutions: [],
          contradictions: [],
          unresolvedQuestions: [],
          confirmationQuestions: [],
          discoveryDecision: { route: "run", reason: "Human-only questions remain." },
        },
        confirmedInferences: [],
        observations: [
          {
            claim: "The CLI writes before acknowledging.",
            evidence: [{ path: "src/cli.ts", locator: "runTask", note: "observed write" }],
          },
        ],
      }),
    });

    expect(section(prompt, "Interactive discovery decision")).toContain(
      "Route: run. Reason: Human-only questions remain.",
    );
    const recon = section(prompt, "Reconnaissance evidence and candidate questions") ?? "";
    expect(recon).toContain("The CLI writes before acknowledging.");
    expect(recon).toContain('"path": "src/cli.ts"');
    expect(recon).toContain('"locator": "runTask"');
    expect(section(prompt, "Research ledger")).toBeDefined();
    expect(section(prompt, "Human confirmations of inference-based resolutions")).toContain(
      "No inference-based resolution was presented or confirmed.",
    );
  });

  it("renders the coverage ledger, manifest vocabulary, and required coverage checks", () => {
    const inventory = fixtureInventory();
    const coverage = buildInitialCoverage(inventory, {
      inventoryRef: ".trailstep/arch/architecture-inventory.json",
    });
    const prompt = reviewPrompt({
      input: reviewInput({ mode: "brownfield", inventory, coverage }),
    });

    const ledger = section(prompt, "Coverage ledger and manifest vocabulary") ?? "";
    expect(ledger).toBeDefined();
    expect(ledger).toContain(JSON.stringify(coverage, null, 2));
    expect(ledger).toContain("Rule ids:");
    expect(ledger).toContain("Manifest groups:");
    expect(ledger).toContain("evidence");

    const checks = section(prompt, "Coverage and rule-authority checks") ?? "";
    expect(checks).toBeDefined();
    expect(checks).toContain("ruleRefs");
    expect(checks).toContain("manifestGroups");
    expect(checks).toContain("coverage-gap");
    expect(section(prompt, "What to review")).toContain("Rule duplication");
  });

  it("pins the review output contract vocabulary (wording pins: category enum, severity enum, pass rule, required fields)", () => {
    const prompt = reviewPrompt({ input: reviewInput() });
    const output = section(prompt, "Output") ?? "";
    const passRule = section(prompt, "Deterministic pass rule and finding severity") ?? "";

    for (const category of [
      "unsupported-evidence",
      "hidden-assumption",
      "unnecessary-content",
      "missing-decision",
      "poor-ownership",
      "rule-duplication",
      "coverage-gap",
      "stale-telemetry",
      "contract",
      "other",
    ]) {
      expect(output).toContain(category);
    }
    expect(output).toContain("passed");
    expect(output).toContain("summary");
    expect(output).toContain("requiredImprovements");
    expect(output).toContain("verification");
    expect(output).toContain("severity");
    expect(output).toContain("category");
    expect(output).toContain("location");
    expect(passRule).toContain("blocking");
    expect(passRule).toContain("advisory");
    expect(passRule).toContain(
      "A review passes when no blocking finding remains regardless of the passed flag",
    );
    expect(passRule).toContain("never set passed:false to reject on advisory findings");
  });

  it("carries evidence-first review topics without pinning their prose", () => {
    const prompt = reviewPrompt({
      input: {
        entryPoint: "initial",
        mode: "brownfield",
        transcript: "User: A durable task log.",
        observations: [],
        blockingQuestions: [],
        proposal: baseProposal(),
        artifacts: {
          charter: { path: "charter.md", content: "# Charter" },
          openQuestions: { path: "questions.md", content: "# Questions" },
          decisions: [],
        },
        idLedger: {
          usedDecisionIds: [],
          retiredDecisionIds: [],
          usedQuestionIds: [],
          retiredQuestionIds: [],
        },
        resolvedBlockingIds: [],
        nextFollowUpNumber: 1,
        draftAttempt: 1,
        reviewCycle: 1,
      },
      // Ensure the helper fixture remains the structured source of truth.
    });

    const whatToReview = section(prompt, "What to review") ?? "";
    expect(whatToReview).toBeDefined();
    expect(whatToReview).toContain("Unsupported brownfield observations");
    expect(whatToReview).toContain("Poor capability ownership");
    expect(whatToReview).toContain("Stale telemetry");
    expect(whatToReview).toContain("confirmedInferences");
    expect(section(prompt, "Structured proposal")).toContain(
      JSON.stringify(baseProposal(), null, 2),
    );
    expect(section(prompt, "Rendered proposal artifacts")).toContain("Proposed charter");
    expect(baseDecision().id).toBe("ARCH-001");
  });
});
