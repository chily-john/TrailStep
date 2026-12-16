import { Document } from "@trailstep/authoring";
import { describe, expect, it } from "vitest";

import { baseProposal } from "../../../../test/fixtures/architecture-charter/fixtures.js";
import type {
  ArchitectureProposal,
  ArchitectureReviewFinding,
  ArchitectureReviewResult,
  DraftOpenQuestion,
} from "../../shared/schemas.js";
import type { CheckpointExhaustion } from "../../shared/step-io.types.js";
import { buildCheckpointMessage } from "./message.js";

function question(id: string, overrides: Partial<DraftOpenQuestion> = {}): DraftOpenQuestion {
  return {
    id,
    kind: "question",
    text: `Question ${id}?`,
    consequence: `Consequence ${id}.`,
    blocksAcceptance: false,
    relatedDecisionIds: [],
    ...overrides,
  };
}

function finding(
  severity: ArchitectureReviewFinding["severity"],
  category: ArchitectureReviewFinding["category"],
  location: string,
  requiredChange: string,
): ArchitectureReviewFinding {
  return { severity, category, location, finding: `${location} finding.`, requiredChange };
}

function review(overrides: Partial<ArchitectureReviewResult> = {}): ArchitectureReviewResult {
  return {
    passed: true,
    summary: "The reviewer found no blocking issues.",
    requiredImprovements: [],
    verification: [],
    ...overrides,
  };
}

function message(
  proposal: ArchitectureProposal,
  options: {
    readonly latestReview?: ArchitectureReviewResult;
    readonly exhaustion?: CheckpointExhaustion;
    readonly emptyRevisions?: number;
  } = {},
): string {
  return buildCheckpointMessage({
    proposal,
    artifacts: {
      charter: new Document("# charter", "steps/0008/document-1.md"),
      openQuestions: new Document("# questions", "steps/0008/document-2.md"),
      decisions: [
        {
          id: "ARCH-001",
          document: new Document("# ARCH-001", "steps/0008/document-3.md"),
        },
      ],
    },
    latestReview: options.latestReview ?? review(),
    ...(options.exhaustion === undefined ? {} : { exhaustion: options.exhaustion }),
    ...(options.emptyRevisions === undefined ? {} : { emptyRevisions: options.emptyRevisions }),
  });
}

describe("architecture checkpoint presentation", () => {
  it("summarizes purpose, guarantees, internal architecture, questions, paths, and answer instructions", () => {
    const proposal = {
      ...baseProposal(),
      openQuestions: [
        question("ARCH-Q-001", { blocksAcceptance: true }),
        question("ARCH-Q-002", { text: "A non-blocking assumption." }),
      ],
    };

    const text = message(proposal);

    expect(text).toContain("Product purpose");
    expect(text).toContain("Help a small team keep a durable, observable task log.");
    expect(text).toContain("Major product-facing guarantees and tradeoffs");
    expect(text).toContain("A recorded task survives a process restart.");
    expect(text).toContain("Recommended internal architecture");
    expect(text).toContain("task-store: Owns durable task records");
    expect(text).toContain("Open questions and assumptions");
    expect(text).toContain("Blocking: ARCH-Q-001");
    expect(text).toContain("Non-blocking: ARCH-Q-002");
    expect(text).toContain("Charter: steps/0008/document-1.md");
    expect(text).toContain("Open questions: steps/0008/document-2.md");
    expect(text).toContain("Decision ARCH-001: steps/0008/document-3.md");
    expect(text).toContain('{"action":"accept"}');
    expect(text).toContain('{"action":"revise","notes":"what should change"}');
    expect(text).toContain('{"action":"abort"}');
    expect(text).toContain("Acceptance notes are recorded as provenance only");
  });

  it("renders the reviewer summary and findings with blocking findings before advisory findings", () => {
    const latestReview = review({
      passed: true,
      summary: "One blocking defect and one polish note.",
      requiredImprovements: [
        finding("advisory", "other", "charter.purpose", "Tighten the purpose sentence."),
        finding("blocking", "poor-ownership", "charter.boundaries[0]", "Name the recovery owner."),
      ],
    });

    const text = message(baseProposal(), { latestReview });

    expect(text).toContain("## Reviewer findings");
    expect(text).toContain("One blocking defect and one polish note.");
    expect(text.indexOf("charter.boundaries[0]")).toBeLessThan(text.indexOf("charter.purpose"));
    expect(text).toContain(
      "- [blocking] [poor-ownership] charter.boundaries[0] — charter.boundaries[0] finding. Required change: Name the recovery owner.",
    );
    expect(text).toContain(
      "- [advisory] [other] charter.purpose — charter.purpose finding. Required change: Tighten the purpose sentence.",
    );
  });

  it("renders an explicit empty state when the reviewer had no findings", () => {
    const text = message(baseProposal());

    expect(text).toContain("## Reviewer findings");
    expect(text).toContain("_No reviewer findings._");
  });

  it("renders a legacy finding without severity under the advisory bucket", () => {
    const legacyFinding = {
      category: "other",
      location: "charter.purpose",
      finding: "A legacy finding persisted before severity existed.",
      requiredChange: "Tighten the purpose sentence.",
    } as unknown as ArchitectureReviewFinding;
    const latestReview = review({
      passed: true,
      summary: "One blocking defect and one legacy note.",
      requiredImprovements: [
        legacyFinding,
        finding("blocking", "poor-ownership", "charter.boundaries[0]", "Name the recovery owner."),
      ],
    });

    const text = message(baseProposal(), { latestReview });

    expect(text.indexOf("charter.boundaries[0]")).toBeLessThan(text.indexOf("charter.purpose"));
    expect(text).toContain(
      "- [advisory] [other] charter.purpose — A legacy finding persisted before severity existed. Required change: Tighten the purpose sentence.",
    );
  });

  it("explains draft-budget exhaustion and that acceptance is the human's call", () => {
    const text = message(baseProposal(), {
      latestReview: review({
        passed: false,
        summary: "One blocking defect remains.",
        requiredImprovements: [
          finding(
            "blocking",
            "poor-ownership",
            "charter.boundaries[0]",
            "Name the recovery owner.",
          ),
        ],
      }),
      exhaustion: { draftAttempt: 3, reviewCycle: 1, outstandingBlocking: 1 },
    });

    expect(text).toContain(
      "The draft budget was exhausted after 3 draft attempt(s) in review cycle 1 with 1 blocking finding(s) still outstanding; acceptance is the human's call.",
    );
    expect(text).not.toContain("architecture_charter_review_exhausted");
  });

  it("explains that notes are required once the checkpoint has been re-prompted", () => {
    const text = message(baseProposal(), { emptyRevisions: 2 });

    expect(text).toContain("Notes are required to revise");
    expect(text).toContain("re-prompted 2 time(s)");
    expect(text).toContain("a third empty revision fails");
  });

  it("does not add the notes-required warning on the first presentation", () => {
    expect(message(baseProposal())).not.toContain("Notes are required to revise");
  });
});
