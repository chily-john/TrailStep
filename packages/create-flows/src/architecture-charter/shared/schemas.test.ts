import { describe, expect, it } from "vitest";

import { baseProposal, baseRevisionResult } from "./fixtures.js";
import {
  architectureCharterInput,
  architectureCharterOutput,
  architectureCheckpointAnswer,
  architectureProposal,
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
