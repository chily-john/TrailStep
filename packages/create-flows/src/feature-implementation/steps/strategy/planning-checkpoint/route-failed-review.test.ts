import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ContinuationResult } from "@trailstep/authoring";
import { defineWorkflow, state, step, type Workflow } from "@trailstep/authoring";
import { runWorkflow } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { featureImplementationAgents } from "../../../../shared/agent-roles.js";
import {
  type ArchitectureRef,
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
  type ResolvedArchitectureContext,
  resolveArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { STORY_STATE_KEYS } from "../../../shared/story/story-state.js";
import { reviewImplementationStrategyStep } from "../review-implementation-strategy/review-implementation-strategy.js";
import { splitImplementationStoriesStep } from "../split-implementation-stories/split-implementation-stories.js";
import { planningCheckpointStep } from "./planning-checkpoint.js";
import { routeFailedReviewStep } from "./route-failed-review.js";

const featureDoc = { path: "feature-doc.md", content: "# Feature Doc\n\nShip the exporter." };
const implementationStrategy =
  "# Implementation Strategy\n\nSlice the exporter into reviewed stories.";
const implementationDoc = [
  "# Implementation Doc",
  "",
  "<!-- trailstep-story-boundary -->",
  "",
  "## Story 001: Build the widget exporter core",
  "",
  "Implement the core widget exporter behavior.",
].join("\n");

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

const PASSING_REVIEW = {
  score: 5,
  summary: "Meets the methodology.",
  methodologyRatings: {
    tdd: 5,
    verticalSlicing: 5,
    tracerBullet: 5,
    dependencies: 5,
    architecture: 5,
  },
  requiredImprovements: [],
  testAudit: {
    redToGreen:
      "The plan names a focused command per story and how its red then green observation is captured.",
    callerUsability: "Each story's seam is one call from the documented entry point.",
    vacuousTests: [],
    duplicateImplementations: [],
  },
};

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

type FakeWorker = (request: {
  readonly outputFile: string;
  readonly promptFile: string;
}) => Promise<{ readonly exitCode: number }>;

type WorkflowResult = Awaited<ReturnType<typeof runWorkflow>>;

interface WaitSnapshot {
  readonly waitId: string;
  readonly message: string;
}

async function architectureContextWith(
  refs: readonly ArchitectureRef[] = FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
): Promise<ResolvedArchitectureContext> {
  const charter = await readFile(
    new URL(
      "../../../../shared/architecture-context/fixtures/accepted/architecture/charter.md",
      import.meta.url,
    ),
    "utf8",
  );
  const resolved = resolveArchitectureContext({
    refs,
    files: { "charter.md": charter },
    stepId: "feature-implementation",
  });
  if (!resolved.ok) {
    throw new Error(resolved.failure.message);
  }
  return resolved.context;
}

interface WorkflowOptions {
  readonly id: string;
  readonly enabled: boolean;
  readonly context: ResolvedArchitectureContext;
  readonly loadedRefs?: readonly ArchitectureRef[];
  readonly start: () => ContinuationResult;
}

/** Seeds the architecture state and workflow options the step under test reads. */
function checkpointWorkflow(options: WorkflowOptions): Workflow {
  const seed = step({ id: "seed-strategy-state" }).do(async () => {
    await state.set(STORY_STATE_KEYS.architectureContext, options.context);
    await state.set(STORY_STATE_KEYS.architectureRefs, [
      ...(options.loadedRefs ?? FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS),
    ]);
    await state.set(STORY_STATE_KEYS.workflowOptions, {
      autoCommit: false,
      pullRequest: { enabled: false, base: "main", remote: "origin", draft: false },
      planningCheckpoint: { enabled: options.enabled },
    });
    await state.set(STORY_STATE_KEYS.skipNextPlanningCheckpoint, false);
    return options.start();
  });

  return defineWorkflow({
    id: options.id,
    inputShape: {},
    outputShape: {},
    agents: featureImplementationAgents,
    start() {
      return seed({});
    },
  });
}

/**
 * Runs to a terminal result, answering each wait from `answers` in order.
 * A string answer is written verbatim, so a malformed payload can be tested.
 */
async function drive(input: {
  readonly workflow: Workflow;
  readonly cwd: string;
  readonly runName: string;
  readonly runner: FakeWorker;
  readonly answers?: readonly (Record<string, unknown> | string)[];
}): Promise<{ readonly result: WorkflowResult; readonly waits: readonly WaitSnapshot[] }> {
  const answers = [...(input.answers ?? [])];
  const waits: WaitSnapshot[] = [];
  const runOptions = {
    workflow: input.workflow,
    cwd: input.cwd,
    trailstepConfig: TRAILSTEP_CONFIG,
    workingAgentProcessRunner: input.runner,
  };

  let result: WorkflowResult = await runWorkflow({
    ...runOptions,
    input: {},
    runName: input.runName,
  });

  while (result.status === "waiting") {
    const { wait, runDir } = result;
    waits.push({ waitId: wait.waitId, message: wait.message });
    const answer = answers.shift();
    if (answer === undefined) {
      break;
    }
    await writeFile(
      join(runDir, wait.artifactPaths.answerFile),
      `${typeof answer === "string" ? answer : JSON.stringify(answer)}\n`,
      "utf8",
    );
    result = await runWorkflow({ ...runOptions, continue: { runDir } });
  }

  return { result, waits };
}

async function readRunState(runDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(runDir, "state.json"), "utf8")) as Record<string, unknown>;
}

