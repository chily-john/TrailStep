import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import {
  projectContractArchitectureAvailability,
  resolveProjectContracts,
} from "./project-contracts.js";

const VALID_VERIFICATION = {
  schemaVersion: 1,
  commands: {
    edit: "pnpm lint",
    focusedTests: "pnpm --filter pkg test:fast",
    fullGate: "pnpm verify",
    realSurface: "pnpm build",
    generatedSync: "pnpm generated:check",
  },
};

const VALID_SURFACE = {
  schemaVersion: 1,
  surfaces: { cli: { kind: "cli", cwd: "." } },
};

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function writeArchitecture(root: string): Promise<void> {
  await writeAt(root, ".mountain/README.md", "# Architecture\n");
  await writeAt(
    root,
    ".mountain/charter.md",
    [
      "# Charter",
      "## Product purpose",
      "Purpose.",
      "## Important non-goals",
      "Non-goals.",
      "## Critical product guarantees",
      "Guarantees.",
      "## Named replaceable boundaries",
      "Boundaries.",
      "## Determinism and durability expectations",
      "Durability.",
      "## Credible near-term axes of variation",
      "Axes.",
    ].join("\n\n"),
  );
}

async function writeVerification(root: string, value: unknown = VALID_VERIFICATION): Promise<void> {
  await writeAt(root, ".mountain/verification.json", JSON.stringify(value));
}

async function writeSurface(root: string, value: unknown = VALID_SURFACE): Promise<void> {
  await writeAt(root, ".mountain/validation.json", JSON.stringify(value));
}

