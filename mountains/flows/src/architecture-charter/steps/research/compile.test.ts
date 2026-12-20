import { describe, expect, it } from "vitest";
import type {
  ArchitectureCandidateQuestion,
  ArchitectureReconResult,
  ArchitectureResearchResult,
  CoverageCell,
} from "../../shared/schemas.js";
import { researchableQuestions } from "../recon/step.js";
import { compileResearch, decideDiscovery, hasCoveredRepositorySource } from "./compile.js";
import { readResearchResults, researchBranchId } from "./step.js";

function question(
  id: string,
  overrides: Partial<ArchitectureCandidateQuestion> = {},
): ArchitectureCandidateQuestion {
  return {
    id,
    text: `Question ${id}?`,
    consequence: `Consequence ${id}.`,
    blocksAcceptance: true,
    answerability: "evidence",
    evidenceRefs: ["src/task-store.ts"],
    ...overrides,
  };
}

function recon(questions: readonly ArchitectureCandidateQuestion[]): ArchitectureReconResult {
  return {
    observations: [],
    questions,
    futureExpansion: { likelyChurn: [], extensionPoints: [], expansionRisks: [] },
  };
}

function research(
  questionId: string,
  overrides: Partial<ArchitectureResearchResult> = {},
): ArchitectureResearchResult {
  return {
    questionId,
    proposedResolution: `Resolution for ${questionId}.`,
    resolutionBasis: "evidence",
    evidenceRefs: ["src/task-store.ts"],
    ...overrides,
  };
}

const covered: readonly CoverageCell[] = [
  { source: "package", subject: "@fx/core", status: "covered", ref: "README.md" },
];

