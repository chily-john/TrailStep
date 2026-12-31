import { describe, expect, it } from "vitest";

import { evidenceCoverageJsonSchema } from "../../shared/project-context/project-context.js";
import {
  normalizeRetroArtifacts,
  normalizeRetroInput,
  normalizeRetroObservations,
  normalizeRetroProposals,
} from "./normalize.js";
import { validatePersistedRetroPrepared } from "./prepared-state.js";
import {
  RETRO_LIMITS,
  RETRO_OBSERVATION_CATEGORIES,
  RETRO_PROPOSAL_KINDS,
  retroAnalysisShape,
  retroInput,
  retroOutput,
} from "./schema.js";

const validAnalysis = {
  status: "completed",
  summary: "Analysed recent run evidence.",
  observations: [
    {
      statement: "One observed pattern.",
      category: "evidence",
      evidenceRunIds: ["run-1"],
    },
  ],
  proposals: [
    {
      kind: "workflow-refinement",
      summary: "Tighten the bounded query.",
      rationale: "The digest was truncated at the default limit.",
      target: "mountain/flows",
      evidenceRunIds: ["run-1"],
    },
  ],
};

describe("retro input schema", () => {
  it("accepts an empty object and the full documented optional surface", () => {
    expect(retroInput.validate({})).toBe(true);
    expect(
      retroInput.diagnostics({
        since: "2026-01-01T00:00:00.000Z",
        limit: 5,
        workflowId: "project-review",
        focus: "Bounded evidence quality.",
        scope: "Recent runs in this project.",
      }),
    ).toEqual([]);
    const schema = retroInput.jsonSchema as {
      readonly required?: readonly string[];
      readonly additionalProperties?: boolean;
      readonly properties?: Record<string, unknown>;
    };
    expect(schema.required).toBeUndefined();
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      "focus",
      "limit",
      "scope",
      "since",
      "workflowId",
    ]);
  });

  it("rejects unknown fields and out-of-bounds or malformed optional fields", () => {
    const diagnosticsFor = (input: Record<string, unknown>) => retroInput.diagnostics(input);

    expect(diagnosticsFor({ extra: true }).length).toBeGreaterThan(0);
    expect(diagnosticsFor({ since: "not-a-timestamp" }).length).toBeGreaterThan(0);
    expect(
      diagnosticsFor({ since: "x".repeat(RETRO_LIMITS.maxSinceLength + 1) }).length,
    ).toBeGreaterThan(0);
    for (const limit of [0, 51, 1.5, "many"]) {
      expect(diagnosticsFor({ limit }).length).toBeGreaterThan(0);
    }
    expect(diagnosticsFor({ workflowId: "" }).length).toBeGreaterThan(0);
    expect(diagnosticsFor({ workflowId: "   " }).length).toBeGreaterThan(0);
    expect(
      diagnosticsFor({
        workflowId: "x".repeat(RETRO_LIMITS.maxWorkflowIdLength + 1),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({ focus: "x".repeat(RETRO_LIMITS.maxFocusLength + 1) }).length,
    ).toBeGreaterThan(0);
    expect(
      diagnosticsFor({ scope: "x".repeat(RETRO_LIMITS.maxScopeLength + 1) }).length,
    ).toBeGreaterThan(0);
  });

  it("normalizes trimmed optional text and clamps the limit", () => {
    expect(normalizeRetroInput({})).toEqual({ limit: RETRO_LIMITS.defaultLimit });
    expect(
      normalizeRetroInput({
        since: " 2026-01-01T00:00:00Z ",
        limit: 99,
        workflowId: " project-review ",
        focus: "  focus  ",
        scope: "  scope  ",
      }),
    ).toEqual({
      since: "2026-01-01T00:00:00Z",
      limit: RETRO_LIMITS.maxLimit,
      workflowId: "project-review",
      focus: "focus",
      scope: "scope",
    });
    expect(normalizeRetroInput({ limit: 0 }).limit).toBe(RETRO_LIMITS.minLimit);
  });
});

