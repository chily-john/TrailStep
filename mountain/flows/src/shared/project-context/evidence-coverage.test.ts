import { jsonSchema } from "@trailstep/authoring";
import { describe, expect, it } from "vitest";

import {
  type EvidenceCoverage,
  evidenceCoverageFromDigest,
  evidenceCoverageJsonSchema,
} from "./project-context.js";

const compiledCoverageSchema = jsonSchema<EvidenceCoverage>(evidenceCoverageJsonSchema);

describe("shared evidence coverage shape", () => {
  it("validates the bounded closed shape and rejects invalid coverage values", () => {
    const valid: EvidenceCoverage = {
      entries: 2,
      truncated: false,
      coverage: "complete",
      diagnostics: [{ code: "partial-coverage", message: "some detail" }],
    };
    expect(compiledCoverageSchema.diagnostics(valid)).toEqual([]);
    expect(
      compiledCoverageSchema.diagnostics({
        entries: 0,
        truncated: true,
        coverage: "unknown",
      }),
    ).toEqual([]);

    expect(
      compiledCoverageSchema.diagnostics({
        entries: 1,
        truncated: false,
        coverage: "mostly",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      compiledCoverageSchema.diagnostics({
        entries: 1,
        truncated: false,
        coverage: "complete",
        extra: true,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      compiledCoverageSchema.diagnostics({
        entries: -1,
        truncated: false,
        coverage: "complete",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      compiledCoverageSchema.diagnostics({
        entries: 51,
        truncated: false,
        coverage: "complete",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      compiledCoverageSchema.diagnostics({
        entries: 0,
        truncated: false,
        coverage: "complete",
        diagnostics: Array.from({ length: 17 }, () => ({ code: "missing-source" })),
      }).length,
    ).toBeGreaterThan(0);
    expect(
      compiledCoverageSchema.diagnostics({
        entries: 0,
        truncated: false,
        coverage: "complete",
        diagnostics: [{ code: "x".repeat(101) }],
      }).length,
    ).toBeGreaterThan(0);
  });

  it("projects digest coverage and bounds entries, diagnostics and message lengths", () => {
    const diagnostics = Array.from({ length: 20 }, (_, index) => ({
      code: index === 0 ? "c".repeat(150) : `code-${index}`,
      message: index === 0 ? "m".repeat(400) : undefined,
    }));
    const coverage = evidenceCoverageFromDigest({
      entries: Array.from({ length: 60 }, () => ({})),
      truncated: true,
      coverage: "partial",
      diagnostics,
    });

    expect(coverage.entries).toBe(50);
    expect(coverage.truncated).toBe(true);
    expect(coverage.coverage).toBe("partial");
    expect(coverage.diagnostics).toHaveLength(16);
    expect(coverage.diagnostics?.[0]?.code).toHaveLength(100);
    expect(coverage.diagnostics?.[0]?.message).toHaveLength(300);
    expect(coverage.diagnostics?.[1]?.message).toBeUndefined();
    expect(compiledCoverageSchema.diagnostics(coverage)).toEqual([]);

    expect(
      evidenceCoverageFromDigest({
        entries: [],
        truncated: false,
        coverage: "complete",
        diagnostics: [],
      }),
    ).toEqual({ entries: 0, truncated: false, coverage: "complete" });
  });
});
