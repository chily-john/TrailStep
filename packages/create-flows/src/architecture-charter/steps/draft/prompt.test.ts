import { describe, expect, it } from "vitest";

import { baseRevisionResult } from "../../../../test/fixtures/architecture-charter/fixtures.js";
import { fixtureInventory } from "../../../../test/fixtures/architecture-charter/inventory-fixtures.js";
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

describe("architecture draft prompt", () => {
  it("renders the required sections and maps run context and transcript inputs", () => {
    const prompt = draftPrompt({ input: input() });

    for (const heading of [
      "Role",
      "Entry point",
      "Product intent and evidence",
      "Run context",
      "Initial context",
      "Discovery transcript",
      "Structured observations",
      "All currently known blocking questions",
      "Id ledger",
      "Revision discipline",
      "Charter content rules",
      "Decision record rules",
      "Open questions and blocking rules",
      "Revision routing contract",
      "No source mutation",
      "Output",
    ]) {
      expect(headings(prompt), `heading ${heading}`).toContain(heading);
    }

    const runContext = section(prompt, "Run context") ?? "";
    expect(runContext).toContain("Mode: greenfield");
    expect(runContext).toContain("Project: Task Log");
    expect(runContext).toContain("Review cycle: 1");
    expect(runContext).toContain("Draft attempt within this cycle: 1");
    expect(section(prompt, "Initial context")).toContain("A small durable task log.");
    expect(section(prompt, "Discovery transcript")).toContain("User: We need a durable task log.");
    expect(section(prompt, "Structured observations")).toContain("No observations were recorded.");
    expect(section(prompt, "All currently known blocking questions")).toContain(
      "No blocking questions are currently known",
    );
  });

  it("maps each entry point to its own guidance", () => {
    const entryPrompts = new Map(
      (["initial", "reviewer-revision", "post-follow-up", "human-revision"] as const).map(
        (entryPoint) => [entryPoint, draftPrompt({ input: input({ entryPoint }) })],
      ),
    );

    expect(section(entryPrompts.get("initial") ?? "", "Entry point")).toContain(
      "initial draft after discovery",
    );
    expect(section(entryPrompts.get("reviewer-revision") ?? "", "Entry point")).toContain(
      "reviewer-driven revision",
    );
    expect(section(entryPrompts.get("post-follow-up") ?? "", "Entry point")).toContain(
      "redraft after a discovery follow-up",
    );
    expect(section(entryPrompts.get("human-revision") ?? "", "Entry point")).toContain(
      "human checkpoint revision",
    );
  });

  it("renders the id ledger values and marks retired ids as non-reusable", () => {
    const prompt = draftPrompt({
      input: input({
        idLedger: {
          usedDecisionIds: ["ARCH-001", "ARCH-002"],
          retiredDecisionIds: ["ARCH-003"],
          usedQuestionIds: ["ARCH-Q-001"],
          retiredQuestionIds: ["ARCH-Q-002"],
        },
      }),
    });

    const ledger = section(prompt, "Id ledger") ?? "";
    expect(ledger).toContain("Used decision ids: ARCH-001, ARCH-002");
    expect(ledger).toContain("Retired decision ids (never reuse): ARCH-003");
    expect(ledger).toContain("Used open-question ids: ARCH-Q-001");
    expect(ledger).toContain("Retired open-question ids (never reuse): ARCH-Q-002");
  });

  it("renders optional context sections only when supplied", () => {
    const base = draftPrompt({ input: input() });
    for (const heading of [
      "Routing correction required",
      "Coverage reference correction required",
      "Interactive discovery decision",
      "Reconnaissance findings",
      "Research ledger",
      "Human confirmations of inference-based resolutions",
      "Coverage ledger (source checklist, not a capability catalogue)",
      "Previous proposal",
      "Complete latest independent review",
      "Human checkpoint feedback",
    ]) {
      expect(headings(base), `absent ${heading}`).not.toContain(heading);
    }

    const review = {
      passed: false,
      summary: "Recovery has no owner.",
      requiredImprovements: [
        {
          severity: "blocking" as const,
          category: "poor-ownership" as const,
          location: "charter.boundaries",
          finding: "Recovery has no owner.",
          requiredChange: "Name the recovery owner.",
        },
      ],
      verification: [],
    };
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
        entryPoint: "human-revision",
        mode: "brownfield",
        humanFeedback: "Keep the storage boundary but name the recovery owner.",
        latestReview: review,
        blockingQuestions,
        previousProposal: baseRevisionResult().proposal,
        observations: [
          {
            claim: "The current CLI writes before acknowledging.",
            evidence: [{ path: "src/cli.ts", locator: "runTask" }],
          },
        ],
        discoveryDecision: { route: "skip", reason: "All blocking questions were resolved." },
        recon: {
          observations: [],
          questions: [],
          futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
        },
        compiledResearch: {
          resolutions: [],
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

    expect(section(prompt, "Human checkpoint feedback")).toContain(
      "Keep the storage boundary but name the recovery owner.",
    );
    expect(section(prompt, "Complete latest independent review")).toContain(
      JSON.stringify(review, null, 2),
    );
    expect(section(prompt, "All currently known blocking questions")).toContain(
      JSON.stringify(blockingQuestions, null, 2),
    );
    expect(section(prompt, "Previous proposal")).toContain(
      JSON.stringify(baseRevisionResult().proposal, null, 2),
    );
    expect(section(prompt, "Structured observations")).toContain(
      "The current CLI writes before acknowledging.",
    );
    expect(section(prompt, "Interactive discovery decision")).toContain(
      "Route: skip. Reason: All blocking questions were resolved.",
    );
    expect(section(prompt, "Reconnaissance findings")).toBeDefined();
    expect(section(prompt, "Research ledger")).toBeDefined();
    expect(section(prompt, "Human confirmations of inference-based resolutions")).toContain(
      "A recorded task survives a restart.",
    );
    expect(section(prompt, "Human confirmations of inference-based resolutions")).toContain(
      '"status": "confirmed"',
    );
  });

  it("renders coverage and inventory vocabulary when supplied", () => {
    const inventory = fixtureInventory();
    const prompt = draftPrompt({
      input: input({
        mode: "brownfield",
        inventory,
        coverage: [
          {
            source: "package",
            subject: "@fx/core",
            status: "covered",
            ref: "README.md",
          },
          {
            source: "group",
            subject: "evidence",
            status: "unchecked",
            reason: "not read",
          },
        ],
      }),
    });

    const ledger =
      section(prompt, "Coverage ledger (source checklist, not a capability catalogue)") ?? "";
    expect(ledger).toContain("Rule ids:");
    expect(ledger).toContain("Manifest groups:");
    expect(ledger).toContain('"source": "package"');
    expect(ledger).toContain('"subject": "@fx/core"');
    expect(ledger).toContain('"subject": "evidence"');
    expect(ledger).toContain("not read");
  });

  it("renders the routing correction inputs, diagnostics, and invalid revision", () => {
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

    const correction = section(prompt, "Routing correction required") ?? "";
    expect(correction).toContain("Invalid blocking question ids: ARCH-Q-999");
    expect(correction).toContain("Current unresolved blocking ids: ARCH-Q-001");
    expect(correction).toContain("architecture_charter_revision_routing_invalid");
    expect(section(prompt, "Diagnostics")).toContain(
      "blockingQuestionIds references unknown question id ARCH-Q-999",
    );
    expect(section(prompt, "Your previous invalid revision result")).toContain(
      JSON.stringify(invalidRevision, null, 2),
    );
  });

  it("renders the coverage correction inputs, diagnostics, and invalid revision", () => {
    const invalidRevision = baseRevisionResult();
    const prompt = draftPrompt({
      input: input({
        coverageCorrection: {
          invalidRuleRefs: ["G99"],
          invalidManifestGroups: ["ghost-group"],
          diagnostics: ["decision ARCH-001 ruleRefs contains unknown rule id G99"],
          invalidRevision,
        },
      }),
    });

    const correction = section(prompt, "Coverage reference correction required") ?? "";
    expect(correction).toContain("Invalid ruleRefs: G99");
    expect(correction).toContain("Invalid manifestGroups: ghost-group");
    expect(correction).toContain("architecture_charter_coverage_invalid");
    expect(section(prompt, "Diagnostics")).toContain("G99");
    expect(section(prompt, "Your previous invalid revision result")).toContain(
      JSON.stringify(invalidRevision, null, 2),
    );
  });

  it("pins the draft ID and revision-routing contract vocabulary (wording pins: id grammars, routing fields, failure codes)", () => {
    const prompt = draftPrompt({ input: input() });
    const openQuestions = section(prompt, "Open questions and blocking rules") ?? "";
    const routing = section(prompt, "Revision routing contract") ?? "";
    const decisionRules = section(prompt, "Decision record rules") ?? "";

    expect(decisionRules).toContain("ARCH-001");
    expect(openQuestions).toContain("ARCH-Q-001");
    expect(openQuestions).toContain("blocksAcceptance");
    expect(routing).toContain("ArchitectureRevisionResult");
    expect(routing).toContain("needsUserInput");
    expect(routing).toContain("blockingQuestionIds");
    expect(routing).toContain("ruleRefs");
    expect(routing).toContain("manifestGroups");
    expect(prompt).toContain("Related decisions: ARCH-00N");
  });

  it("keeps every draft step read-only on the target project (wording pin: no source mutation contract)", () => {
    const prompt = draftPrompt({ input: input() });
    const mutation = section(prompt, "No source mutation") ?? "";
    expect(mutation).toContain("Do not edit, create, delete, or move files in the target project");
    expect(mutation).toContain("Do not write canonical project documentation");
    expect(mutation).toContain("run artifacts only");
  });
});
