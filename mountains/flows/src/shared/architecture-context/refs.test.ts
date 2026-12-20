import { describe, expect, it } from "vitest";

import type { ArchitectureRef } from "./architecture-context.types.js";
import { architectureFilePath, charterSlug, parseArchitectureRef } from "./refs.js";

describe("charterSlug", () => {
  it("lowercases the heading and turns spaces into hyphens", () => {
    expect(charterSlug("Critical product guarantees")).toBe("critical-product-guarantees");
    expect(charterSlug("Named replaceable boundaries")).toBe("named-replaceable-boundaries");
  });

  it("drops punctuation such as @ and /", () => {
    expect(charterSlug("@trailstep/core public namespace")).toBe("trailstepcore-public-namespace");
    expect(charterSlug("Don't break things!")).toBe("dont-break-things");
  });
});

describe("parseArchitectureRef", () => {
  it("parses the three ref families", () => {
    expect(parseArchitectureRef("charter#product-purpose")).toEqual({
      kind: "charter",
      ref: "charter#product-purpose",
      slug: "product-purpose",
    });
    expect(parseArchitectureRef("decision/ARCH-006")).toEqual({
      kind: "decision",
      ref: "decision/ARCH-006",
      id: "ARCH-006",
    });
    expect(parseArchitectureRef("open-questions")).toEqual({
      kind: "file",
      ref: "open-questions",
      file: "open-questions",
    });
  });

  it("rejects refs outside the grammar", () => {
    expect(parseArchitectureRef("charter" as ArchitectureRef)).toBeUndefined();
    expect(parseArchitectureRef("charter#" as ArchitectureRef)).toBeUndefined();
    expect(parseArchitectureRef("charter#has space" as ArchitectureRef)).toBeUndefined();
    expect(parseArchitectureRef("decision/" as ArchitectureRef)).toBeUndefined();
    expect(parseArchitectureRef("decisions/ARCH-006" as ArchitectureRef)).toBeUndefined();
    expect(parseArchitectureRef("advisories" as ArchitectureRef)).toBeUndefined();
  });
});

describe("architectureFilePath", () => {
  it("maps each ref family to the file it reads", () => {
    expect(architectureFilePath("charter#product-purpose")).toBe("charter.md");
    expect(architectureFilePath("decision/ARCH-006")).toBe("decisions/ARCH-006.md");
    expect(architectureFilePath("open-questions")).toBe("open-questions.md");
    expect(architectureFilePath("coverage")).toBe("coverage.md");
    expect(architectureFilePath("unchecked")).toBe("unchecked.md");
  });

  it("returns undefined for an invalid ref", () => {
    expect(architectureFilePath("bogus" as ArchitectureRef)).toBeUndefined();
  });
});
