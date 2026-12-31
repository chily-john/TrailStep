import { describe, expect, it } from "vitest";

import {
  implementationLoopFixPrompt,
  implementationLoopImplementPrompt,
  implementationLoopPlanPrompt,
  implementationLoopPlanReviewPrompt,
  implementationLoopReviewPrompt,
} from "./prompts.js";
import type {
  ImplementationLoopPlanResult,
  ImplementationLoopPrepared,
  ImplementationLoopReviewResult,
} from "./schema.js";

const prepared: ImplementationLoopPrepared = {
  input: {
    request: "REQUEST_TOKEN",
    context: "CONTEXT_TOKEN",
    verificationTier: "gate",
    maxFixAttempts: 2,
  },
  projectDirectory: "/tmp/project",
  contracts: {
    schemaVersion: 1,
    consumer: "implementationLoop",
    snapshot: {
      schemaVersion: 1,
      consumer: "implementationLoop",
      architecture: {
        mode: "optional",
        context: {
          availability: "present",
          section: "## Project architecture context\n\nARCH_TOKEN",
        },
      },
      verification: {
        ok: true,
        contract: {
          schemaVersion: 1,
          source: "file",
          commands: { fullGate: 'node -e "process.exit(0)"' },
        },
      },
      surface: {
        ok: true,
        present: true,
        contract: {
          schemaVersion: 1,
          surfaces: { cli: { kind: "cli", cwd: "." } },
        },
      },
    },
    sections: {
      architecture: "## Project architecture context\n\nARCH_TOKEN",
      verification: "## Project verification contract\n\nVERIFY_TOKEN",
      surface: "## Project surface contract\n\nSURFACE_TOKEN",
    },
  },
  readiness: "ready",
  blockers: [],
};

const plan: ImplementationLoopPlanResult = {
  status: "completed",
  summary: "PLAN_SUMMARY_TOKEN",
  plan: "PLAN_TOKEN",
};

const validation = {
  checks: [
    {
      command: 'node -e "process.exit(0)"',
      passed: true,
      provenance: "runner" as const,
      outputExcerpt: "ok",
    },
  ],
  findings: [],
  commands: [],
  artifacts: [],
};

const review: ImplementationLoopReviewResult = {
  status: "completed",
  summary: "REVIEW_SUMMARY_TOKEN",
  findings: [
    {
      severity: "blocking",
      summary: "REVIEW_FINDING_TOKEN",
      file: "src/a.ts",
      requiredFix: "Fix it.",
    },
  ],
};

