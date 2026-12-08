import { describe, expect, it } from "vitest";

import type { ResolvedArchitectureContext } from "./architecture-context.types.js";
import { architectureSection } from "./render.js";

const context: ResolvedArchitectureContext = {
  refs: [
    {
      ref: "charter#critical-product-guarantees",
      heading: "Critical product guarantees",
      sourcePath: "charter.md",
      content: "GUARANTEE_TOKEN: run continuity is a disk read.",
    },
    {
      ref: "charter#named-replaceable-boundaries",
      heading: "Named replaceable boundaries",
      sourcePath: "charter.md",
      content: "### Provider adapter seam\n\nBOUNDARY_TOKEN: provider flags stay out of core.",
    },
    {
      ref: "charter#product-purpose",
      heading: "Product purpose",
      sourcePath: "charter.md",
      content: "PURPOSE_TOKEN: the project purpose.",
    },
  ],
};

describe("architectureSection", () => {
  it("returns an empty string for an empty ref list", () => {
    expect(architectureSection([], context)).toBe("");
    expect(architectureSection([], { refs: [] })).toBe("");
  });

  it("renders a Project architecture block with per-ref provenance headings", () => {
    const block = architectureSection(
      ["charter#critical-product-guarantees", "charter#named-replaceable-boundaries"],
      context,
    );

    expect(block.startsWith("## Project architecture")).toBe(true);
    expect(block).toContain("### Critical product guarantees (architecture/charter.md)");
    expect(block).toContain("GUARANTEE_TOKEN");
    expect(block).toContain("### Named replaceable boundaries (architecture/charter.md)");
    expect(block).toContain("### Provider adapter seam");
    expect(block).toContain("BOUNDARY_TOKEN");
  });

  it("renders only the declared refs even when the context holds more", () => {
    const block = architectureSection(["charter#critical-product-guarantees"], context);

    expect(block).toContain("GUARANTEE_TOKEN");
    expect(block).not.toContain("PURPOSE_TOKEN");
    expect(block).not.toContain("Product purpose");
    expect(block).not.toContain("BOUNDARY_TOKEN");
  });

  it("keeps declaration order", () => {
    const block = architectureSection(
      ["charter#named-replaceable-boundaries", "charter#critical-product-guarantees"],
      context,
    );

    expect(block.indexOf("BOUNDARY_TOKEN")).toBeLessThan(block.indexOf("GUARANTEE_TOKEN"));
  });

  it("throws when a declared ref was never resolved", () => {
    expect(() => architectureSection(["open-questions"], context)).toThrow(
      /architecture\/open-questions/,
    );
  });
});
