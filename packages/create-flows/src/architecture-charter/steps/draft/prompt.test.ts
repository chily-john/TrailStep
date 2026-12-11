import { describe, expect, it } from "vitest";

import { baseRevisionResult } from "../../shared/fixtures.js";
import type { DraftStepInput } from "../../shared/step-io.types.js";
import { draftPrompt } from "./prompt.js";

function input(overrides: Partial<DraftStepInput> = {}): DraftStepInput {
  return {
    entryPoint: "initial",
    mode: "greenfield",
    projectName: "Task Log",
    context: "A small durable task log.",
    transcript: "User: We need a durable task log.\nArchitect: What must survive a restart?",
    observations: [],
    blockingQuestions: [],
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
    ...overrides,
  };
}

describe("architecture draft prompt", () => {
  it("keeps the charter compact and product-focused", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain("product purpose");
    expect(prompt).toContain(
      "three to five critical product guarantees when enough direction exists",
    );
    expect(prompt).toContain("Do not force exactly five guarantees");
    expect(prompt).toContain("Avoid generic maintainability advice");
    expect(prompt).toContain(
      "must not become an exhaustive capability catalogue or a prescribed folder tree",
    );
    expect(prompt).toContain("Agent-derived internal seams are allowed and expected");
  });

  it("requires every normative claim to have exactly one home", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain("Every normative claim has exactly one home");
    expect(prompt).toContain("belong in the decision record that owns them");
    expect(prompt).toContain("cite `Related decisions: ARCH-00N` instead of restating the claim");
    expect(prompt).toContain("Do not repeat the same paragraph, taxonomy, or list across sections");
    expect(prompt).toContain("collapse them to one home plus references");
    expect(prompt).toContain("states the user-visible consequence, not the decision's rationale");
    // The pre-existing rule-id citation rule stays in place.
    expect(prompt).toContain("instead of restating its semantics");
  });

  it("limits decision records to consequential ownership, compatibility, durability, recovery, concurrency, or boundary changes", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain("Create a decision record only when the decision changes");
    expect(prompt).toContain("module or capability ownership");
    expect(prompt).toContain(
      "compatibility, durability, recovery, concurrency, or a replaceable boundary",
    );
    expect(prompt).toContain("Zero decisions is valid");
    expect(prompt).toContain("Do not create a record for every charter guarantee");
  });

  it("preserves ids and forbids reusing removed ids", () => {
    const prompt = draftPrompt({
      input: input({
        entryPoint: "reviewer-revision",
        idLedger: {
          usedDecisionIds: ["ARCH-001", "ARCH-002"],
          retiredDecisionIds: ["ARCH-003"],
          usedQuestionIds: ["ARCH-Q-001"],
          retiredQuestionIds: ["ARCH-Q-002"],
        },
      }),
    });

    expect(prompt).toContain("Preserve every unaffected decision id and open-question id exactly");
    expect(prompt).toContain("Never reuse a removed id");
    expect(prompt).toContain("Used decision ids: ARCH-001, ARCH-002");
    expect(prompt).toContain("Retired decision ids (never reuse): ARCH-003");
    expect(prompt).toContain("Retired open-question ids (never reuse): ARCH-Q-002");
  });

  it("carries the complete latest review and requires every finding to be addressed", () => {
    const review = {
      passed: false,
      summary: "The proposal has unsupported evidence and a missing decision.",
      requiredImprovements: [
        {
          severity: "blocking" as const,
          category: "unsupported-evidence" as const,
          location: "observations[0]",
          finding: "The durability claim has no source path.",
          requiredChange: "Add evidence or remove the observation.",
        },
        {
          severity: "blocking" as const,
          category: "missing-decision" as const,
          location: "charter.boundaries",
          finding: "Recovery has no owner.",
          requiredChange: "Name the recovery owner.",
        },
      ],
      verification: [],
    };
    const prompt = draftPrompt({
      input: input({ entryPoint: "reviewer-revision", latestReview: review }),
    });

    expect(prompt).toContain("Complete latest independent review");
    expect(prompt).toContain(JSON.stringify(review, null, 2));
    expect(prompt).toContain("Address every required improvement");
    expect(prompt).toContain("Do not ignore a finding");
  });

  it("allows a reviewer-revision to add the minimum decision or open question a blocking finding needs", () => {
    const prompt = draftPrompt({
      input: input({ entryPoint: "reviewer-revision" }),
    });

    expect(prompt).toContain("do not widen scope");
    expect(prompt).toContain(
      "A decision or open question that exists only to resolve a blocking finding MAY be added",
    );
    expect(prompt).toContain("record it under a new id and do not restructure unrelated content");
    expect(prompt).toContain(
      "A reviewer-revision may add the minimum decision or open question needed to resolve a blocking finding",
    );
  });

  it("carries the updated transcript and batched blocking questions into a post-follow-up redraft", () => {
    const blockingQuestions = [
      {
        id: "ARCH-Q-001",
        kind: "question" as const,
        text: "Must a task survive a host restart?",
        consequence: "Changes the durability guarantee.",
        blocksAcceptance: true,
        relatedDecisionIds: [],
      },
    ];
    const prompt = draftPrompt({
      input: input({
        entryPoint: "post-follow-up",
        mode: "brownfield",
        transcript:
          "User: Yes, a task must survive a restart.\nArchitect: Then durability owns the write path.",
        blockingQuestions,
        observations: [
          {
            claim: "The current CLI writes before acknowledging.",
            evidence: [{ path: "src/cli.ts", locator: "runTask" }],
          },
        ],
      }),
    });

    expect(prompt).toContain("This is a redraft after a discovery follow-up");
    expect(prompt).toContain("Yes, a task must survive a restart.");
    expect(prompt).toContain("All currently known blocking questions");
    expect(prompt).toContain(JSON.stringify(blockingQuestions, null, 2));
    expect(prompt).toContain("Resolve what the follow-up answered");
    expect(prompt).toContain("do not reintroduce a resolved question");
    expect(prompt).toContain("The current CLI writes before acknowledging.");
    expect(prompt).toContain('"path": "src/cli.ts"');
  });

  it("carries human checkpoint notes into a human-revision redraft", () => {
    const prompt = draftPrompt({
      input: input({
        entryPoint: "human-revision",
        humanFeedback: "Keep the storage boundary but name the recovery owner.",
      }),
    });

    expect(prompt).toContain("This is a redraft after a human checkpoint revision");
    expect(prompt).toContain("Human checkpoint feedback");
    expect(prompt).toContain("Keep the storage boundary but name the recovery owner.");
    expect(prompt).toContain("not an acceptance of the previous proposal");
  });

  it("states the revision routing contract that every draft entry point must satisfy", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain(
      "needsUserInput to true only when a blocking question genuinely requires new user product input",
    );
    expect(prompt).toContain("blockingQuestionIds must be non-empty");
    expect(prompt).toContain(
      "Set needsUserInput to false when revision can continue without user input",
    );
    expect(prompt).toContain("blockingQuestionIds must be empty");
    expect(prompt).toContain("Unresolved blocking questions may still be present");
    expect(prompt).toContain("rejects them deterministically and routes back through this bounded");
    expect(prompt).toContain("The router never infers this edge from prose");
    expect(prompt).toContain(
      "Do not use needsUserInput to request an ordinary internal architecture choice",
    );
  });

  it("forbids fabricating a blocking-question downgrade to pass review", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain("set needsUserInput to true and name it in blockingQuestionIds");
    expect(prompt).toContain("Do not fabricate a downgrade");
    expect(prompt).toContain("merely to pass review");
  });

  it("requires resolution text instead of silently flipping a blocking flag", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain("When a previously blocking question becomes non-blocking");
    expect(prompt).toContain(
      "provide a resolution that states the answer and why it is no longer blocking",
    );
    expect(prompt).toContain("Do not silently flip the flag");
    expect(prompt).toContain("A resolved blocking question must not be reintroduced as blocking");
  });

  it("never asks the agent to mutate the target project", () => {
    const prompt = draftPrompt({ input: input() });

    expect(prompt).toContain("Do not edit, create, delete, or move files in the target project");
    expect(prompt).toContain("Do not write canonical project documentation");
    expect(prompt).toContain("An agent in this workflow produces run artifacts only");
  });

  it("echoes the exact invalid ids and unresolved set in the one bounded routing correction", () => {
    const invalidRevision = baseRevisionResult();
    const prompt = draftPrompt({
      input: input({
        routingCorrection: {
          invalidBlockingQuestionIds: ["ARCH-Q-999"],
          unresolvedBlockingIds: ["ARCH-Q-001"],
          diagnostics: ["blockingQuestionIds references unknown question id ARCH-Q-999"],
          invalidRevision,
        },
      }),
    });

    expect(prompt).toContain("Routing correction required");
    expect(prompt).toContain("does not consume a draft attempt");
    expect(prompt).toContain("does not launch a discovery follow-up");
    expect(prompt).toContain("Invalid blocking question ids: ARCH-Q-999");
    expect(prompt).toContain("Current unresolved blocking ids: ARCH-Q-001");
    expect(prompt).toContain("blockingQuestionIds references unknown question id ARCH-Q-999");
    expect(prompt).toContain(JSON.stringify(invalidRevision, null, 2));
    expect(prompt).toContain("A second violation fails the run");
  });

  it("permits coverage identifiers without reopening the capability catalog", () => {
    const prompt = draftPrompt({ input: input() });
    expect(prompt).toContain("must not become an exhaustive capability catalogue");
    expect(prompt).toContain("Narrow exception: coverage references are required identifiers");
    expect(prompt).toContain("manifestGroups");
    expect(prompt).toContain("ruleRefs");
    expect(prompt).toContain("cite its id");
  });
});

