import { describe, expect, it } from "vitest";

import {
  agentCellFindingJsonSchema,
  agentCellFindingsJsonSchema,
} from "../../shared/agent-cell/agent-cell.js";
import { evidenceCoverageJsonSchema } from "../../shared/project-context/project-context.js";
import {
  normalizeProjectReviewInput,
  PROJECT_REVIEW_FAMILIES,
  PROJECT_REVIEW_LIMITS,
  projectReviewAnalysisShape,
  projectReviewInput,
  projectReviewOutput,
  validatePersistedProjectReviewPrepared,
} from "./schema.js";

const requiredOnlyExample = { family: "security", scope: "Review the package surface." };

const validAnalysis = {
  status: "completed",
  summary: "Reviewed the scope and reported one advisory.",
  findings: [{ severity: "advisory", summary: "Consider a focused test.", file: "src/a.ts" }],
};

describe("projectReview input schema", () => {
  it("accepts a required-only example and the full documented optional surface", () => {
    expect(projectReviewInput.validate(requiredOnlyExample)).toBe(true);
    expect(
      projectReviewInput.diagnostics({
        family: "generalization",
        scope: "Inspect the project flow store.",
        paths: ["src/shared"],
        context: "Owner-requested review.",
        runIds: ["run-1"],
        maxFindings: 5,
      }),
    ).toEqual([]);
    const schema = projectReviewInput.jsonSchema as {
      readonly required?: readonly string[];
      readonly additionalProperties?: boolean;
      readonly properties?: Record<string, { readonly enum?: readonly string[] }>;
    };
    expect(schema.required).toEqual(["family", "scope"]);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties?.family?.enum).toEqual([...PROJECT_REVIEW_FAMILIES]);
  });

  it("rejects unknown fields, unknown families, empty or blank scope and over-bounds values", () => {
    const diagnosticsFor = (input: Record<string, unknown>) =>
      projectReviewInput.diagnostics(input);

    expect(diagnosticsFor({ ...requiredOnlyExample, extra: true }).length).toBeGreaterThan(0);
    expect(
      diagnosticsFor({ family: "unknown-family", scope: "Review something." }).length,
    ).toBeGreaterThan(0);
    expect(diagnosticsFor({ family: "security", scope: "" }).length).toBeGreaterThan(0);
    expect(diagnosticsFor({ family: "security", scope: "   \t\n" }).length).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        ...requiredOnlyExample,
        scope: "x".repeat(PROJECT_REVIEW_LIMITS.maxScopeLength + 1),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        ...requiredOnlyExample,
        paths: Array.from({ length: PROJECT_REVIEW_LIMITS.maxPaths + 1 }, () => "src/a.ts"),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        ...requiredOnlyExample,
        paths: ["x".repeat(PROJECT_REVIEW_LIMITS.maxPathLength + 1)],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        ...requiredOnlyExample,
        context: "x".repeat(PROJECT_REVIEW_LIMITS.maxContextLength + 1),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        ...requiredOnlyExample,
        runIds: Array.from({ length: PROJECT_REVIEW_LIMITS.maxRunIds + 1 }, () => "run-1"),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        ...requiredOnlyExample,
        runIds: ["x".repeat(PROJECT_REVIEW_LIMITS.maxRunIdLength + 1)],
      }).length,
    ).toBeGreaterThan(0);
    for (const maxFindings of [0, 21, 1.5, "many"]) {
      expect(diagnosticsFor({ ...requiredOnlyExample, maxFindings }).length).toBeGreaterThan(0);
    }
  });

  it("normalizes scope, paths, runIds and maxFindings while preserving bounds", () => {
    const normalized = normalizeProjectReviewInput({
      family: "docs",
      scope: "  Review docs drift.  ",
      paths: ["  src/a.ts ", "", "src/b.ts"],
      context: "  supporting context  ",
      runIds: [" run-1 ", ""],
      maxFindings: 99,
    });

    expect(normalized).toEqual({
      family: "docs",
      scope: "Review docs drift.",
      paths: ["src/a.ts", "src/b.ts"],
      context: "supporting context",
      runIds: ["run-1"],
      maxFindings: PROJECT_REVIEW_LIMITS.maxFindings,
    });
    expect(
      normalizeProjectReviewInput({ family: "security", scope: "Scope", maxFindings: 0 })
        .maxFindings,
    ).toBe(PROJECT_REVIEW_LIMITS.minFindings);
    expect(normalizeProjectReviewInput({ family: "security", scope: "Scope" }).maxFindings).toBe(
      PROJECT_REVIEW_LIMITS.maxFindings,
    );
  });
});