describe("deterministic research compilation", () => {
  it("dedupes identical answers and resolves an evidence question once", () => {
    const compiled = compileResearch({
      recon: recon([question("ARCH-Q-001")]),
      research: [
        research("ARCH-Q-001", { evidenceRefs: ["src/a.ts", "src/b.ts"] }),
        research("ARCH-Q-001", { evidenceRefs: ["src/b.ts", "src/c.ts"] }),
      ],
      coverage: covered,
      context: "A durable task log.",
    });

    expect(compiled.contradictions).toEqual([]);
    expect(compiled.resolutions).toHaveLength(1);
    expect(compiled.resolutions[0]?.evidenceRefs).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(compiled.confirmationQuestions).toEqual([]);
    expect(compiled.unresolvedQuestions).toEqual([]);
    expect(compiled.discoveryDecision.route).toBe("skip");
  });

  it("flags contradictory answers and sends the question to the human", () => {
    const compiled = compileResearch({
      recon: recon([question("ARCH-Q-001")]),
      research: [
        research("ARCH-Q-001", { proposedResolution: "First answer." }),
        research("ARCH-Q-001", { proposedResolution: "Second answer." }),
      ],
      coverage: covered,
      context: "A durable task log.",
    });

    expect(compiled.contradictions).toHaveLength(1);
    expect(compiled.contradictions[0]).toMatchObject({ questionId: "ARCH-Q-001" });
    expect(compiled.resolutions).toEqual([]);
    expect(compiled.confirmationQuestions[0]).toMatchObject({
      id: "ARCH-Q-001",
      answerability: "human",
      blocksAcceptance: true,
    });
    expect(compiled.confirmationQuestions[0]?.evidenceGap).toContain("contradictory");
    expect(compiled.discoveryDecision.route).toBe("run");
  });

  it("routes an inference-based answer to human confirmation instead of adopting it", () => {
    const compiled = compileResearch({
      recon: recon([question("ARCH-Q-001")]),
      research: [
        research("ARCH-Q-001", {
          proposedResolution: "A second writer is probably out of scope.",
          resolutionBasis: "inference",
        }),
      ],
      coverage: covered,
      context: "A durable task log.",
    });

    expect(compiled.resolutions).toEqual([]);
    expect(compiled.confirmationQuestions).toHaveLength(1);
    expect(compiled.confirmationQuestions[0]).toMatchObject({
      id: "ARCH-Q-001",
      answerability: "human",
      proposedResolution: "A second writer is probably out of scope.",
      resolutionBasis: "inference",
    });
    expect(compiled.discoveryDecision.route).toBe("run");
    expect(compiled.discoveryDecision.reason).toContain("Human-only questions remain");
  });

  it("keeps unanswered human questions unresolved without inventing an answer", () => {
    const compiled = compileResearch({
      recon: recon([
        question("ARCH-Q-001", {
          answerability: "human",
          evidenceRefs: [],
          evidenceGap: "Only the product owner can set scope.",
        }),
      ]),
      research: [],
      coverage: covered,
      context: "A durable task log.",
    });

    expect(compiled.resolutions).toEqual([]);
    expect(compiled.unresolvedQuestions).toEqual([
      expect.objectContaining({ id: "ARCH-Q-001", answerability: "human" }),
    ]);
    expect(compiled.discoveryDecision.route).toBe("run");
  });

  it("routes a blocking evidence question whose branch failed to human confirmation, keeping siblings", () => {
    const compiled = compileResearch({
      recon: recon([question("ARCH-Q-001"), question("ARCH-Q-002")]),
      research: [research("ARCH-Q-001")],
      researchFailures: [
        {
          questionId: "ARCH-Q-002",
          code: "agent_provider_failed",
          message: "provider rate limit persisted after retries",
        },
      ],
      coverage: covered,
      context: "A durable task log.",
    });

    // The successful sibling is kept as a fact.
    expect(compiled.resolutions.map((resolution) => resolution.questionId)).toEqual(["ARCH-Q-001"]);
    // The failed blocker is never invented and never dropped: it becomes a
    // human confirmation question carrying the branch's failure reason.
    expect(compiled.confirmationQuestions).toEqual([
      expect.objectContaining({
        id: "ARCH-Q-002",
        answerability: "human",
        blocksAcceptance: true,
      }),
    ]);
    expect(compiled.confirmationQuestions[0]?.evidenceGap).toContain(
      "provider rate limit persisted after retries",
    );
    expect(compiled.unresolvedQuestions).toEqual([]);
    expect(compiled.discoveryDecision.route).toBe("run");
    expect(compiled.discoveryDecision.reason).toContain("Human-only questions remain");
  });

  it("does not skip past a blocking evidence question that has no research answer", () => {
    const compiled = compileResearch({
      recon: recon([question("ARCH-Q-001")]),
      research: [],
      coverage: covered,
      context: "A durable task log.",
    });

    expect(compiled.resolutions).toEqual([]);
    expect(compiled.confirmationQuestions).toEqual([
      expect.objectContaining({ id: "ARCH-Q-001", answerability: "human", blocksAcceptance: true }),
    ]);
    expect(compiled.confirmationQuestions[0]?.evidenceGap).toContain(
      "No repository research answer was recorded",
    );
    expect(compiled.discoveryDecision.route).toBe("run");
  });

  it("keeps a non-blocking unanswered evidence question open without forcing the session", () => {
    const compiled = compileResearch({
      recon: recon([question("ARCH-Q-001", { blocksAcceptance: false })]),
      research: [],
      coverage: covered,
      context: "A durable task log.",
    });

    expect(compiled.confirmationQuestions).toEqual([]);
    expect(compiled.unresolvedQuestions).toEqual([
      expect.objectContaining({ id: "ARCH-Q-001", blocksAcceptance: false }),
    ]);
    expect(compiled.discoveryDecision.route).toBe("skip");
  });

  it("binds each research result to its dispatched branch question despite out-of-order completions and mislabeled ids", () => {
    const questions = [question("ARCH-Q-001"), question("ARCH-Q-002")];
    const settlement = readResearchResults(
      {
        [researchBranchId("ARCH-Q-002")]: {
          status: "completed",
          output: research("ARCH-Q-001", {
            proposedResolution: "The branch for ARCH-Q-002 found queue semantics.",
          }),
        },
        [researchBranchId("ARCH-Q-001")]: {
          status: "completed",
          output: research("ARCH-Q-002", {
            proposedResolution: "The branch for ARCH-Q-001 found the store boundary.",
          }),
        },
      },
      questions,
    );

    expect(settlement.failures).toEqual([]);
    expect(settlement.results.map((result) => result.questionId)).toEqual([
      "ARCH-Q-002",
      "ARCH-Q-001",
    ]);

    const compiled = compileResearch({
      recon: recon(questions),
      research: settlement.results,
      coverage: covered,
      context: "A durable task log.",
    });
    expect(
      compiled.resolutions.map((resolution) => [
        resolution.questionId,
        resolution.proposedResolution,
      ]),
    ).toEqual([
      ["ARCH-Q-002", "The branch for ARCH-Q-002 found queue semantics."],
      ["ARCH-Q-001", "The branch for ARCH-Q-001 found the store boundary."],
    ]);
  });

  it("does not let a mislabeled research result resolve a human-only question", () => {
    const questions = [
      question("ARCH-Q-001"),
      question("ARCH-Q-002", {
        answerability: "human",
        evidenceRefs: [],
        evidenceGap: "Only the owner can choose the storage product.",
      }),
    ];
    const settlement = readResearchResults(
      {
        [researchBranchId("ARCH-Q-001")]: {
          status: "completed",
          output: research("ARCH-Q-002", {
            proposedResolution: "The owner wants Postgres.",
          }),
        },
      },
      questions,
    );

    expect(settlement.results).toEqual([expect.objectContaining({ questionId: "ARCH-Q-001" })]);
    const compiled = compileResearch({
      recon: recon(questions),
      research: settlement.results,
      coverage: covered,
      context: "A durable task log.",
    });
    expect(compiled.resolutions.map((resolution) => resolution.questionId)).toEqual(["ARCH-Q-001"]);
    expect(compiled.unresolvedQuestions.map((entry) => entry.id)).toEqual(["ARCH-Q-002"]);
    expect(compiled.discoveryDecision.route).toBe("run");
  });

  it("researches only blocking evidence-answerable questions", () => {
    const questions = [
      question("ARCH-Q-001"),
      question("ARCH-Q-002", { blocksAcceptance: false }),
      question("ARCH-Q-003", {
        answerability: "human",
        evidenceRefs: [],
        evidenceGap: "Product scope.",
      }),
      question("ARCH-Q-001"),
    ];

    expect(researchableQuestions(questions).map((entry) => entry.id)).toEqual(["ARCH-Q-001"]);
  });

  it("skips only when human questions are resolved, the ledger covers a source, and context exists", () => {
    expect(decideDiscovery({ humanQuestionIds: [], coverage: covered, context: "frame" })).toEqual({
      route: "skip",
      reason:
        "All blocking questions were resolved from repository evidence and a product context is present.",
    });
    expect(decideDiscovery({ humanQuestionIds: [], coverage: covered })).toMatchObject({
      route: "run",
    });
    expect(decideDiscovery({ humanQuestionIds: [], coverage: [], context: "frame" })).toMatchObject(
      {
        route: "run",
      },
    );
    expect(
      decideDiscovery({ humanQuestionIds: ["ARCH-Q-001"], coverage: covered, context: "frame" }),
    ).toMatchObject({ route: "run" });
    expect(
      hasCoveredRepositorySource([{ source: "source", subject: "manifest", status: "covered" }]),
    ).toBe(false);
  });
});