/** Starts at the real review step with an attempt, so its cap and pass path run. */
function startAtReview(
  context: ResolvedArchitectureContext,
  attempt: number,
): () => ContinuationResult {
  return () =>
    reviewImplementationStrategyStep({
      featureDoc,
      implementationStrategy: {
        path: "implementation-strategy.md",
        content: implementationStrategy,
      },
      attempt,
      architectureContext: context,
    });
}

describe("routeFailedReviewStep with the planning checkpoint disabled", () => {
  it("re-enters the planner at attempt + 1 with the same review and exhausts at five", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-disabled-"));
    const context = await architectureContextWith();
    const plannerPrompts: string[] = [];
    let reviewerPrompts = 0;

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "route-failed-review-disabled-test",
        enabled: false,
        context,
        start: startAtReview(context, 1),
      }),
      cwd,
      runName: "route-failed-review-disabled-run",
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts.push(await readFile(request.promptFile, "utf8"));
          await writeFile(request.outputFile, implementationStrategy, "utf8");
          return { exitCode: 0 };
        }
        if (request.outputFile.includes("review-implementation-strategy")) {
          reviewerPrompts += 1;
          await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits).toEqual([]);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("implementation_strategy_review_exhausted");
    expect(reviewerPrompts).toBe(5);
    expect(plannerPrompts).toHaveLength(4);
    expect(plannerPrompts[0]).toContain("This is improvement attempt 2.");
    expect(plannerPrompts[0]).toContain(FAILING_REVIEW.summary);
    expect(plannerPrompts[0]).toContain(FAILING_REVIEW.requiredImprovements[0]);
    expect(plannerPrompts[3]).toContain("This is improvement attempt 5.");
  });

  it("fails with the typed architecture code when the reviewer's refs are missing", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-disabled-refs-"));
    const missingRef = "charter#critical-product-guarantees" as const;
    const context = await architectureContextWith(
      FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS.filter((ref) => ref !== missingRef),
    );
    let plannerPrompts = 0;

    const { result } = await drive({
      workflow: checkpointWorkflow({
        id: "route-failed-review-disabled-refs-test",
        enabled: false,
        context,
        start: () =>
          routeFailedReviewStep({
            featureDoc,
            implementationStrategy: {
              path: "implementation-strategy.md",
              content: implementationStrategy,
            },
            review: FAILING_REVIEW,
            attempt: 1,
          }),
      }),
      cwd,
      runName: "route-failed-review-disabled-refs-run",
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts += 1;
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(plannerPrompts).toBe(0);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_incomplete");
    expect(result.failure.message).toContain(missingRef);
  });
});

