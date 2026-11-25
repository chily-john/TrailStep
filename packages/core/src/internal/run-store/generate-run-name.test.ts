import { describe, expect, it } from "vitest";

import { deriveWorkflowExportName, generateRunName } from "./generate-run-name.js";

describe("run name generation", () => {
  it("generates the canonical run name", () => {
    expect(
      generateRunName({
        exportName: "review",
        now: () => new Date("2026-01-02T03:04:05.678Z"),
        randomSuffix: () => "aabbccdd",
      }),
    ).toBe("review-20260102-030405-aabbccdd");
  });

  it("derives the export name from raw workflow refs", () => {
    expect(deriveWorkflowExportName("pkg:someWorkflow")).toBe("someWorkflow");
    expect(deriveWorkflowExportName("pkg#bundleWorkflow")).toBe("bundleWorkflow");
    expect(deriveWorkflowExportName("./workflows/review.mjs")).toBe("review");
    expect(deriveWorkflowExportName("registered-workflow")).toBe("registered-workflow");
  });
});
