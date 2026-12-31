import { describe, expect, it } from "vitest";

import { renderDegradedVerificationSection, renderOptionalArchitectureSection } from "./render.js";

describe("optional project context rendering", () => {
  it("renders published architecture documents with provenance headings and bounded notes", () => {
    const section = renderOptionalArchitectureSection(
      [
        { relativePath: "README.md", content: "# Project docs\n" },
        { relativePath: "charter.md", content: "## Guarantees\n\nDurable writes." },
        { relativePath: "decisions/ARCH-001.md", content: "# ARCH-001\n\nOwnership." },
      ],
      ["Published architecture document .mountain/open-questions.md is missing."],
    );

    expect(section.startsWith("## Project architecture context\n\n")).toBe(true);
    expect(section).toContain("### .mountain/README.md\n\n# Project docs");
    expect(section).toContain("### .mountain/charter.md\n\n## Guarantees");
    expect(section).toContain("### .mountain/decisions/ARCH-001.md\n\n# ARCH-001");
    expect(section).toContain(
      "Notes:\n- Published architecture document .mountain/open-questions.md is missing.",
    );
  });

  it("renders an explicit degraded verification section naming the failure code and message", () => {
    const section = renderDegradedVerificationSection({
      code: "verification_contract_invalid",
      message: "Project verification contract is not valid JSON",
    });

    expect(section.startsWith("## Project verification contract\n\n")).toBe(true);
    expect(section).toContain("Source: degraded");
    expect(section).toContain(
      "verification_contract_invalid: Project verification contract is not valid JSON",
    );
    expect(section).toMatch(/instead of inventing commands/i);
  });
});
