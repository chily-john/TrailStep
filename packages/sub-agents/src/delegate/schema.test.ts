import { describe, expect, it } from "vitest";

import { delegateInputShape, normalizeDelegateInput } from "./schema.js";

const architecture = `## Project architecture

### Critical product guarantees (architecture/charter.md)

ARCH_TOKEN: run continuity is a disk read.`;

const inputSchemaProperties = (
  delegateInputShape.jsonSchema as {
    readonly properties?: Record<string, { readonly description?: string }>;
  }
).properties;

describe("delegate architecture input", () => {
  it("accepts a string architecture and documents it as normative", () => {
    expect(delegateInputShape.diagnostics({ task: "Fix parser", architecture })).toEqual([]);
    expect(inputSchemaProperties?.architecture?.description).toContain("normative");
    expect(inputSchemaProperties?.architecture?.description).toContain("Pre-rendered markdown");
  });

  it("rejects a non-string architecture", () => {
    const diagnostics = delegateInputShape.diagnostics({ task: "Fix parser", architecture: 42 });

    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.some((diagnostic) => diagnostic.path.includes("architecture"))).toBe(true);
  });

  it("normalizes the architecture text without paraphrasing and drops blank values", () => {
    expect(normalizeDelegateInput({ task: "Fix parser", architecture }).architecture).toBe(
      architecture,
    );
    expect(
      normalizeDelegateInput({ task: "Fix parser", architecture: "  \n\t " }).architecture,
    ).toBeUndefined();
  });
});
