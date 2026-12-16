import { describe, expect, it } from "vitest";

import {
  baseFutureExpansion,
  baseProposal,
  baseRevisionResult,
} from "../../../test/fixtures/architecture-charter/fixtures.js";
import {
  architectureCharterInput,
  architectureCharterOutput,
  architectureCheckpointAnswer,
  architectureProposal,
  architectureReconResult,
  architectureResearchResult,
  architectureReviewResult,
  architectureRevisionResult,
  discoveryResult,
} from "./schemas.js";

describe("architecture charter schemas", () => {
  it("accepts the documented input and rejects unknown fields", () => {
    expect(architectureCharterInput.validate({ mode: "greenfield" })).toBe(true);
    expect(
      architectureCharterInput.validate({
        mode: "brownfield",
        projectName: "widget",
        context: "A durable task log.",
      }),
    ).toBe(true);

    expect(architectureCharterInput.validate({})).toBe(false);
    expect(architectureCharterInput.validate({ mode: "hybrid" })).toBe(false);
    expect(
      architectureCharterInput.validate({ mode: "greenfield", targetPath: "/tmp/project" }),
    ).toBe(false);
  });

  it("accepts a complete proposal and rejects unknown nested fields", () => {
    expect(architectureProposal.validate(baseProposal())).toBe(true);

    const withUnknownField = {
      ...baseProposal(),
      charter: { ...baseProposal().charter, folderTree: "src/api" },
    };
    expect(architectureProposal.validate(withUnknownField)).toBe(false);
  });

  it("rejects observation records without source evidence", () => {
    const discovery = {
      terminalRoute: "completed",
      transcript: "User: keep a task log.\nArchitect: What must survive a restart?",
      observations: [
        {
          claim: "The current CLI writes tasks to disk before printing success.",
          evidence: [],
        },
      ],
      openQuestions: [],
    };

    expect(discoveryResult.validate(discovery)).toBe(false);
    expect(
      discoveryResult.validate({
        ...discovery,
        observations: [
          {
            claim: "The current CLI writes tasks to disk before printing success.",
            evidence: [{ path: "src/cli.ts", locator: "runTask" }],
          },
        ],
      }),
    ).toBe(true);
  });

  it("accepts an optional human-turn count but rejects a present zero", () => {
    const discovery = {
      terminalRoute: "completed",
      transcript: "User: a durable task log.\nArchitect: What must survive a restart?",
      observations: [],
      openQuestions: [],
    };

    expect(discoveryResult.validate(discovery)).toBe(true);
    expect(discoveryResult.validate({ ...discovery, humanTurns: 1 })).toBe(true);
    expect(discoveryResult.validate({ ...discovery, humanTurns: 2 })).toBe(true);
    expect(discoveryResult.validate({ ...discovery, humanTurns: 0 })).toBe(false);
  });

  it("accepts an aborted discovery with an explicit terminal route", () => {
    expect(
      discoveryResult.validate({
        terminalRoute: "aborted",
        abortReason: "The user stopped the conversation.",
        transcript: "User: stop for now.",
        observations: [],
        openQuestions: [],
      }),
    ).toBe(true);
    expect(
      discoveryResult.validate({
        terminalRoute: "completed",
        transcript: "User: continue.",
        observations: [],
        openQuestions: [],
        route: "completed",
      }),
    ).toBe(false);
  });

  it("validates the revision result and its routing fields", () => {
    expect(architectureRevisionResult.validate(baseRevisionResult())).toBe(true);
    expect(
      architectureRevisionResult.validate({
        ...baseRevisionResult(),
        blockingQuestionIds: ["ARCH-Q-001"],
      }),
    ).toBe(true);
    expect(
      architectureRevisionResult.validate({
        ...baseRevisionResult(),
        needsUserInput: "yes",
      }),
    ).toBe(false);
    expect(
      architectureRevisionResult.validate({
        ...baseRevisionResult(),
        proposal: {
          ...baseProposal(),
          decisions: [{ ...baseProposal().decisions[0], id: "DECISION-1" }],
        },
      }),
    ).toBe(false);
  });

  it("validates review findings and checkpoint answers", () => {
    expect(
      architectureReviewResult.validate({
        passed: false,
        summary: "The proposal needs a concrete owner for recovery.",
        requiredImprovements: [
          {
            severity: "blocking",
            category: "poor-ownership",
            location: "charter.boundaries[0]",
            finding: "Recovery has no named owner.",
            requiredChange: "Name the owner and the boundary it depends on.",
          },
        ],
        verification: [
          {
            location: "charter.boundaries[0]",
            status: "not-addressed",
            note: "The previous revision still has no owner.",
          },
        ],
      }),
    ).toBe(true);
    expect(
      architectureReviewResult.validate({
        passed: true,
        summary: "Looks fine.",
        requiredImprovements: [
          {
            category: "architecture",
            location: "charter",
            finding: "Unknown category.",
            requiredChange: "Use a documented category.",
          },
        ],
        verification: [],
      }),
    ).toBe(false);
    expect(
      architectureReviewResult.validate({
        passed: true,
        summary: "Missing severity and verification.",
        requiredImprovements: [
          {
            category: "contract",
            location: "charter",
            finding: "Missing required fields.",
            requiredChange: "Add severity and verification.",
          },
        ],
      }),
    ).toBe(false);
    expect(
      architectureReviewResult.validate({
        passed: true,
        summary: "Unknown verification status.",
        requiredImprovements: [],
        verification: [{ location: "charter", status: "maybe" }],
      }),
    ).toBe(false);

    expect(architectureCheckpointAnswer.validate({ action: "accept" })).toBe(true);
    expect(
      architectureCheckpointAnswer.validate({ action: "revise", notes: "Name the owner." }),
    ).toBe(true);
    expect(architectureCheckpointAnswer.validate({ action: "approve" })).toBe(false);
    expect(architectureCheckpointAnswer.validate({ action: "accept", approved: true })).toBe(false);
  });

  it("accepts the additive coverage, authority and limits fields", () => {
    expect(
      discoveryResult.validate({
        terminalRoute: "completed",
        transcript: "User: inspect the repository.",
        observations: [],
        openQuestions: [],
        coverage: [
          { source: "group", subject: "evidence", status: "covered", ref: "manifest.ts" },
          { source: "rule", subject: "G7", status: "unchecked", reason: "no checker owner" },
        ],
      }),
    ).toBe(true);
    expect(
      discoveryResult.validate({
        terminalRoute: "completed",
        transcript: "User: inspect the repository.",
        observations: [],
        openQuestions: [],
        coverage: [{ source: "group", subject: "evidence", status: "maybe" }],
      }),
    ).toBe(false);

    const withAuthority = {
      ...baseProposal(),
      decisions: [{ ...baseProposal().decisions[0], ruleRefs: ["G7", "C-4"] }],
      charter: {
        ...baseProposal().charter,
        boundaries: [
          {
            ...baseProposal().charter.boundaries[0],
            manifestGroups: ["evidence", "execution"],
          },
        ],
      },
    };
    expect(architectureProposal.validate(withAuthority)).toBe(true);
  });

  it("accepts the three coverage/authority review categories", () => {
    for (const category of ["rule-duplication", "coverage-gap", "stale-telemetry"] as const) {
      expect(
        architectureReviewResult.validate({
          passed: false,
          summary: "A coverage/authority finding.",
          requiredImprovements: [
            {
              severity: "blocking",
              category,
              location: "coverage.rule/G7",
              finding: "The rule has no owner.",
              requiredChange: "Cite the owner or record the gap.",
            },
          ],
          verification: [],
        }),
      ).toBe(true);
    }
  });

  it("accepts a pre-coverage accepted output without the new optional fields", () => {
    // Recorded 2026-12-01 discovery/draft/review payloads are replayed from
    // committed fixtures in replay.test.ts. The accepted output has no
    // limits/architecture fields in runs recorded before those additions.
    expect(
      architectureCharterOutput.validate({
        status: "accepted",
        charterPath: "steps/0018-render-accepted-artifacts/document-1.md",
        openQuestionsPath: "steps/0018-render-accepted-artifacts/document-2.md",
        decisions: [{ id: "ARCH-001", path: "steps/0018-render-accepted-artifacts/document-3.md" }],
        discoveryReportPath: "steps/0001-discover/document-1.md",
        transcriptPath: "steps/0001-discover/document-2.md",
        discoveryFollowUps: 0,
        reviewCycles: 3,
        humanRevisions: 0,
      }),
    ).toBe(true);
  });

  it("validates the accepted output contract", () => {
    expect(
      architectureCharterOutput.validate({
        status: "accepted",
        charterPath: "steps/0010-render-accepted/document-1.md",
        openQuestionsPath: "steps/0010-render-accepted/document-2.md",
        decisions: [{ id: "ARCH-001", path: "steps/0010-render-accepted/document-3.md" }],
        discoveryReportPath: "steps/0001-discover/document-1.md",
        transcriptPath: "steps/0001-discover/document-2.md",
        discoveryFollowUps: 1,
        reviewCycles: 2,
        humanRevisions: 1,
        limits: {
          coveragePath: "steps/0011-render-accepted/document-4.md",
          uncheckedPath: "steps/0011-render-accepted/document-5.md",
          advisoriesPath: "steps/0011-render-accepted/document-6.md",
        },
      }),
    ).toBe(true);
    expect(
      architectureCharterOutput.validate({
        status: "implemented",
        charterPath: "charter.md",
        openQuestionsPath: "questions.md",
        decisions: [],
        discoveryReportPath: "report.md",
        transcriptPath: "transcript.md",
        discoveryFollowUps: 0,
        reviewCycles: 1,
        humanRevisions: 0,
      }),
    ).toBe(false);
  });
});

