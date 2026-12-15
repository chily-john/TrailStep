import { Document } from "@trailstep/authoring";
import { describe, expect, it } from "vitest";
import { baseDecision, baseProposal } from "../../fixtures.js";
import { buildInitialCoverage } from "../../shared/coverage.js";
import type { ArchitectureProposal, ArchitectureReviewResult } from "../../shared/schemas.js";
import type { ReviewStepInput } from "../../shared/step-io.types.js";
import { fixtureInventory } from "../inventory/fixtures.js";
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

    expect(prompt).toContain(
      "A review passes when no blocking finding remains regardless of the passed flag",
    );
    expect(prompt).toContain("never set passed:false to reject on advisory findings");
    expect(prompt).not.toContain("only when you set passed:true");
    expect(prompt).toContain("Set passed to true when no blocking finding remains");
    expect(prompt).toContain("An advisory-only result is a normal pass");
    expect(prompt).toContain(
      "A non-empty list of blocking findings cannot pass even if you set passed:true",
    );
    expect(prompt).toContain("Do not pass a proposal that still contains an unresolved");
    expect(prompt).toContain("passed:false with zero findings gets one consistency re-prompt");
    expect(prompt).toContain("Every finding needs severity, a category, a concrete location");
    expect(prompt).toContain("blocking or advisory");
    expect(prompt).toContain("a false claim presented as fact");
    expect(prompt).toContain("wording, precision, extra evidence, an optional record, or style");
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
    expect(prompt).toContain("Duplicate-claim restatement");
    expect(prompt).toContain("Related decisions: ARCH-00N");
    expect(prompt).toContain("ordinary shared terminology is not a finding");
    expect(prompt).toContain("deterministic near-verbatim cross-field prose check");
  });

  it("adds a one-time consistency instruction and the prior empty rejection", () => {
    const previousEmptyReview: ArchitectureReviewResult = {
      passed: false,
      summary: "No concrete finding was provided.",
      requiredImprovements: [],
      verification: [],
    };
    const prompt = reviewPrompt({
      input: reviewInput({ consistencyRetried: true, previousEmptyReview }),
    });

    expect(prompt).toContain("Consistency re-prompt");
    expect(prompt).toContain("zero requiredImprovements");
    expect(prompt).toContain("No concrete finding was provided.");
    expect(prompt).toContain("Do not return another empty rejection");
  });

  it("includes prior reviews and the previous proposal only when supplied", () => {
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
    expect(withoutPrior).not.toContain("Previous review(s)");
    expect(withoutPrior).not.toContain("Previous proposal (as reviewed last round)");
    expect(withoutPrior).toContain("When no prior review is supplied, verification must be []");

    const withPrior = reviewPrompt({
      input: reviewInput({
        previousProposal,
        priorReviews: [{ draftAttempt: 1, review: previousReview }],
      }),
    });

    expect(withPrior).toContain("Previous review(s)");
    expect(withPrior).toContain(
      JSON.stringify([{ draftAttempt: 1, review: previousReview }], null, 2),
    );
    expect(withPrior).toContain("Previous proposal (as reviewed last round)");
    expect(withPrior).toContain(JSON.stringify(previousProposal, null, 2));
    expect(withPrior).toContain("exactly one verification entry for every previously raised");
    expect(withPrior).toContain("Never re-raise a finding whose verification status is addressed");
    expect(withPrior).toContain("the finding text must say which");
    expect(withPrior).toContain(
      "A not-addressed or regressed verification entry MUST also be re-raised as a blocking finding at the same location",
    );
    expect(withPrior).toContain(
      "the workflow rejects a review that records an unaddressed prior blocking finding without re-raising it",
    );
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

  it("lists the coverage/authority categories and requires the ledger checks", () => {
    const inventory = fixtureInventory();
    const coverage = buildInitialCoverage(inventory, {
      inventoryRef: ".trailstep/arch/architecture-inventory.json",
    });
    const prompt = reviewPrompt({
      input: reviewInput({ mode: "brownfield", inventory, coverage }),
    });

    expect(prompt).toContain("rule-duplication");
    expect(prompt).toContain(
      "Ownership per fact: every coverage cell with source fact names one writer module and its readers",
    );
    expect(prompt).toContain(
      "Ownership per cross-cutting rule: path resolution, config writing, terminal state, attempt accounting, schema versioning and run identity each name exactly one home module",
    );
    expect(prompt).toContain("coverage-gap");
    expect(prompt).toContain("stale-telemetry");
    expect(prompt).toContain("Coverage ledger and manifest vocabulary");
    expect(prompt).toContain("Verify every `covered` coverage cell is used");
    expect(prompt).toContain("Verify every `decisions[].ruleRefs` id");
    expect(prompt).toContain("do not accept a boundary set that omits");
    expect(prompt).toContain("analyzed-tree scope");
    expect(prompt).toContain("is a contract-accuracy error and is blocking");
    expect(prompt).toContain('"subject": "evidence"');
    expect(prompt).toContain('"subject": "G7"');
  });
});

describe("architecture review prompt with evidence-first intent", () => {
  it("rejects internal-seam questions, rework ledgers, ratifying current state, and unconfirmed inferences", () => {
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
    });

    expect(prompt).toContain("Product intent:");
    expect(prompt).toContain("asks the human to choose an internal seam");
    expect(prompt).toContain("enumerates non-compliance or creates a rework ledger");
    expect(prompt).toContain("ratifies current-state code as the target");
    expect(prompt).toContain("Future expansion:");
    expect(prompt).toContain("Inference discipline:");
    expect(prompt).toContain("confirmedInferences");
  });
});