describe("projectReview output schemas reuse the shared finding and coverage shapes", () => {
  it("uses the shared agent-cell finding fragments in analysis and final outputs", () => {
    const analysisSchema = projectReviewAnalysisShape.jsonSchema as {
      readonly properties?: Record<string, unknown>;
    };
    const outputSchema = projectReviewOutput.jsonSchema as {
      readonly properties?: Record<string, unknown>;
    };

    expect(analysisSchema.properties?.findings).toEqual(agentCellFindingsJsonSchema);
    expect(outputSchema.properties?.findings).toEqual(agentCellFindingsJsonSchema);
    expect(outputSchema.properties?.evidenceCoverage).toEqual(evidenceCoverageJsonSchema);
    expect(agentCellFindingsJsonSchema.items).toBe(agentCellFindingJsonSchema);
    expect(projectReviewOutput.diagnostics({ ...validAnalysis, family: "security" })).toEqual([]);
  });

  it("rejects competing finding fields, bad enums and over-bounds arrays", () => {
    expect(projectReviewAnalysisShape.diagnostics(validAnalysis)).toEqual([]);
    expect(
      projectReviewAnalysisShape.diagnostics({
        status: "completed",
        summary: "Done.",
        findings: [{ severity: "critical", summary: "Bad enum" }],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      projectReviewAnalysisShape.diagnostics({
        status: "completed",
        summary: "Done.",
        findings: [{ severity: "advisory", summary: "Extra", category: "x" }],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      projectReviewAnalysisShape.diagnostics({
        status: "completed",
        summary: "Done.",
        findings: Array.from({ length: 21 }, () => ({ severity: "advisory", summary: "F" })),
      }).length,
    ).toBeGreaterThan(0);
  });

  it("accepts optional deterministic metadata on the final output and rejects unknown fields", () => {
    const output = {
      ...validAnalysis,
      family: "review-of-review",
      evidenceCoverage: {
        entries: 2,
        truncated: false,
        coverage: "complete" as const,
        diagnostics: [{ code: "missing-source", message: "one run missing" }],
      },
      runIds: ["run-1", "run-2"],
      projectFlowStore: "absent" as const,
    };
    expect(projectReviewOutput.diagnostics(output)).toEqual([]);
    expect(projectReviewOutput.diagnostics({ ...output, extra: true }).length).toBeGreaterThan(0);
    expect(
      projectReviewOutput.diagnostics({
        ...output,
        evidenceCoverage: { entries: 1, truncated: false, coverage: "bad" },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      projectReviewOutput.diagnostics({
        ...output,
        projectFlowStore: "unknown",
      }).length,
    ).toBeGreaterThan(0);
  });
});

describe("persisted prepared review validation", () => {
  const contracts = {
    schemaVersion: 1 as const,
    consumer: "projectReview" as const,
    snapshot: {
      schemaVersion: 1 as const,
      consumer: "projectReview" as const,
      architecture: { mode: "optional" as const, context: { availability: "absent" as const } },
      verification: {
        ok: true as const,
        contract: { schemaVersion: 1 as const, source: "none" as const, commands: {} },
      },
      surface: { ok: true as const, present: false as const },
    },
    sections: {
      verification: "## Project verification contract\n\nSource: file",
      surface: "## Project surface contract\n\nSource: none",
    },
  };
  const prepared = {
    input: {
      family: "security",
      scope: "Review the package.",
      maxFindings: 10,
    },
    contracts,
  };

  it("accepts a valid prepared context and rejects missing or corrupt fields", () => {
    expect(validatePersistedProjectReviewPrepared(prepared)).toEqual({ ok: true, value: prepared });
    for (const invalid of [
      null,
      [],
      {},
      { ...prepared, input: { ...prepared.input, family: "bad" } },
      { ...prepared, input: { ...prepared.input, scope: "" } },
      { ...prepared, input: { ...prepared.input, maxFindings: 0 } },
      { ...prepared, contracts: { ...contracts, extra: true } },
      { ...prepared, contracts: { ...contracts, consumer: "retro" } },
      { ...prepared, projectFlowStore: "unknown" },
      { ...prepared, extra: true },
      { ...prepared, input: { ...prepared.input, extra: true } },
      { ...prepared, input: { ...prepared.input, paths: ["src/a.ts", 42] } },
      { ...prepared, input: { ...prepared.input, context: 42 } },
      { ...prepared, input: { ...prepared.input, runIds: ["run-1", ""] } },
      { ...prepared, evidenceDigest: 42 },
      { ...prepared, evidenceCoverage: { entries: 1, truncated: false, coverage: "mostly" } },
      {
        ...prepared,
        evidenceCoverage: { entries: 1, truncated: false, coverage: "complete", extra: true },
      },
      { ...prepared, runIds: ["run-1", ""] },
      { ...prepared, projectFlowsDigest: 42 },
    ]) {
      expect(validatePersistedProjectReviewPrepared(invalid).ok).toBe(false);
    }

    const full = {
      ...prepared,
      input: {
        ...prepared.input,
        paths: ["src/a.ts"],
        context: "supporting context",
        runIds: ["run-1"],
      },
      contracts: {
        ...contracts,
        snapshot: {
          ...contracts.snapshot,
          architecture: {
            mode: "optional" as const,
            context: {
              availability: "degraded" as const,
              section: "## Project architecture context\n\nDocs",
            },
          },
        },
        sections: {
          ...contracts.sections,
          architecture: "## Project architecture context\n\nDocs",
        },
      },
      evidenceDigest: "## Recent review and retro evidence\n\nRun run-1",
      evidenceCoverage: {
        entries: 1,
        truncated: false,
        coverage: "complete",
        diagnostics: [{ code: "missing-source", message: "one run missing" }],
      },
      runIds: ["run-1"],
      projectFlowsDigest: "## Project flow store (.mountain/flows)\n\nAvailability: absent",
      projectFlowStore: "absent",
    };
    expect(validatePersistedProjectReviewPrepared(full)).toEqual({ ok: true, value: full });
  });
});
