import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import type { ArchitectureFileContents, ArchitectureRef } from "./architecture-context.types.js";
import { parseCharterSections, resolveArchitectureContext } from "./resolve.js";

const STEP_ID = "create-or-improve-implementation-strategy";

async function fixtureFiles(): Promise<ArchitectureFileContents> {
  const root = new URL("./fixtures/accepted/architecture/", import.meta.url);
  const read = async (path: string): Promise<string> => readFile(new URL(path, root), "utf8");
  const [charter, openQuestions, coverage, unchecked, decision] = await Promise.all([
    read("charter.md"),
    read("open-questions.md"),
    read("coverage.md"),
    read("unchecked.md"),
    read("decisions/ARCH-006.md"),
  ]);
  return {
    "charter.md": charter,
    "open-questions.md": openQuestions,
    "coverage.md": coverage,
    "unchecked.md": unchecked,
    "decisions/ARCH-006.md": decision,
  };
}

describe("resolveArchitectureContext", () => {
  it("resolves a charter ref to exactly that section, not the whole charter", async () => {
    const result = resolveArchitectureContext({
      refs: ["charter#critical-product-guarantees"],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.context.refs).toHaveLength(1);
    const [guarantees] = result.context.refs;
    expect(guarantees?.heading).toBe("Critical product guarantees");
    expect(guarantees?.sourcePath).toBe("charter.md");
    expect(guarantees?.content).toContain("Run continuity is a disk read");
    expect(guarantees?.content).not.toContain("## Named replaceable boundaries");
    expect(guarantees?.content).not.toContain("Important non-goals");
    expect(guarantees?.content).not.toContain("TrailStep is a local");
    expect(guarantees?.content).not.toContain("Run store and durable artifacts");
  });

  it("keeps a section's ### subsections inside it", async () => {
    const result = resolveArchitectureContext({
      refs: ["charter#named-replaceable-boundaries"],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const content = result.context.refs[0]?.content ?? "";
    expect(content).toContain("### @trailstep/core public namespace");
    expect(content).toContain("### Run store and durable artifacts");
    expect(content).not.toContain("## Determinism and durability expectations");
  });

  it("resolves a decision file to its title and body", async () => {
    const result = resolveArchitectureContext({
      refs: ["decision/ARCH-006"],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const [decision] = result.context.refs;
    expect(decision?.heading).toContain("ARCH-006");
    expect(decision?.sourcePath).toBe("decisions/ARCH-006.md");
    expect(decision?.content).toContain("## Decision");
    expect(decision?.content).not.toMatch(/^# ARCH-006/u);
  });

  it("resolves a named whole file", async () => {
    const result = resolveArchitectureContext({
      refs: ["open-questions"],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const [openQuestions] = result.context.refs;
    expect(openQuestions?.heading).toBe("Accepted Open Questions and Assumptions");
    expect(openQuestions?.sourcePath).toBe("open-questions.md");
    expect(openQuestions?.content).toContain("ARCH-Q-001");
    expect(openQuestions?.content).not.toContain("Critical product guarantees");
  });

  it("preserves declaration order and drops duplicate refs", async () => {
    const result = resolveArchitectureContext({
      refs: [
        "charter#named-replaceable-boundaries",
        "charter#critical-product-guarantees",
        "charter#critical-product-guarantees",
      ],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.context.refs.map((entry) => entry.ref)).toEqual([
      "charter#named-replaceable-boundaries",
      "charter#critical-product-guarantees",
    ]);
  });

  it("returns an empty context for an empty ref list", async () => {
    const result = resolveArchitectureContext({
      refs: [],
      files: {},
      stepId: STEP_ID,
    });

    expect(result).toEqual({ ok: true, context: { refs: [] } });
  });

  it("fails with architecture_context_ref_unknown for a missing charter section", async () => {
    const result = resolveArchitectureContext({
      refs: ["charter#no-such-section"],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_ref_unknown");
    expect(result.failure.message).toContain(STEP_ID);
    expect(result.failure.message).toContain("charter#no-such-section");
    expect(result.failure.message).toContain("no-such-section");
  });

  it("fails with architecture_context_ref_unknown for a missing decision file", async () => {
    const result = resolveArchitectureContext({
      refs: ["decision/ARCH-999"],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_ref_unknown");
    expect(result.failure.message).toContain("decision/ARCH-999");
    expect(result.failure.message).toContain("architecture/decisions/ARCH-999.md");
  });

  it("fails with architecture_context_ref_unknown for an invalid ref grammar", async () => {
    const result = resolveArchitectureContext({
      refs: ["advisories" as ArchitectureRef],
      files: await fixtureFiles(),
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_ref_unknown");
    expect(result.failure.message).toContain("advisories");
  });

  it("fails with architecture_context_ref_ambiguous when two headings share a slug", async () => {
    const result = resolveArchitectureContext({
      refs: ["charter#do-it-now"],
      files: {
        "charter.md": [
          "# Accepted Architecture Charter",
          "",
          "## Do it now",
          "",
          "First ruling.",
          "",
          "## Do it, now!",
          "",
          "Second ruling.",
        ].join("\n"),
      },
      stepId: STEP_ID,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_ref_ambiguous");
    expect(result.failure.message).toContain("Do it now");
    expect(result.failure.message).toContain("Do it, now!");
    expect(result.failure.details?.headings).toEqual(["Do it now", "Do it, now!"]);
  });

  it("ignores `## ` lines inside a fenced code block", () => {
    const sections = parseCharterSections(
      [
        "# Accepted Architecture Charter",
        "",
        "## Critical product guarantees",
        "",
        "- Keep runs durable.",
        "",
        "```md",
        "## Not a heading",
        "```",
        "",
        "- Still inside the guarantees section.",
        "",
        "## Named replaceable boundaries",
        "",
        "- Provider flags stay out of workflow definitions.",
      ].join("\n"),
    );

    expect(sections.map((section) => section.heading)).toEqual([
      "Critical product guarantees",
      "Named replaceable boundaries",
    ]);
    expect(sections[0]?.content).toContain("## Not a heading");
    expect(sections[0]?.content).toContain("Still inside the guarantees section.");
  });
});
