import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineWorkflow, state, step, type Workflow } from "@trailstep/authoring";
import { runWorkflow } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { featureImplementationAgents } from "../../../../shared/agent-roles.js";
import {
  type ArchitectureRef,
  architectureRefsForStep,
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { STORY_STATE_KEYS } from "../../../shared/story/story-state.js";
import { createOrImproveImplementationStrategyStep } from "./step.js";

/** A ref no step declares and the accepted fixture never resolves. */
const UNDECLARED_REVIEWER_REF = "charter#future-guarantees" as const;

const featureDoc = { path: "feature-doc.md", content: "# Feature Doc\n\nShip the exporter." };
const implementationStrategy =
  "# Implementation Strategy\n\nSlice the exporter into reviewed stories.";

/**
 * The ref map is authored data, so a drift is a source edit: the reviewer's
 * entry declares a ref the loader never recorded or resolved. Mutating the
 * entry at runtime reproduces exactly that state for one run.
 */
function mutateReviewerRefs(next: readonly ArchitectureRef[]): () => void {
  const refsByStep = FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP as unknown as Record<
    string,
    readonly ArchitectureRef[]
  >;
  const previous = architectureRefsForStep("review-implementation-strategy");
  refsByStep["review-implementation-strategy"] = next;
  return () => {
    refsByStep["review-implementation-strategy"] = previous;
  };
}

async function acceptedArchitectureContext(): Promise<ResolvedArchitectureContext> {
  const charter = await readFile(
    new URL(
      "../../../../shared/architecture-context/fixtures/accepted/architecture/charter.md",
      import.meta.url,
    ),
    "utf8",
  );
  const resolved = resolveArchitectureContext({
    refs: FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
    files: { "charter.md": charter },
    stepId: "feature-implementation",
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

function strategyWorkflow(context: ResolvedArchitectureContext): Workflow {
  const seed = step({ id: "seed-strategy-architecture-state" }).do(async () => {
    await state.set(STORY_STATE_KEYS.architectureContext, context);
    // The loader records the union it resolved, so a drifted reviewer entry is
    // missing from the recorded refs as well as from the resolved context.
    await state.set(STORY_STATE_KEYS.architectureRefs, [
      ...FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
    ]);
    return createOrImproveImplementationStrategyStep({
      featureDoc,
      attempt: 1,
      architectureContext: context,
    });
  });

  return defineWorkflow({
    id: "strategy-architecture-refs-test",
    inputShape: {},
    outputShape: {},
    agents: featureImplementationAgents,
    start() {
      return seed({});
    },
  });
}

/** One fake worker provider per role size, so no real agent binary is resolved. */
const TRAILSTEP_CONFIG = {
  version: 1 as const,
  customProviders: { worker: { binary: "worker-agent" } },
  agents: {
    small: [{ provider: "worker" }],
    medium: [{ provider: "worker" }],
    large: [{ provider: "worker" }],
  },
};

const FAILING_REVIEW = {
  score: 2,
  summary: "The plan does not argue from the guarantees.",
  methodologyRatings: {
    tdd: 3,
    verticalSlicing: 3,
    tracerBullet: 3,
    dependencies: 3,
    architecture: 2,
  },
  requiredImprovements: ["Name the guarantee each risky part preserves."],
  testAudit: {
    redToGreen: "The plan names no focused command that would first fail.",
    callerUsability: "The plan never names the caller path it creates.",
    vacuousTests: [],
    duplicateImplementations: [],
  },
};

describe("createOrImproveImplementationStrategyStep architecture hand-off", () => {
  it("verifies the reviewer's own refs instead of trusting the planner's context", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-strategy-architecture-"));
    const restoreRefs = mutateReviewerRefs([
      ...architectureRefsForStep("review-implementation-strategy"),
      UNDECLARED_REVIEWER_REF,
    ]);

    let reviewerPrompted = false;
    try {
      const result = await runWorkflow({
        workflow: strategyWorkflow(await acceptedArchitectureContext()),
        input: {},
        runName: "strategy-architecture-refs-run",
        cwd,
        trailstepConfig: TRAILSTEP_CONFIG,
        workingAgentProcessRunner: async (request) => {
          if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
            await writeFile(request.outputFile, implementationStrategy, "utf8");
            return { exitCode: 0 };
          }
          // Reaching this prompt would render the reviewer's drifted ref and
          // throw from architectureSection instead of failing with a typed code.
          if (request.outputFile.includes("review-implementation-strategy")) {
            reviewerPrompted = true;
          }
          throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
        },
      });

      expect(reviewerPrompted).toBe(false);
      expect(result.status).toBe("failure");
      if (result.status !== "failure") {
        return;
      }
      expect(result.failure.code).toBe("architecture_context_incomplete");
      expect(result.failure.message).toContain(UNDECLARED_REVIEWER_REF);
      expect(
        result.events.some(
          (event) =>
            event.stepId === "review-implementation-strategy" && event.type === "step.started",
        ),
      ).toBe(false);
    } finally {
      restoreRefs();
    }
  });

  it("checks the reviewer's refs again on the failed-review retry path", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-strategy-retry-"));
    let plannerPrompts = 0;
    let restoreRefs: (() => void) | undefined;

    try {
      const result = await runWorkflow({
        workflow: strategyWorkflow(await acceptedArchitectureContext()),
        input: {},
        runName: "strategy-architecture-retry-run",
        cwd,
        trailstepConfig: TRAILSTEP_CONFIG,
        workingAgentProcessRunner: async (request) => {
          if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
            plannerPrompts += 1;
            await writeFile(request.outputFile, implementationStrategy, "utf8");
            return { exitCode: 0 };
          }
          if (request.outputFile.includes("review-implementation-strategy")) {
            await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
            // The first hand-off already cleared the planner and reviewer refs,
            // so drift the reviewer's entry only now: the retry is the next
            // hand-off that has to catch it.
            restoreRefs = mutateReviewerRefs([
              ...architectureRefsForStep("review-implementation-strategy"),
              UNDECLARED_REVIEWER_REF,
            ]);
            return { exitCode: 0 };
          }
          throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
        },
      });

      expect(plannerPrompts).toBe(1);
      expect(result.status).toBe("failure");
      if (result.status !== "failure") {
        return;
      }
      expect(result.failure.code).toBe("architecture_context_incomplete");
      expect(result.failure.message).toContain(UNDECLARED_REVIEWER_REF);
    } finally {
      restoreRefs?.();
    }
  });
});
