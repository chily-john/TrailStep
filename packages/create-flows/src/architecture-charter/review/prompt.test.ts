import { Document } from "@trailstep/authoring";
import { describe, expect, it } from "vitest";

import { baseDecision, baseProposal } from "../shared/fixtures.js";
import type { ArchitectureProposal, ArchitectureReviewResult } from "../shared/schemas.js";
import { reviewPrompt } from "./prompt.js";
import type { ReviewStepInput } from "./step.js";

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

describe("architecture review prompt", () => {
  it("gives the reviewer mode, context, raw transcript, observations, and the attempt number", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    expect(prompt).toContain("Mode: greenfield");
    expect(prompt).toContain("Project: Task Log");
    expect(prompt).toContain("Review cycle: 1");
    expect(prompt).toContain("Draft attempt within this cycle: 2 of 3");
    expect(prompt).toContain("A durable task log for a small team.");
    expect(prompt).toContain("User: A durable task log.");
    expect(prompt).toContain("Structured observations and evidence");
    expect(prompt).toContain("No repository observations were recorded.");
  });

  it("includes the structured proposal as the source of truth and the rendered artifact paths and content", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    expect(prompt).toContain("Structured proposal");
    expect(prompt).toContain(JSON.stringify(baseProposal(), null, 2));
    expect(prompt).toContain("Path: steps/0003/render/document-1.md");
    expect(prompt).toContain("Durable tasks.");
    expect(prompt).toContain("Path: steps/0003/render/document-2.md");
    expect(prompt).toContain("Path: steps/0003/render/document-3.md");
    expect(prompt).toContain("Decision text.");
  });

  it("enforces independent read-only review without editing or approving product tradeoffs", () => {
    const prompt = reviewPrompt({ input: reviewInput({ mode: "brownfield" }) });

    expect(prompt).toContain("fresh invocation with a separate responsibility");
    expect(prompt).toContain("You did not author the proposal and you do not edit it.");
    expect(prompt).toContain("Do not approve product tradeoffs on the user's behalf.");
    expect(prompt).toContain("inspect the target project read-only");
    expect(prompt).toContain("Never edit, create, delete, move, or commit files");
    expect(prompt).toContain("Do not parse the Markdown to recover decisions");
  });

  it("states every review category and the deterministic pass rule", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    for (const category of [
      "unsupported-evidence",
      "hidden-assumption",
      "unnecessary-content",
      "missing-decision",
      "poor-ownership",
      "contract",
      "other",
    ]) {
      expect(prompt).toContain(category);
    }

    expect(prompt).toContain("Set passed to true only when requiredImprovements is empty");
    expect(prompt).toContain("a non-empty findings list cannot pass even if you set passed:true");
    expect(prompt).toContain("Do not pass a proposal that still contains an unresolved");
    expect(prompt).toContain("passed:false with zero findings gets one consistency re-prompt");
    expect(prompt).toContain("Every finding needs a category, a concrete location");
  });

  it("lists the substantive review challenges the contract requires", () => {
    const prompt = reviewPrompt({ input: reviewInput() });

    expect(prompt).toContain("Unsupported brownfield observations");
    expect(prompt).toContain("current behavior presented as desired product policy");
    expect(prompt).toContain("Generic filler");
    expect(prompt).toContain("Unnecessary decision records");
    expect(prompt).toContain("Poor capability ownership");
    expect(prompt).toContain("seams that optimize folder symmetry");
    expect(prompt).toContain("Unstable ids");
  });

  it("adds a one-time consistency instruction and the prior empty rejection", () => {
    const previousEmptyReview: ArchitectureReviewResult = {
      passed: false,
      summary: "No concrete finding was provided.",
      requiredImprovements: [],
    };
    const prompt = reviewPrompt({
      input: reviewInput({ consistencyRetried: true, previousEmptyReview }),
    });

    expect(prompt).toContain("Consistency re-prompt");
    expect(prompt).toContain("zero requiredImprovements");
    expect(prompt).toContain("No concrete finding was provided.");
    expect(prompt).toContain("Do not return another empty rejection");
  });

  it("includes brownfield observation evidence in the reviewer context", () => {
    const prompt = reviewPrompt({
      input: reviewInput({
        mode: "brownfield",
        observations: [
          {
            claim: "The CLI writes before acknowledging.",
            evidence: [{ path: "src/cli.ts", locator: "runTask", note: "observed write" }],
            consequence: "Durability is partially owned by the CLI.",
          },
        ],
        artifacts: {
          charter: new Document("# Proposed charter", "steps/0003/document-1.md"),
          openQuestions: new Document("# Proposed questions", "steps/0003/document-2.md"),
          decisions: [
            {
              id: baseDecision().id,
              document: new Document("# ARCH-001", "steps/0003/document-3.md"),
            },
          ],
        },
      }),
    });

    expect(prompt).toContain("The CLI writes before acknowledging.");
    expect(prompt).toContain('"path": "src/cli.ts"');
    expect(prompt).toContain('"locator": "runTask"');
  });
});