describe("evidence-first recon, research, and future expansion schemas", () => {
  const recon = {
    observations: [
      {
        claim: "The task store rewrites the whole file.",
        evidence: [{ path: "src/task-store.ts", locator: "writeTaskFile" }],
      },
    ],
    questions: [
      {
        id: "ARCH-Q-001",
        text: "Must a task survive a restart?",
        consequence: "Changes the durability guarantee.",
        blocksAcceptance: true,
        answerability: "evidence",
        evidenceRefs: ["src/task-store.ts"],
      },
      {
        id: "ARCH-Q-002",
        text: "Is a hosted version intended?",
        consequence: "Changes the tenancy boundary.",
        blocksAcceptance: false,
        answerability: "human",
        evidenceGap: "Repository evidence cannot establish intended deployment scope.",
      },
    ],
    futureExpansion: baseFutureExpansion(),
    coverage: [
      { source: "package", subject: "@fx/core", status: "covered", ref: "src/task-store.ts" },
    ],
  };

  it("validates a complete reconnaissance result and rejects unclassified questions", () => {
    expect(architectureReconResult.validate(recon)).toBe(true);
    expect(
      architectureReconResult.validate({
        ...recon,
        questions: [{ ...recon.questions[0], answerability: undefined }],
      }),
    ).toBe(false);
    expect(
      architectureReconResult.validate({
        ...recon,
        questions: [{ ...recon.questions[0], answerability: "maybe" }],
      }),
    ).toBe(false);
  });

  it("requires future-expansion items to carry evidence", () => {
    expect(
      architectureReconResult.validate({
        ...recon,
        futureExpansion: {
          likelyChurn: [{ claim: "The file format will change.", evidence: [] }],
          extensionPoints: [],
          expansionRisks: [],
        },
      }),
    ).toBe(false);
    expect(
      architectureReconResult.validate({
        ...recon,
        futureExpansion: { likelyChurn: [], extensionPoints: [] },
      }),
    ).toBe(false);
  });

  it("validates a research answer and rejects one without evidence", () => {
    expect(
      architectureResearchResult.validate({
        questionId: "ARCH-Q-001",
        proposedResolution: "A recorded task survives a restart.",
        resolutionBasis: "evidence",
        evidenceRefs: ["src/task-store.ts"],
      }),
    ).toBe(true);
    expect(
      architectureResearchResult.validate({
        questionId: "ARCH-Q-001",
        proposedResolution: "An inferred answer.",
        resolutionBasis: "inference",
        evidenceRefs: [],
      }),
    ).toBe(false);
    expect(
      architectureResearchResult.validate({
        questionId: "ARCH-Q-001",
        proposedResolution: "An answer without a basis.",
        evidenceRefs: ["src/task-store.ts"],
      }),
    ).toBe(false);
  });

  it("accepts additive candidate classification and future expansion on a proposal", () => {
    const withFutureExpansion = {
      ...baseProposal(),
      charter: { ...baseProposal().charter, futureExpansion: baseFutureExpansion() },
    };
    expect(architectureProposal.validate(withFutureExpansion)).toBe(true);
    expect(
      architectureProposal.validate({
        ...withFutureExpansion,
        openQuestions: [
          {
            id: "ARCH-Q-001",
            kind: "question",
            text: "Is a second writer in scope?",
            consequence: "Changes concurrency.",
            blocksAcceptance: false,
            relatedDecisionIds: [],
            answerability: "human",
            evidenceGap: "Product scope.",
            resolution: "Out of scope for the first release.",
            resolutionBasis: "inference",
            evidenceRefs: ["src/task-store.ts"],
          },
        ],
      }),
    ).toBe(true);
  });

  it("accepts optional charter aspects and rejects an unknown aspect kind", () => {
    const base = baseProposal();
    const withAspects = {
      ...base,
      charter: {
        ...base.charter,
        aspects: [
          {
            aspect: "durable-state",
            name: "run events",
            owner: "packages/core/src/internal/run-store/artifacts/event-log.ts",
            relatedDecisionIds: ["ARCH-001"],
          },
          {
            aspect: "cross-cutting-rule",
            name: "path-resolution",
            owner: "packages/core/src/internal/run-store/artifacts/paths.ts",
            relatedDecisionIds: ["ARCH-001"],
            note: "one path constructor module",
          },
        ],
      },
    };
    expect(architectureProposal.validate(withAspects)).toBe(true);
    expect(
      architectureProposal.validate({
        ...base,
        charter: {
          ...base.charter,
          aspects: [
            {
              aspect: "unknown-kind",
              name: "x",
              owner: "y",
              relatedDecisionIds: [],
            },
          ],
        },
      }),
    ).toBe(false);
  });

  it("accepts human confirmations of inference-based resolutions", () => {
    expect(
      discoveryResult.validate({
        terminalRoute: "completed",
        transcript: "User: A second writer is out of scope.",
        observations: [],
        openQuestions: [],
        confirmedInferences: [
          {
            questionId: "ARCH-Q-001",
            status: "confirmed",
            resolution: "A second writer is out of scope.",
          },
        ],
      }),
    ).toBe(true);
    expect(
      discoveryResult.validate({
        terminalRoute: "completed",
        transcript: "User: A second writer is out of scope.",
        observations: [],
        openQuestions: [],
        confirmedInferences: [
          { questionId: "ARCH-Q-001", status: "approved", resolution: "Out of scope." },
        ],
      }),
    ).toBe(false);
  });
});