describe("implementationLoop prompts", () => {
  it("wires request, context, plan, optional charter/verification/surface and observation into plan prompts", () => {
    const prompt = implementationLoopPlanPrompt({
      input: {
        prepared,
        planAttempt: 2,
        previousFindings: [{ severity: "blocking", summary: "PREVIOUS_FINDING_TOKEN" }],
        previousSummary: "PREVIOUS_SUMMARY_TOKEN",
      },
    });
    for (const token of [
      "REQUEST_TOKEN",
      "CONTEXT_TOKEN",
      "ARCH_TOKEN",
      "VERIFY_TOKEN",
      "SURFACE_TOKEN",
      "PREVIOUS_FINDING_TOKEN",
      "PREVIOUS_SUMMARY_TOKEN",
      "## Real-surface validation",
    ]) {
      expect(prompt).toContain(token);
    }
    expect(prompt).toMatch(/read-only implementation planner/i);
    expect(prompt).toMatch(/Never modify, create, delete, move, or commit files/i);
    expect(prompt).toMatch(/State honestly when a surface could not be observed/i);
  });

  it("wires the plan review prompt with reviewer observation discipline and generic findings", () => {
    const prompt = implementationLoopPlanReviewPrompt({
      input: { prepared, planAttempt: 1, plan },
    });
    expect(prompt).toContain("PLAN_TOKEN");
    expect(prompt).toContain("ARCH_TOKEN");
    expect(prompt).toContain("VERIFY_TOKEN");
    expect(prompt).toContain("SURFACE_TOKEN");
    expect(prompt).toContain("## Real-surface validation");
    expect(prompt).toMatch(/Reviewer focus/i);
    expect(prompt).toMatch(/read-only plan reviewer/i);
    expect(prompt).toMatch(/blocking.*advisory/i);
    expect(prompt).not.toMatch(/story-specific rubric/i);
  });

  it("wires the editing implementer prompt with edit boundary, observation guidance and no commit/PR", () => {
    const prompt = implementationLoopImplementPrompt({
      input: { prepared, planAttempt: 1, plan },
    });
    for (const token of [
      "REQUEST_TOKEN",
      "CONTEXT_TOKEN",
      "PLAN_TOKEN",
      "ARCH_TOKEN",
      "VERIFY_TOKEN",
      "SURFACE_TOKEN",
    ]) {
      expect(prompt).toContain(token);
    }
    expect(prompt).toMatch(/You are the editing loopImplementer/i);
    expect(prompt).toMatch(/not given a managed worktree/i);
    expect(prompt).toMatch(/Do not commit, merge, push, open pull requests/i);
    expect(prompt).toMatch(/no done claim from unit tests alone/i);
    expect(prompt).toMatch(/Implementer focus/i);
    expect(prompt).toContain("## Real-surface validation");
  });

  it("wires the read-only review prompt with changed files, validation evidence and observation guidance", () => {
    const prompt = implementationLoopReviewPrompt({
      input: {
        prepared,
        planAttempt: 1,
        plan,
        validationRound: 1,
        fixAttemptsUsed: 0,
        validation,
        changedFiles: ["src/changed.ts"],
      },
    });
    expect(prompt).toContain("src/changed.ts");
    expect(prompt).toContain("node -e");
    expect(prompt).toContain("PLAN_TOKEN");
    expect(prompt).toContain("ARCH_TOKEN");
    expect(prompt).toContain("VERIFY_TOKEN");
    expect(prompt).toContain("SURFACE_TOKEN");
    expect(prompt).toContain("## Real-surface validation");
    expect(prompt).toMatch(/Reviewer focus/i);
    expect(prompt).toMatch(/read-only reviewer/i);
    expect(prompt).toMatch(/Never modify, create, delete, move, or commit files/i);
    expect(prompt).toMatch(/use or break the changed surface/i);
    expect(prompt).toMatch(
      /State honestly any declared surface or behavior that was not observed/i,
    );
    expect(prompt).not.toMatch(/story-specific rubric/i);
  });

  it("wires the fix prompt with validation or review failure evidence and observation guidance", () => {
    const fromValidation = implementationLoopFixPrompt({
      input: {
        prepared,
        planAttempt: 1,
        plan,
        validationRound: 1,
        attempt: 1,
        trigger: "validation",
        validation: {
          ...validation,
          checks: [{ command: "node -e fail", passed: false, provenance: "runner" }],
          findings: [{ severity: "blocking", summary: "VALIDATION_FAILURE_TOKEN" }],
        },
        changedFiles: ["src/changed.ts"],
      },
    });
    expect(fromValidation).toContain("VALIDATION_FAILURE_TOKEN");
    expect(fromValidation).toContain("node -e fail");
    expect(fromValidation).toContain("src/changed.ts");
    expect(fromValidation).toContain("PLAN_TOKEN");
    expect(fromValidation).toContain("ARCH_TOKEN");
    expect(fromValidation).toContain("VERIFY_TOKEN");
    expect(fromValidation).toContain("SURFACE_TOKEN");
    expect(fromValidation).toMatch(/Implementer focus/i);
    expect(fromValidation).toMatch(/Do not commit, merge, push, open pull requests/i);

    const fromReview = implementationLoopFixPrompt({
      input: {
        prepared,
        planAttempt: 1,
        plan,
        validationRound: 1,
        attempt: 1,
        trigger: "review",
        validation,
        review,
        changedFiles: [],
      },
    });
    expect(fromReview).toContain("REVIEW_FINDING_TOKEN");
    expect(fromReview).toContain("No changed files were reported.");
  });

  it("states honest absence when architecture context is absent", () => {
    const prompt = implementationLoopPlanPrompt({
      input: {
        prepared: {
          ...prepared,
          contracts: {
            ...prepared.contracts,
            snapshot: {
              ...prepared.contracts.snapshot,
              architecture: { mode: "optional", context: { availability: "absent" } },
            },
            sections: {
              verification: prepared.contracts.sections.verification,
              surface: "## Project surface contract\n\nSource: none",
            },
          },
        },
        planAttempt: 1,
      },
    });
    expect(prompt).toContain("availability: absent");
    expect(prompt).toMatch(/without assuming charter rulings/i);
  });
});
