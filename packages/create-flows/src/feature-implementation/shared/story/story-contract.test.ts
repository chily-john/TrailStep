import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

describe("story implementation contract", () => {
  it("uses TrailStep naming in workflow guidance and implementation doc markers", async () => {
    const storyContract = await readFile(
      join(import.meta.dirname, "../../prompts/story-implementation-contract.md"),
      "utf8",
    );
    const implementationDocFormat = await readFile(
      join(import.meta.dirname, "../../prompts/implementation-doc-format.md"),
      "utf8",
    );

    expect(storyContract).toContain("TrailStep-created isolated worktree/branch");
    expect(storyContract).toContain("TrailStep creates the reviewed story commit");
    const legacyProductName = "Step" + "Kit";
    expect(storyContract).not.toContain(`${legacyProductName}-created isolated worktree/branch`);
    expect(storyContract).not.toContain(`${legacyProductName} creates the reviewed story commit`);
    expect(implementationDocFormat).toContain("<!-- trailstep-story-boundary -->");
  });

  it("pins the red/green evidence, vacuous-test, ownership, and caller-path bullets", async () => {
    const methodology = await readFile(
      join(import.meta.dirname, "../../prompts/feature-methodology.md"),
      "utf8",
    );
    const storyContract = await readFile(
      join(import.meta.dirname, "../../prompts/story-implementation-contract.md"),
      "utf8",
    );

    for (const prompt of [methodology, storyContract]) {
      expect(prompt).toContain("observed failure text");
      expect(prompt).toContain("expect(true).toBe(true)");
      expect(prompt).toContain("ran no tests");
      expect(prompt).toContain("name the existing home");
      expect(prompt).toContain("the caller's path must be one call");
    }

    expect(methodology).toContain("A red test is red only when its failing assertion is caused");
    expect(storyContract).toContain(
      "keep the triple (command, failing assertion, observed failure text)",
    );
    expect(storyContract).toContain("Fill `testAudit` on every review");
    expect(storyContract).toContain("`Tests pass` without that evidence is not completion");
  });
});
