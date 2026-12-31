import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import {
  loadOptionalArchitecture,
  renderDegradedVerificationSection,
  renderOptionalArchitectureSection,
} from "./optional-architecture.js";

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

describe("loadOptionalArchitecture", () => {
  it("returns absent when the project directory or .mountain README is missing", async () => {
    const root = tmpProject("trailstep-optional-arch-absent-");
    expect(await loadOptionalArchitecture(undefined)).toEqual({ availability: "absent" });
    expect(await loadOptionalArchitecture(root)).toEqual({ availability: "absent" });
  });

  it("renders bounded published architecture documents and notes when present", async () => {
    const root = tmpProject("trailstep-optional-arch-present-");
    await writeAt(root, ".mountain/README.md", "# Docs\n");
    await writeAt(root, ".mountain/charter.md", "# Charter\n\nDurable boundaries.\n");
    await writeAt(root, ".mountain/open-questions.md", "# Questions\n\nNone.\n");
    await writeAt(root, ".mountain/decisions/ARCH-001.md", "# ARCH-001\n\nDecision.\n");

    const context = await loadOptionalArchitecture(root);
    expect(context.availability).toBe("present");
    expect(context.section).toContain("### .mountain/README.md");
    expect(context.section).toContain("Durable boundaries.");
    expect(context.notes).toBeUndefined();
  });

  it("degrades incomplete or truncated context with bounded notes", async () => {
    const root = tmpProject("trailstep-optional-arch-degraded-");
    await writeAt(root, ".mountain/README.md", "# Docs\n");
    const incomplete = await loadOptionalArchitecture(root);
    expect(incomplete.availability).toBe("degraded");
    expect(incomplete.notes).toEqual(
      expect.arrayContaining([
        expect.stringContaining(".mountain/charter.md is missing"),
        expect.stringContaining(".mountain/decisions/ is missing"),
      ]),
    );

    const boundedRoot = tmpProject("trailstep-optional-arch-bounded-");
    await writeAt(boundedRoot, ".mountain/README.md", "# Docs\n");
    await writeAt(boundedRoot, ".mountain/charter.md", `x${"y".repeat(20_000)}`);
    await writeAt(boundedRoot, ".mountain/open-questions.md", "# Questions\n");
    for (let index = 1; index <= 25; index += 1) {
      const id = String(index).padStart(3, "0");
      await writeAt(boundedRoot, `.mountain/decisions/ARCH-${id}.md`, `# ARCH-${id}\n`);
    }
    const bounded = await loadOptionalArchitecture(boundedRoot);
    expect(bounded.notes).toEqual(
      expect.arrayContaining([
        expect.stringContaining("first 20 of 25 decision documents"),
        expect.stringContaining(".mountain/charter.md was truncated"),
      ]),
    );
    expect((bounded.section ?? "").length).toBeLessThanOrEqual(32_000 + 4_000);
    expect(bounded.section).not.toContain("ARCH-021");
  });
});

describe("optional architecture section rendering", () => {
  it("renders provenance headings and bounded notes", () => {
    const section = renderOptionalArchitectureSection(
      [{ relativePath: "charter.md", content: "## Guarantees\n\nDurable writes." }],
      ["Published architecture document .mountain/open-questions.md is missing."],
    );
    expect(section.startsWith("## Project architecture context\n\n")).toBe(true);
    expect(section).toContain("### .mountain/charter.md");
    expect(section).toContain(
      "Notes:\n- Published architecture document .mountain/open-questions.md is missing.",
    );
  });

  it("renders degraded verification sections differently for working and read-only modes", () => {
    const working = renderDegradedVerificationSection({
      code: "verification_contract_invalid",
      message: "bad json",
    });
    const readonly = renderDegradedVerificationSection({
      code: "verification_contract_invalid",
      message: "bad json",
      mode: "readonly",
    });
    expect(working).toContain("Source: degraded");
    expect(working).toContain("verification_contract_invalid: bad json");
    expect(readonly).toContain("Read-only context");
    expect(readonly).not.toContain("Implementers:");
  });
});