describe("strategyReviewCheckpointStep with the planning checkpoint enabled", () => {
  it("names the failed review and offers revise, approve and abort", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-wait-"));
    const context = await architectureContextWith();

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-message-test",
        enabled: true,
        context,
        start: startAtReview(context, 1),
      }),
      cwd,
      runName: "strategy-review-checkpoint-message-run",
      runner: async (request) => {
        if (request.outputFile.includes("review-implementation-strategy")) {
          await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(result.status).toBe("waiting");
    expect(waits).toHaveLength(1);
    expect(waits[0]?.waitId).toBe("strategy-review-checkpoint");
    expect(waits[0]?.message).toContain(`${FAILING_REVIEW.score}/5`);
    expect(waits[0]?.message).toContain(FAILING_REVIEW.summary);
    expect(waits[0]?.message).toContain(FAILING_REVIEW.requiredImprovements[0]);
    expect(waits[0]?.message).toContain('"action":"revise"');
    expect(waits[0]?.message).toContain('"action":"approve"');
    expect(waits[0]?.message).toContain('"action":"abort"');
    expect(waits[0]?.message).toContain("override");
    expect(waits[0]?.message).toContain("restarts the automated review budget at attempt 1");
  });

  it("revise restarts the planner at attempt 1 with the human notes and loops to a new wait id", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-revise-"));
    const context = await architectureContextWith();
    const plannerPrompts: string[] = [];
    let reviewerPrompts = 0;
    const firstNotes = "FIRST-HUMAN-NOTE";
    const secondNotes = "SECOND-HUMAN-NOTE";

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-revise-test",
        enabled: true,
        context,
        start: startAtReview(context, 1),
      }),
      cwd,
      runName: "strategy-review-checkpoint-revise-run",
      answers: [
        { action: "revise", notes: firstNotes },
        { action: "abort", notes: secondNotes },
      ],
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts.push(await readFile(request.promptFile, "utf8"));
          await writeFile(request.outputFile, implementationStrategy, "utf8");
          return { exitCode: 0 };
        }
        if (request.outputFile.includes("review-implementation-strategy")) {
          reviewerPrompts += 1;
          // The re-plan fails again: the loop must return to the strategy
          // review checkpoint, never to the silent auto-retry path.
          await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits).toHaveLength(2);
    expect(waits[0]?.waitId).toBe("strategy-review-checkpoint");
    expect(waits[1]?.waitId).toBe("strategy-review-checkpoint-2");
    expect(reviewerPrompts).toBe(2);
    expect(plannerPrompts).toHaveLength(1);
    expect(plannerPrompts[0]).toContain("This is improvement attempt 1.");
    expect(plannerPrompts[0]).toContain(firstNotes);
    expect(plannerPrompts[0]).toContain("Human requested planning revision");

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("strategy_review_checkpoint_aborted");
    expect(result.failure.message).toContain(secondNotes);
    expect(result.failure.message).not.toContain(firstNotes);
    expect((await readRunState(result.runDir)).strategyReviewCheckpointCount).toBe(2);
  });

  it("abort fails with the notes and asks no further prompt", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-abort-"));
    const context = await architectureContextWith();
    let plannerPrompts = 0;
    let reviewerPrompts = 0;

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-abort-test",
        enabled: true,
        context,
        start: startAtReview(context, 1),
      }),
      cwd,
      runName: "strategy-review-checkpoint-abort-run",
      answers: [{ action: "abort", notes: "Stop, the plan is not wanted." }],
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts += 1;
        }
        if (request.outputFile.includes("review-implementation-strategy")) {
          reviewerPrompts += 1;
          await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits.map((wait) => wait.waitId)).toEqual(["strategy-review-checkpoint"]);
    expect(plannerPrompts).toBe(0);
    expect(reviewerPrompts).toBe(1);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("strategy_review_checkpoint_aborted");
    expect(result.failure.message).toBe("Stop, the plan is not wanted.");
  });

  it("approve overrides the reviewer, prompts the slicer and continues to the planning checkpoint", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-approve-"));
    const context = await architectureContextWith();
    const slicerPrompts: string[] = [];
    let reviewerPrompts = 0;

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-approve-test",
        enabled: true,
        context,
        start: startAtReview(context, 1),
      }),
      cwd,
      runName: "strategy-review-checkpoint-approve-run",
      answers: [{ action: "approve" }, { action: "abort", notes: "Stop at the plan review." }],
      runner: async (request) => {
        if (request.outputFile.includes("review-implementation-strategy")) {
          reviewerPrompts += 1;
          await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        if (request.outputFile.includes("slice-implementation-stories")) {
          slicerPrompts.push(await readFile(request.promptFile, "utf8"));
          await writeFile(request.outputFile, implementationDoc, "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(reviewerPrompts).toBe(1);
    expect(slicerPrompts).toHaveLength(1);
    expect(slicerPrompts[0]).toContain(implementationStrategy);
    expect(waits.map((wait) => wait.waitId)).toEqual([
      "strategy-review-checkpoint",
      "planning-checkpoint",
    ]);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("planning_checkpoint_aborted");
    expect(result.failure.message).toBe("Stop at the plan review.");
  });

  it("fails with the slicer's typed architecture code when approve cannot render them", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-approve-refs-"));
    const missingRef = "charter#credible-near-term-axes-of-variation" as const;
    const context = await architectureContextWith(
      FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS.filter((ref) => ref !== missingRef),
    );
    let slicerPrompts = 0;

    const { result } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-approve-refs-test",
        enabled: true,
        context,
        start: () =>
          routeFailedReviewStep({
            featureDoc,
            implementationStrategy: {
              path: "implementation-strategy.md",
              content: implementationStrategy,
            },
            review: FAILING_REVIEW,
            attempt: 1,
          }),
      }),
      cwd,
      runName: "strategy-review-checkpoint-approve-refs-run",
      answers: [{ action: "approve" }],
      runner: async (request) => {
        if (request.outputFile.includes("slice-implementation-stories")) {
          slicerPrompts += 1;
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(slicerPrompts).toBe(0);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_incomplete");
    expect(result.failure.message).toContain(missingRef);
  });

  it("fails with the planner's typed architecture code when revise cannot render them", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-revise-refs-"));
    const missingPlannerRef = "charter#critical-product-guarantees" as const;
    const context = await architectureContextWith(
      FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS.filter((ref) => ref !== missingPlannerRef),
    );
    let plannerPrompts = 0;

    const { result } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-revise-refs-test",
        enabled: true,
        context,
        start: () =>
          routeFailedReviewStep({
            featureDoc,
            implementationStrategy: {
              path: "implementation-strategy.md",
              content: implementationStrategy,
            },
            review: FAILING_REVIEW,
            attempt: 1,
          }),
      }),
      cwd,
      runName: "strategy-review-checkpoint-revise-refs-run",
      answers: [{ action: "revise", notes: "Use the guarantees." }],
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts += 1;
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(plannerPrompts).toBe(0);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_incomplete");
    expect(result.failure.message).toContain(missingPlannerRef);
  });

  it("fails closed on an invalid checkpoint answer", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-route-invalid-"));
    const context = await architectureContextWith();
    let plannerPrompts = 0;

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "strategy-review-checkpoint-invalid-test",
        enabled: true,
        context,
        start: startAtReview(context, 1),
      }),
      cwd,
      runName: "strategy-review-checkpoint-invalid-run",
      answers: ['{"action":"maybe"}'],
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts += 1;
        }
        if (request.outputFile.includes("review-implementation-strategy")) {
          await writeFile(request.outputFile, JSON.stringify(FAILING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits.map((wait) => wait.waitId)).toEqual(["strategy-review-checkpoint"]);
    expect(plannerPrompts).toBe(0);
    expect(result.status).toBe("failure");
  });
});