describe("retro output schemas reuse the shared coverage shape", () => {
  it("uses shared evidence coverage in the final output and rejects unknown fields", () => {
    const outputSchema = retroOutput.jsonSchema as {
      readonly properties?: Record<string, unknown>;
    };
    expect(outputSchema.properties?.evidenceCoverage).toEqual(evidenceCoverageJsonSchema);

    const output = {
      status: "completed",
      summary: "Analysed recent run evidence.",
      observations: validAnalysis.observations,
      proposals: validAnalysis.proposals,
      evidenceCoverage: {
        entries: 1,
        truncated: false,
        coverage: "complete",
        diagnostics: [{ code: "partial-coverage", message: "bounded" }],
      },
      projectFlowStore: "absent",
      artifacts: [{ name: "digest", path: "artifacts/digest.md", mediaType: "text/markdown" }],
    };
    expect(retroAnalysisShape.diagnostics(validAnalysis)).toEqual([]);
    expect(retroOutput.diagnostics(output)).toEqual([]);
    expect(retroOutput.diagnostics({ ...output, extra: true }).length).toBeGreaterThan(0);
    expect(
      retroOutput.diagnostics({
        ...output,
        evidenceCoverage: { entries: 1, truncated: false, coverage: "bad" },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      retroOutput.diagnostics({ ...output, projectFlowStore: "unknown" }).length,
    ).toBeGreaterThan(0);
    expect(
      retroOutput.diagnostics({
        ...output,
        artifacts: Array.from({ length: RETRO_LIMITS.maxArtifacts + 1 }, () => ({
          name: "digest",
          path: "artifacts/digest.md",
        })),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      retroOutput.diagnostics({
        ...output,
        artifacts: [
          { name: "n".repeat(RETRO_LIMITS.maxArtifactNameLength + 1), path: "a" },
          { name: "a", path: "p".repeat(RETRO_LIMITS.maxArtifactPathLength + 1) },
          {
            name: "a",
            path: "a",
            mediaType: "m".repeat(RETRO_LIMITS.maxArtifactMediaTypeLength + 1),
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
  });

  it("enforces bounded observation and proposal vocabularies and array bounds", () => {
    expect(RETRO_OBSERVATION_CATEGORIES).toContain("generalization");
    expect(RETRO_PROPOSAL_KINDS).toEqual([
      "workflow-refinement",
      "prompt-refinement",
      "open-issue",
      "promotion",
      "process-change",
    ]);

    const invalidObservation = (overrides: Record<string, unknown>) =>
      retroAnalysisShape.diagnostics({
        ...validAnalysis,
        observations: [{ statement: "Observed.", evidenceRunIds: [], ...overrides }],
      });
    expect(invalidObservation({ category: "unknown" }).length).toBeGreaterThan(0);
    expect(invalidObservation({ extra: true }).length).toBeGreaterThan(0);
    expect(
      invalidObservation({ statement: "x".repeat(RETRO_LIMITS.maxStatementLength + 1) }).length,
    ).toBeGreaterThan(0);
    expect(
      invalidObservation({
        evidenceRunIds: Array.from({ length: RETRO_LIMITS.maxEvidenceRunIds + 1 }, () => "run-1"),
      }).length,
    ).toBeGreaterThan(0);

    const invalidProposal = (overrides: Record<string, unknown>) =>
      retroAnalysisShape.diagnostics({
        ...validAnalysis,
        proposals: [
          {
            kind: "promotion",
            summary: "Promote a flow.",
            rationale: "Reusable across projects.",
            evidenceRunIds: [],
            ...overrides,
          },
        ],
      });
    expect(invalidProposal({ kind: "rewrite-everything" }).length).toBeGreaterThan(0);
    expect(
      invalidProposal({ target: "x".repeat(RETRO_LIMITS.maxTargetLength + 1) }).length,
    ).toBeGreaterThan(0);
    expect(
      retroAnalysisShape.diagnostics({
        ...validAnalysis,
        observations: Array.from({ length: RETRO_LIMITS.maxObservations + 1 }, () => ({
          statement: "Observed.",
          evidenceRunIds: [],
        })),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      retroAnalysisShape.diagnostics({
        ...validAnalysis,
        proposals: Array.from({ length: RETRO_LIMITS.maxProposals + 1 }, () => ({
          kind: "open-issue",
          summary: "Open issue.",
          rationale: "Worth tracking.",
          evidenceRunIds: [],
        })),
      }).length,
    ).toBeGreaterThan(0);
  });

  it("normalizes observations, proposals and artifacts with bounds and closed items", () => {
    const observations = normalizeRetroObservations([
      { statement: "  Observed.  ", category: "workflow", evidenceRunIds: [" run-1 "] },
      { statement: "Missing ids." },
      { statement: "Bad category.", category: "other", evidenceRunIds: [] },
      { statement: "Extra.", evidenceRunIds: [], extra: true },
      {
        statement: "Truncated.",
        evidenceRunIds: Array.from(
          { length: RETRO_LIMITS.maxEvidenceRunIds + 2 },
          (_, index) => `run-${index}`,
        ),
      },
    ]);
    expect(observations).toHaveLength(2);
    expect(observations[0]).toEqual({
      statement: "Observed.",
      category: "workflow",
      evidenceRunIds: ["run-1"],
    });
    expect(observations[1]?.evidenceRunIds).toHaveLength(RETRO_LIMITS.maxEvidenceRunIds);

    const proposals = normalizeRetroProposals([
      {
        kind: "promotion",
        summary: " Promote. ",
        rationale: " Reusable. ",
        target: " trailleap ",
        evidenceRunIds: ["run-1"],
      },
      { kind: "unknown-kind", summary: "x", rationale: "y", evidenceRunIds: [] },
      { kind: "open-issue", summary: "x", rationale: "y", evidenceRunIds: [], extra: true },
    ]);
    expect(proposals).toEqual([
      {
        kind: "promotion",
        summary: "Promote.",
        rationale: "Reusable.",
        target: "trailleap",
        evidenceRunIds: ["run-1"],
      },
    ]);

    const artifacts = normalizeRetroArtifacts([
      { name: " digest ", path: " artifacts/digest.md ", mediaType: " text/markdown " },
      { name: "bad" },
      { name: "extra", path: "x", extra: true },
    ]);
    expect(artifacts).toEqual([
      { name: "digest", path: "artifacts/digest.md", mediaType: "text/markdown" },
    ]);
  });
});

describe("persisted prepared retro validation", () => {
  const contracts = {
    schemaVersion: 1 as const,
    consumer: "retro" as const,
    snapshot: {
      schemaVersion: 1 as const,
      consumer: "retro" as const,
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
    input: { limit: 20 },
    contracts,
    evidence: {
      digest: "## Recent run evidence\n\nCoverage: complete",
      coverage: { entries: 0, truncated: false, coverage: "complete" },
    },
    projectFlows: {
      digest: "## Project flow store (.mountain/flows)\n\nAvailability: absent",
      availability: "absent",
    },
  };

  it("accepts valid prepared state and rejects missing or corrupt fields", () => {
    expect(validatePersistedRetroPrepared(prepared)).toEqual({ ok: true, value: prepared });
    for (const invalid of [
      null,
      [],
      {},
      { ...prepared, input: { limit: 0 } },
      { ...prepared, input: { limit: 51 } },
      { ...prepared, input: { limit: 10, since: "bad" } },
      { ...prepared, input: { limit: 10, workflowId: "" } },
      { ...prepared, input: { limit: 10, focus: "x".repeat(RETRO_LIMITS.maxFocusLength + 1) } },
      { ...prepared, input: { limit: 10, scope: 42 } },
      { ...prepared, input: { limit: 10, extra: true } },
      { ...prepared, contracts: { ...contracts, extra: true } },
      { ...prepared, contracts: { ...contracts, consumer: "projectReview" } },
      { ...prepared, contracts: { ...contracts, sections: { verification: 42 } } },
      { ...prepared, evidence: { ...prepared.evidence, digest: 42 } },
      { ...prepared, evidence: { ...prepared.evidence, digest: "" } },
      {
        ...prepared,
        evidence: {
          ...prepared.evidence,
          coverage: { entries: 0, truncated: false, coverage: "mostly" },
        },
      },
      {
        ...prepared,
        evidence: {
          ...prepared.evidence,
          coverage: { entries: 0, truncated: false, coverage: "complete", extra: true },
        },
      },
      { ...prepared, evidence: { ...prepared.evidence, extra: true } },
      { ...prepared, evidence: [] },
      { ...prepared, projectFlows: { ...prepared.projectFlows, digest: 42 } },
      { ...prepared, projectFlows: { ...prepared.projectFlows, availability: "unknown" } },
      { ...prepared, projectFlows: { ...prepared.projectFlows, extra: true } },
      { ...prepared, projectFlows: [] },
      { ...prepared, extra: true },
    ]) {
      expect(validatePersistedRetroPrepared(invalid).ok).toBe(false);
    }

    const full = {
      ...prepared,
      input: {
        since: "2026-01-01T00:00:00.000Z",
        limit: 5,
        workflowId: "project-review",
        focus: "focus",
        scope: "scope",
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
      evidence: {
        digest: "## Recent run evidence\n\nCoverage: partial",
        coverage: {
          entries: 1,
          truncated: true,
          coverage: "partial",
          diagnostics: [{ code: "partial-coverage", message: "bounded" }],
        },
      },
      projectFlows: {
        digest: "## Project flow store (.mountain/flows)\n\nAvailability: present",
        availability: "present",
      },
    };
    expect(validatePersistedRetroPrepared(full)).toEqual({ ok: true, value: full });
  });
});