describe("architecture draft prompt with evidence-first intent", () => {
  it("requires purpose, pattern, and future-expansion inference with evidence", () => {
    const prompt = draftPrompt({ input: input({ mode: "brownfield" }) });

    expect(prompt).toContain("Product intent and evidence");
    expect(prompt).toContain("Infer the product's purpose");
    expect(prompt).toContain("Label every inference as an inference");
    expect(prompt).toContain("Do not ratify current-state code as the target");
    expect(prompt).toContain("Do not enumerate non-compliance");
    expect(prompt).toContain("produce a rework list");
    expect(prompt).toContain("Do not ask the human to choose a seam");
    expect(prompt).toContain("futureExpansion.likelyChurn");
    expect(prompt).toContain("futureExpansion.extensionPoints");
    expect(prompt).toContain("futureExpansion.expansionRisks");
    expect(prompt).toContain("intended expansion, not a compliance or rework list");
  });

  it("carries recon research and human inference confirmations into the draft", () => {
    const prompt = draftPrompt({
      input: input({
        mode: "brownfield",
        discoveryDecision: { route: "skip", reason: "All blocking questions were resolved." },
        recon: {
          observations: [],
          questions: [
            {
              id: "ARCH-Q-001",
              text: "Must a task survive a restart?",
              consequence: "Changes durability.",
              blocksAcceptance: true,
              answerability: "evidence",
              evidenceRefs: ["src/task-store.ts"],
            },
          ],
          futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
        },
        compiledResearch: {
          resolutions: [
            {
              questionId: "ARCH-Q-001",
              proposedResolution: "A recorded task survives a restart.",
              resolutionBasis: "evidence",
              evidenceRefs: ["src/task-store.ts"],
            },
          ],
          contradictions: [],
          unresolvedQuestions: [],
          confirmationQuestions: [],
          discoveryDecision: { route: "skip", reason: "All blocking questions were resolved." },
        },
        confirmedInferences: [
          {
            questionId: "ARCH-Q-001",
            status: "confirmed",
            resolution: "A recorded task survives a restart.",
          },
        ],
      }),
    });

    expect(prompt).toContain("Interactive discovery decision");
    expect(prompt).toContain("Route: skip");
    expect(prompt).toContain("Reconnaissance findings");
    expect(prompt).toContain("Research ledger");
    expect(prompt).toContain("Human confirmations of inference-based resolutions");
    expect(prompt).toContain("A recorded task survives a restart.");
    expect(prompt).toContain('resolutionBasis: "inference"');
  });
});