describe("the existing planning checkpoint", () => {
  function startAtSplit(): () => ContinuationResult {
    return () =>
      splitImplementationStoriesStep({
        implementationDoc: { path: "implementation-doc.md", content: implementationDoc },
        featureDoc,
      });
  }

  it("still rejects an abort with the human notes", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-plan-checkpoint-abort-"));
    const context = await architectureContextWith();

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "planning-checkpoint-abort-test",
        enabled: true,
        context,
        start: startAtSplit(),
      }),
      cwd,
      runName: "planning-checkpoint-abort-run",
      answers: [{ action: "abort", notes: "The slices are wrong." }],
      runner: async (request) => {
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits.map((wait) => wait.waitId)).toEqual(["planning-checkpoint"]);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("planning_checkpoint_aborted");
    expect(result.failure.message).toBe("The slices are wrong.");
  });

  it("still revises the plan and suppresses the next planning pause", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-plan-checkpoint-revise-"));
    const context = await architectureContextWith();
    const notes = "Restart from the tracer bullet.";
    const plannerPrompts: string[] = [];

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "planning-checkpoint-revise-test",
        enabled: true,
        context,
        start: startAtSplit(),
      }),
      cwd,
      runName: "planning-checkpoint-revise-run",
      answers: [{ action: "revise", notes }],
      runner: async (request) => {
        if (request.outputFile.includes("create-or-improve-implementation-strategy")) {
          plannerPrompts.push(await readFile(request.promptFile, "utf8"));
          await writeFile(request.outputFile, implementationStrategy, "utf8");
          return { exitCode: 0 };
        }
        if (request.outputFile.includes("review-implementation-strategy")) {
          await writeFile(request.outputFile, JSON.stringify(PASSING_REVIEW), "utf8");
          return { exitCode: 0 };
        }
        if (request.outputFile.includes("slice-implementation-stories")) {
          await writeFile(request.outputFile, implementationDoc, "utf8");
          return { exitCode: 0 };
        }
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    // Exactly one wait: the revise consumed the one-shot suppression, so the
    // second split hands straight to the story router.
    expect(waits.map((wait) => wait.waitId)).toEqual(["planning-checkpoint"]);
    expect(plannerPrompts).toHaveLength(1);
    expect(plannerPrompts[0]).toContain("This is improvement attempt 1.");
    expect(plannerPrompts[0]).toContain(notes);
    expect(
      result.events.some(
        (event) => event.stepId === "story-router" && event.type === "step.started",
      ),
    ).toBe(true);
  });

  it("still approves into the story router", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-plan-checkpoint-approve-"));
    const context = await architectureContextWith();

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "planning-checkpoint-approve-test",
        enabled: true,
        context,
        start: startAtSplit(),
      }),
      cwd,
      runName: "planning-checkpoint-approve-run",
      answers: [{ action: "approve" }],
      runner: async (request) => {
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits.map((wait) => wait.waitId)).toEqual(["planning-checkpoint"]);
    expect(result.status).not.toBe("waiting");
    expect(
      result.events.some(
        (event) => event.stepId === "story-router" && event.type === "step.started",
      ),
    ).toBe(true);
  });

  it("still skips the pause when the checkpoint is disabled", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-plan-checkpoint-disabled-"));
    const context = await architectureContextWith();

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "planning-checkpoint-disabled-test",
        enabled: false,
        context,
        start: startAtSplit(),
      }),
      cwd,
      runName: "planning-checkpoint-disabled-run",
      runner: async (request) => {
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits).toEqual([]);
    expect(
      result.events.some(
        (event) => event.stepId === "story-router" && event.type === "step.started",
      ),
    ).toBe(true);
  });
});

describe("planningCheckpointStep input", () => {
  it("is reachable directly with the existing implementation-doc message", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-plan-checkpoint-direct-"));
    const context = await architectureContextWith();
    const implementationDocument = { path: "implementation-doc.md", content: implementationDoc };

    const { result, waits } = await drive({
      workflow: checkpointWorkflow({
        id: "planning-checkpoint-direct-test",
        enabled: true,
        context,
        start: () =>
          planningCheckpointStep({
            featureDoc,
            implementationDoc: implementationDocument,
          }),
      }),
      cwd,
      runName: "planning-checkpoint-direct-run",
      answers: [{ action: "abort" }],
      runner: async (request) => {
        throw new Error(`Unexpected working-agent request: ${request.outputFile}`);
      },
    });

    expect(waits.map((wait) => wait.waitId)).toEqual(["planning-checkpoint"]);
    expect(waits[0]?.message).toContain(`Implementation doc: ${implementationDocument.path}`);
    expect(result.status).toBe("failure");
  });
});
