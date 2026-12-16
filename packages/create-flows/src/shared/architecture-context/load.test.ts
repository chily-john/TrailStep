import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { ArchitectureRef } from "./architecture-context.types.js";
import { loadArchitectureContext } from "./load.js";

const STEP_ID = "load-architecture-context";
const acceptedProject = fileURLToPath(new URL("./fixtures/accepted", import.meta.url));
const notInitialisedProject = fileURLToPath(new URL("./fixtures/not-initialised", import.meta.url));

describe("loadArchitectureContext", () => {
  it("reads the architecture directory and resolves every declared ref", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: acceptedProject,
      stepId: STEP_ID,
      refs: [
        "charter#critical-product-guarantees",
        "charter#named-replaceable-boundaries",
        "decision/ARCH-006",
        "open-questions",
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.context.refs.map((entry) => entry.ref)).toEqual([
      "charter#critical-product-guarantees",
      "charter#named-replaceable-boundaries",
      "decision/ARCH-006",
      "open-questions",
    ]);
    expect(result.context.refs[0]?.content).toContain("Run continuity is a disk read");
    expect(result.context.refs[1]?.content).toContain("### @trailstep/core public namespace");
    expect(result.context.refs[2]?.content).toContain("## Decision");
    expect(result.context.refs[3]?.content).toContain("ARCH-Q-001");
  });

  it("fails closed with architecture_context_missing and names the init workflow", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: notInitialisedProject,
      stepId: STEP_ID,
      refs: ["charter#critical-product-guarantees"],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_missing");
    expect(result.failure.message).toContain("architecture/README.md");
    expect(result.failure.message).toContain("architecture-charter");
    expect(result.failure.message).toContain("init");
    expect(result.failure.message).toContain(notInitialisedProject);
  });

  it("fails closed with architecture_context_missing when the project directory is unresolvable", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: undefined,
      stepId: STEP_ID,
      refs: ["charter#critical-product-guarantees"],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_missing");
    expect(result.failure.message).toContain("architecture-charter");
    expect(result.failure.message).toContain("(init) workflow");
  });

  it("fails closed with architecture_context_ref_unknown for a ref the files cannot answer", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: acceptedProject,
      stepId: STEP_ID,
      refs: ["charter#no-such-section"],
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_ref_unknown");
    expect(result.failure.message).toContain(STEP_ID);
    expect(result.failure.message).toContain("charter#no-such-section");
  });

  it("treats an empty ref list as success, not a failure", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: acceptedProject,
      stepId: STEP_ID,
      refs: [],
    });

    expect(result).toEqual({ ok: true, context: { refs: [] } });
  });

  it("detects a target project's own mechanical-gate declaration and ignores undeclared projects", async () => {
    const undeclared = await loadArchitectureContext({
      projectDirectory: acceptedProject,
      stepId: STEP_ID,
      refs: [],
    });
    expect(undeclared.ok).toBe(true);
    if (undeclared.ok) {
      expect(undeclared.context.mechanicalRulesDeclared).toBeUndefined();
    }

    const declaredCwd = await mkdtemp(join(tmpdir(), "trailstep-arch-declared-"));
    await mkdir(join(declaredCwd, "architecture"), { recursive: true });
    await writeFile(
      join(declaredCwd, "architecture", "README.md"),
      "# Architecture\n\nGate: `pnpm arch:check --check`.\n",
      "utf8",
    );
    const declared = await loadArchitectureContext({
      projectDirectory: declaredCwd,
      stepId: STEP_ID,
      refs: [],
    });
    expect(declared.ok).toBe(true);
    if (declared.ok) {
      expect(declared.context.mechanicalRulesDeclared).toBe(true);
    }

    const manifestCwd = await mkdtemp(join(tmpdir(), "trailstep-arch-manifest-"));
    await mkdir(join(manifestCwd, "architecture"), { recursive: true });
    await writeFile(join(manifestCwd, "architecture", "README.md"), "# Architecture\n", "utf8");
    await writeFile(
      join(manifestCwd, "package.json"),
      JSON.stringify({ name: "fixture", scripts: { "arch:check": "node gate.mjs" } }),
      "utf8",
    );
    const manifestDeclared = await loadArchitectureContext({
      projectDirectory: manifestCwd,
      stepId: STEP_ID,
      refs: [],
    });
    expect(manifestDeclared.ok).toBe(true);
    if (manifestDeclared.ok) {
      expect(manifestDeclared.context.mechanicalRulesDeclared).toBe(true);
    }
  });

  it("ignores negated or unrelated README mentions of mechanical rules or an architecture gate", async () => {
    const readmes = [
      "# Architecture\n\nWe do not use mechanical rules or any arch:check gate.\n",
      "# Architecture\n\n## Architecture gate\n\nRun make lint.\n",
      "# Architecture\n\nOur mechanical rules: use 2-space indent.\n",
    ];

    for (const readme of readmes) {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-arch-undeclared-"));
      await mkdir(join(cwd, "architecture"), { recursive: true });
      await writeFile(join(cwd, "architecture", "README.md"), readme, "utf8");
      const result = await loadArchitectureContext({
        projectDirectory: cwd,
        stepId: STEP_ID,
        refs: [],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.context.mechanicalRulesDeclared, readme).toBeUndefined();
      }
    }
  });

  it("does not require decisions/ when no decision ref is declared", async () => {
    const result = await loadArchitectureContext({
      projectDirectory: acceptedProject,
      stepId: STEP_ID,
      refs: ["coverage" as ArchitectureRef],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.context.refs[0]?.sourcePath).toBe("coverage.md");
    expect(result.context.refs[0]?.content).toContain("Not covered");
  });
});