describe("resolveProjectContracts policies", () => {
  it("resolves one orchestrator snapshot with required architecture, verification and surface working sections", async () => {
    const root = tmpProject("trailstep-project-contracts-orchestrator-");
    await writeArchitecture(root);
    await writeVerification(root);
    await writeSurface(root);

    const resolved = await resolveProjectContracts({
      consumer: "orchestrator",
      projectDirectory: root,
      stepId: "load-charter",
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const { state } = resolved;
    expect(state.schemaVersion).toBe(1);
    expect(state.consumer).toBe("orchestrator");
    expect(state.snapshot.architecture.mode).toBe("required");
    expect(state.snapshot.verification.ok).toBe(true);
    expect(state.snapshot.surface).toMatchObject({ ok: true, present: true });
    expect(state.sections.architecture).toContain("## Project architecture");
    expect(state.sections.verification).toContain("Role guidance:");
    expect(state.sections.verification).toContain("Validators:");
    expect(state.sections.surface).toContain("### Surface `cli` (cli)");
    expect(projectContractArchitectureAvailability(state)).toBe("present");
  });

  it("preserves orchestrator failure precedence architecture > verification > surface", async () => {
    const malformedVerification = { schemaVersion: 1, commands: { edit: "pnpm lint" } };

    const missingArchitecture = tmpProject("trailstep-project-contracts-precedence-arch-");
    await writeAt(missingArchitecture, ".mountain/verification.json", "{ not json");
    const architectureFailure = await resolveProjectContracts({
      consumer: "orchestrator",
      projectDirectory: missingArchitecture,
      stepId: "load-charter",
    });
    expect(architectureFailure.ok).toBe(false);
    if (!architectureFailure.ok) {
      expect(architectureFailure.failure.code).toBe("architecture_context_missing");
    }

    const invalidVerification = tmpProject("trailstep-project-contracts-precedence-verif-");
    await writeArchitecture(invalidVerification);
    await writeVerification(invalidVerification, malformedVerification);
    await writeAt(invalidVerification, ".mountain/validation.json", "{ not json");
    const verificationFailure = await resolveProjectContracts({
      consumer: "orchestrator",
      projectDirectory: invalidVerification,
      stepId: "load-charter",
    });
    expect(verificationFailure.ok).toBe(false);
    if (!verificationFailure.ok) {
      expect(verificationFailure.failure.code).toBe("verification_contract_invalid");
    }

    const invalidSurface = tmpProject("trailstep-project-contracts-precedence-surface-");
    await writeArchitecture(invalidSurface);
    await writeVerification(invalidSurface);
    await writeAt(invalidSurface, ".mountain/validation.json", "{ not json");
    const surfaceFailure = await resolveProjectContracts({
      consumer: "orchestrator",
      projectDirectory: invalidSurface,
      stepId: "load-charter",
    });
    expect(surfaceFailure.ok).toBe(false);
    if (!surfaceFailure.ok) {
      expect(surfaceFailure.failure.code).toBe("surface_contract_invalid");
    }
  });

  it("resolves the validation snapshot with skipped architecture and captured contract failures", async () => {
    const root = tmpProject("trailstep-project-contracts-validation-");
    await writeAt(root, ".mountain/verification.json", "{ not json");
    await writeAt(root, ".mountain/validation.json", "{ not json");

    const resolved = await resolveProjectContracts({
      consumer: "validation",
      projectDirectory: root,
      stepId: "load-project-contracts",
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const { state } = resolved;
    expect(state.snapshot.architecture).toEqual({ mode: "skipped" });
    expect(state.snapshot.verification).toMatchObject({
      ok: false,
      failure: { code: "verification_contract_invalid" },
    });
    expect(state.snapshot.surface).toMatchObject({
      ok: false,
      failure: { code: "surface_contract_invalid" },
    });
    expect(state.sections.architecture).toBeUndefined();
    expect(state.sections.verification).toContain("Source: degraded");
    expect(state.sections.surface).toContain("Source: degraded");
    expect(projectContractArchitectureAvailability(state)).toBe("absent");
  });

  it("resolves the implementationLoop snapshot with optional architecture and package fallback", async () => {
    const root = tmpProject("trailstep-project-contracts-loop-");
    await writeAt(
      root,
      "package.json",
      JSON.stringify({
        scripts: { lint: "eslint .", "test:fast": "vitest run", verify: "npm run lint" },
      }),
    );

    const resolved = await resolveProjectContracts({
      consumer: "implementationLoop",
      projectDirectory: root,
      stepId: "prepare-loop",
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const { state } = resolved;
    expect(state.snapshot.architecture).toMatchObject({
      mode: "optional",
      context: { availability: "absent" },
    });
    expect(state.snapshot.verification).toMatchObject({
      ok: true,
      contract: { source: "package_json_fallback" },
    });
    expect(state.snapshot.surface).toEqual({ ok: true, present: false });
    expect(state.sections.verification).toContain("- edit: `pnpm run lint`");
    expect(state.sections.surface).toContain("Source: none");
  });

  it("degrades projectReview and retro contexts without failing and renders read-only sections", async () => {
    const root = tmpProject("trailstep-project-contracts-review-");
    await writeAt(root, ".mountain/README.md", "# Architecture\n");
    await writeAt(root, ".mountain/verification.json", "{ malformed");
    await writeAt(root, ".mountain/validation.json", "{ malformed");

    for (const consumer of ["projectReview", "retro"] as const) {
      const resolved = await resolveProjectContracts({
        consumer,
        projectDirectory: root,
        stepId: "prepare",
      });
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) continue;
      const { state } = resolved;
      expect(state.snapshot.architecture).toMatchObject({
        mode: "optional",
        context: { availability: "degraded" },
      });
      expect(state.snapshot.verification.ok).toBe(false);
      expect(state.snapshot.surface.ok).toBe(false);
      expect(state.sections.verification).toContain("Source: degraded");
      expect(state.sections.verification).toContain("Read-only context");
      expect(state.sections.verification).not.toContain("Implementers:");
      expect(state.sections.verification).not.toContain("Validators:");
      expect(state.sections.surface).toContain("Read-only context");
      expect(projectContractArchitectureAvailability(state)).toBe("degraded");
    }
  });

  it("keeps working-mode renderer role guidance and omits imperatives in read-only rendering", async () => {
    const root = tmpProject("trailstep-project-contracts-render-mode-");
    await writeArchitecture(root);
    await writeVerification(root);
    await writeSurface(root);
    const workingResolved = await resolveProjectContracts({
      consumer: "implementationLoop",
      projectDirectory: root,
      stepId: "prepare-loop",
    });
    const readonlyResolved = await resolveProjectContracts({
      consumer: "projectReview",
      projectDirectory: root,
      stepId: "prepare-review",
    });
    expect(workingResolved.ok).toBe(true);
    expect(readonlyResolved.ok).toBe(true);
    if (!workingResolved.ok || !readonlyResolved.ok) return;
    const working = workingResolved.state.sections;
    const readonly = readonlyResolved.state.sections;
    expect(working.verification).toContain("Implementers:");
    expect(working.verification).toContain("Validators:");
    expect(readonly.verification).not.toContain("Implementers:");
    expect(readonly.verification).not.toContain("Validators:");
    expect(readonly.verification).toContain(
      "this review/retro does not run or gate on these verification commands",
    );
    expect(readonly.surface).toContain("Read-only context");
  });
});
