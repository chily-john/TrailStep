import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import {
  evidenceCoverageFromDigest,
  loadOptionalProjectContext,
  type OptionalArchitectureContext,
  type OptionalProjectContext,
  type OptionalVerificationContext,
  PROJECT_CONTEXT_LIMITS,
} from "./project-context.js";

async function writeFileAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

describe("optional project context door", () => {
  it("degrades incomplete .mountain/ context and malformed verification data with bounded notes", async () => {
    const root = tmpProject("trailstep-optional-context-door-");
    await writeFileAt(root, ".mountain/README.md", "# Docs\n");
    await writeFileAt(root, ".mountain/verification.json", "{ broken");

    const context: OptionalProjectContext = await loadOptionalProjectContext({
      projectDirectory: root,
      stepId: "prepare-review",
    });
    const architecture: OptionalArchitectureContext = context.architecture;
    const verification: OptionalVerificationContext = context.verification;

    expect(architecture.availability).toBe("degraded");
    expect(verification.availability).toBe("degraded");
    expect(context.verification.notes?.length).toBeLessThanOrEqual(PROJECT_CONTEXT_LIMITS.maxNotes);
    for (const note of context.architecture.notes ?? []) {
      expect(note.length).toBeLessThanOrEqual(PROJECT_CONTEXT_LIMITS.maxNoteLength);
    }
    for (const note of context.verification.notes ?? []) {
      expect(note.length).toBeLessThanOrEqual(PROJECT_CONTEXT_LIMITS.maxNoteLength);
    }
  });

  it("keeps a project with no .mountain/ directory as a successful absent context", async () => {
    const root = tmpProject("trailstep-optional-context-door-absent-");

    const context = await loadOptionalProjectContext({
      projectDirectory: root,
      stepId: "prepare-review",
    });

    expect(context.architecture).toEqual({ availability: "absent" });
    expect(context.verification.availability).toBe("absent");
    expect(context.verification.section).toContain("No verification commands are available");
  });

  it("exposes the shared digest-to-coverage projection through the door", () => {
    const coverage = evidenceCoverageFromDigest({
      entries: [{}, {}],
      truncated: true,
      coverage: "partial",
      diagnostics: [{ code: "budget-exceeded", message: "limit reached" }],
    });

    expect(coverage).toEqual({
      entries: 2,
      truncated: true,
      coverage: "partial",
      diagnostics: [{ code: "budget-exceeded", message: "limit reached" }],
    });
  });
});
