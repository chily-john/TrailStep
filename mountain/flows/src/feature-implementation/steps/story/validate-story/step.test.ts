import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Document, Event } from "@trailstep/authoring";
import { defineWorkflow } from "@trailstep/authoring";
import { initGitRepoInto, runWorkflow, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { featureImplementationAgents } from "../../../../shared/agent-roles.js";
import type {
  ArchitectureRef,
  ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { MAX_STORY_VALIDATION_ATTEMPTS } from "../../../../shared/shared.js";
import type { ValidateStoryOutput } from "../../../shared/step-io.types.js";
import { STORY_STATE_KEYS, type StoryRouterState } from "../../../shared/story/story-state.js";
import type { ValidateStoryInput } from "./prompt.js";
import { validateStoryStep } from "./step.js";

const VALIDATION_MARKER = "validation-marker.txt";

const ARCHITECTURE_REF: ArchitectureRef = "charter#critical-product-guarantees";
const ARCHITECTURE_REFS: readonly ArchitectureRef[] = [ARCHITECTURE_REF];
const ARCHITECTURE_CONTEXT: ResolvedArchitectureContext = {
  refs: [
    {
      ref: ARCHITECTURE_REF,
      heading: "Critical product guarantees",
      sourcePath: "charter.md",
      content: "A completed step is replayed from persisted evidence, never rerun live.",
    },
  ],
};

const TRAILSTEP_CONFIG = {
  version: 1 as const,
  customProviders: { worker: { binary: "worker-agent" } },
  agents: {
    small: [{ provider: "worker" }],
    medium: [{ provider: "worker" }],
    large: [{ provider: "worker" }],
  },
};

function markerCommand(exitCode: 0 | 1): string {
  return `node -e "require('node:fs').writeFileSync('${VALIDATION_MARKER}','ran');process.exit(${exitCode})"`;
}

function storyFor(command: string, runDir: string): Document {
  return {
    path: join(runDir, "story-1.md"),
    content: [
      "## Story 001: Replay validate-story from persisted evidence",
      "",
      "### Validation Commands",
      "",
      `- \`${command}\``,
    ].join("\n"),
  };
}

function validationOutput(input: {
  readonly command: string;
  readonly blocked?: boolean;
  readonly validationPassed: boolean;
  readonly blockedReason?: string;
}): ValidateStoryOutput {
  const blocked = input.blocked ?? false;
  return {
    blocked,
    blockedReason: input.blockedReason,
    summary: blocked
      ? "Focused validation blocked."
      : input.validationPassed
        ? "Focused validation passed: 1/1 command(s) passed."
        : "Focused validation failed: 1/1 command(s) failed, 0 passed, 0 skipped.",
    commands: [
      {
        command: input.command,
        result: blocked
          ? "skipped: command 'not-allowlisted' is not allowlisted"
          : input.validationPassed
            ? "passed: recorded evidence"
            : "failed: exit 1",
      },
    ],
    validationPassed: input.validationPassed,
  };
}

function replayEvent(input: {
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly stepId?: string;
  readonly type: Event["type"];
  readonly payload?: Event["payload"];
}): Event {
  return {
    id: input.id,
    runId: input.runId,
    workflowId: input.workflowId,
    ...(input.stepId === undefined ? {} : { stepId: input.stepId }),
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    type: input.type,
    payload: input.payload ?? {},
  };
}

async function seedRun(input: {
  readonly cwd: string;
  readonly runName: string;
  readonly state: Readonly<Record<string, unknown>>;
  readonly events: readonly Event[];
}): Promise<{ readonly runDir: string }> {
  const runDir = join(input.cwd, ".trailstep", "runs", input.runName);
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "state.json"), `${JSON.stringify(input.state, null, 2)}\n`, "utf8");
  await writeFile(
    join(runDir, "events.jsonl"),
    `${input.events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
  return { runDir };
}

function baseState(input: {
  readonly story: Document;
  readonly latestValidationSummary?: unknown;
  readonly latestStoryRouterState?: StoryRouterState;
}): Readonly<Record<string, unknown>> {
  return {
    [STORY_STATE_KEYS.activeStory]: input.story,
    [STORY_STATE_KEYS.architectureContext]: ARCHITECTURE_CONTEXT,
    [STORY_STATE_KEYS.architectureRefs]: ARCHITECTURE_REFS,
    ...(input.latestValidationSummary === undefined
      ? {}
      : { [STORY_STATE_KEYS.latestValidationSummary]: input.latestValidationSummary }),
    ...(input.latestStoryRouterState === undefined
      ? {}
      : { [STORY_STATE_KEYS.latestStoryRouterState]: input.latestStoryRouterState }),
  };
}

function workflowStarted(input: { readonly runName: string; readonly workflowId: string }): Event {
  return replayEvent({
    id: `${input.runName}-workflow-started`,
    runId: input.runName,
    workflowId: input.workflowId,
    type: "workflow.started",
    payload: { input: {} },
  });
}

function validateCompleted(input: {
  readonly runName: string;
  readonly workflowId: string;
}): readonly Event[] {
  return [
    replayEvent({
      id: `${input.runName}-validate-started`,
      runId: input.runName,
      workflowId: input.workflowId,
      stepId: "validate-story",
      type: "step.started",
    }),
    replayEvent({
      id: `${input.runName}-validate-completed`,
      runId: input.runName,
      workflowId: input.workflowId,
      stepId: "validate-story",
      type: "step.completed",
      payload: {},
    }),
  ];
}

function failedStepEvents(input: {
  readonly runName: string;
  readonly workflowId: string;
  readonly stepId: string;
  readonly failureCode?: string;
}): readonly Event[] {
  return [
    replayEvent({
      id: `${input.runName}-${input.stepId}-started`,
      runId: input.runName,
      workflowId: input.workflowId,
      stepId: input.stepId,
      type: "step.started",
    }),
    replayEvent({
      id: `${input.runName}-${input.stepId}-failed`,
      runId: input.runName,
      workflowId: input.workflowId,
      stepId: input.stepId,
      type: "step.failed",
      payload: {
        failure: {
          code: input.failureCode ?? "review_stub_failure",
          message: "Seeded failed target step.",
        },
      },
    }),
    replayEvent({
      id: `${input.runName}-workflow-failed`,
      runId: input.runName,
      workflowId: input.workflowId,
      type: "workflow.failed",
      payload: {
        failure: {
          code: input.failureCode ?? "review_stub_failure",
          message: "Seeded failed target step.",
        },
      },
    }),
  ];
}

function retryWorkflow(options: {
  readonly workflowId: string;
  readonly input: ValidateStoryInput;
}) {
  return defineWorkflow({
    id: options.workflowId,
    inputShape: {},
    outputShape: {},
    agents: featureImplementationAgents,
    start() {
      return validateStoryStep(options.input);
    },
  });
}

function validationInputFor(story: Document): ValidateStoryInput {
  return {
    currentStory: story,
    attempt: 1,
  };
}

describe("validate-story completed-step replay", () => {
  it("reuses a persisted passing validation result and skips the live validation command", async () => {
    const cwd = tmpProject("trailstep-validate-story-pass-replay-");
    initGitRepoInto(cwd);
    const runName = "validate-story-pass-replay-run";
    const workflowId = "validate-story-pass-replay-workflow";
    const command = markerCommand(1);
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const story = storyFor(command, runDir);
    const validation = validationOutput({ command, validationPassed: true });

    await seedRun({
      cwd,
      runName,
      state: baseState({ story, latestValidationSummary: validation }),
      events: [
        workflowStarted({ runName, workflowId }),
        ...validateCompleted({ runName, workflowId }),
        ...failedStepEvents({
          runName,
          workflowId,
          stepId: "review-story-implementation",
        }),
      ],
    });

    const dispatched: string[] = [];
    const result = await runWorkflow({
      workflow: retryWorkflow({ workflowId, input: validationInputFor(story) }),
      retry: { runDir, kind: "manual" },
      cwd,
      trailstepConfig: TRAILSTEP_CONFIG,
      workingAgentProcessRunner: async (request) => {
        dispatched.push(request.outputFile);
        return { exitCode: 1 };
      },
    });

    expect(existsSync(join(cwd, VALIDATION_MARKER))).toBe(false);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toContain("review-story-implementation");
    expect(result.status).toBe("failure");
  });

  it("reuses a persisted failed-validation route and skips the live validation command", async () => {
    const cwd = tmpProject("trailstep-validate-story-failed-replay-");
    initGitRepoInto(cwd);
    const runName = "validate-story-failed-replay-run";
    const workflowId = "validate-story-failed-replay-workflow";
    const command = markerCommand(0);
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const story = storyFor(command, runDir);
    const validation = validationOutput({ command, validationPassed: false });
    const routerState: StoryRouterState = {
      route: "retrying",
      activeStory: story,
      targetPhase: "implement-green",
      reviewRetryCount: 0,
      validationRetryCount: 1,
      retryLimit: MAX_STORY_VALIDATION_ATTEMPTS,
      latestValidation: {
        summary: validation.summary,
        commands: validation.commands,
      },
      source: {
        reason: "failed-validation",
        code: "story_validation_retry",
      },
    };

    await seedRun({
      cwd,
      runName,
      state: baseState({
        story,
        latestValidationSummary: validation,
        latestStoryRouterState: routerState,
      }),
      events: [
        workflowStarted({ runName, workflowId }),
        ...validateCompleted({ runName, workflowId }),
        replayEvent({
          id: `${runName}-router-started`,
          runId: runName,
          workflowId,
          stepId: "story-router",
          type: "step.started",
        }),
        replayEvent({
          id: `${runName}-router-completed`,
          runId: runName,
          workflowId,
          stepId: "story-router",
          type: "step.completed",
          payload: {},
        }),
        ...failedStepEvents({
          runName,
          workflowId,
          stepId: "implement-green",
        }),
      ],
    });

    const dispatched: string[] = [];
    const result = await runWorkflow({
      workflow: retryWorkflow({ workflowId, input: validationInputFor(story) }),
      retry: { runDir, kind: "manual" },
      cwd,
      trailstepConfig: TRAILSTEP_CONFIG,
      workingAgentProcessRunner: async (request) => {
        dispatched.push(request.outputFile);
        return { exitCode: 1 };
      },
    });

    expect(existsSync(join(cwd, VALIDATION_MARKER))).toBe(false);
    expect(dispatched.some((outputFile) => outputFile.includes("implement-green"))).toBe(true);
    expect(result.status).toBe("failure");
  });

  it("reuses a persisted blocked validation route and skips the live validation command", async () => {
    const cwd = tmpProject("trailstep-validate-story-blocked-replay-");
    initGitRepoInto(cwd);
    const runName = "validate-story-blocked-replay-run";
    const workflowId = "validate-story-blocked-replay-workflow";
    const command = markerCommand(0);
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const story = storyFor(command, runDir);
    const blockedReason = "All focused validation commands were rejected or skipped.";
    const validation = validationOutput({
      command,
      blocked: true,
      validationPassed: false,
      blockedReason,
    });

    await seedRun({
      cwd,
      runName,
      state: baseState({ story, latestValidationSummary: validation }),
      events: [
        workflowStarted({ runName, workflowId }),
        ...validateCompleted({ runName, workflowId }),
        ...failedStepEvents({
          runName,
          workflowId,
          stepId: "story-router",
          failureCode: "story_validation_blocked",
        }),
      ],
    });

    const dispatched: string[] = [];
    const result = await runWorkflow({
      workflow: retryWorkflow({ workflowId, input: validationInputFor(story) }),
      retry: { runDir, kind: "manual" },
      cwd,
      trailstepConfig: TRAILSTEP_CONFIG,
      workingAgentProcessRunner: async (request) => {
        dispatched.push(request.outputFile);
        throw new Error(`Unexpected working-agent dispatch: ${request.outputFile}`);
      },
    });

    expect(existsSync(join(cwd, VALIDATION_MARKER))).toBe(false);
    expect(dispatched).toEqual([]);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("story_validation_blocked");
    expect(result.failure.message).toBe(blockedReason);
  });

  it("fails closed without running live validation when the persisted result is missing", async () => {
    const cwd = tmpProject("trailstep-validate-story-missing-replay-");
    initGitRepoInto(cwd);
    const runName = "validate-story-missing-replay-run";
    const workflowId = "validate-story-missing-replay-workflow";
    const command = markerCommand(0);
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const story = storyFor(command, runDir);

    await seedRun({
      cwd,
      runName,
      state: baseState({ story }),
      events: [
        workflowStarted({ runName, workflowId }),
        ...validateCompleted({ runName, workflowId }),
        ...failedStepEvents({
          runName,
          workflowId,
          stepId: "review-story-implementation",
        }),
      ],
    });

    const dispatched: string[] = [];
    const result = await runWorkflow({
      workflow: retryWorkflow({ workflowId, input: validationInputFor(story) }),
      retry: { runDir, kind: "manual" },
      cwd,
      trailstepConfig: TRAILSTEP_CONFIG,
      workingAgentProcessRunner: async (request) => {
        dispatched.push(request.outputFile);
        return { exitCode: 0 };
      },
    });

    expect(existsSync(join(cwd, VALIDATION_MARKER))).toBe(false);
    expect(dispatched).toEqual([]);
    expect(result.status).toBe("failure");
  });

  it("fails closed without running live validation when the persisted result is malformed", async () => {
    const cwd = tmpProject("trailstep-validate-story-malformed-replay-");
    initGitRepoInto(cwd);
    const runName = "validate-story-malformed-replay-run";
    const workflowId = "validate-story-malformed-replay-workflow";
    const command = markerCommand(0);
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const story = storyFor(command, runDir);
    const malformedValidation = {
      blocked: true,
      blockedReason: "Contradictory persisted output.",
      summary: "Malformed persisted validation result.",
      commands: "not-an-array",
      validationPassed: true,
    };

    await seedRun({
      cwd,
      runName,
      state: baseState({ story, latestValidationSummary: malformedValidation }),
      events: [
        workflowStarted({ runName, workflowId }),
        ...validateCompleted({ runName, workflowId }),
        ...failedStepEvents({
          runName,
          workflowId,
          stepId: "story-router",
          failureCode: "story_validation_blocked",
        }),
      ],
    });

    const dispatched: string[] = [];
    const result = await runWorkflow({
      workflow: retryWorkflow({ workflowId, input: validationInputFor(story) }),
      retry: { runDir, kind: "manual" },
      cwd,
      trailstepConfig: TRAILSTEP_CONFIG,
      workingAgentProcessRunner: async (request) => {
        dispatched.push(request.outputFile);
        throw new Error(`Unexpected working-agent dispatch: ${request.outputFile}`);
      },
    });

    const retryStartedIndex = result.events.findIndex(
      (event) => event.type === "workflow.retryStarted",
    );
    const liveRouterStarted = result.events.some(
      (event, index) =>
        index > retryStartedIndex &&
        retryStartedIndex >= 0 &&
        event.type === "step.started" &&
        event.stepId === "story-router",
    );
    expect(existsSync(join(cwd, VALIDATION_MARKER))).toBe(false);
    expect(dispatched).toEqual([]);
    expect(liveRouterStarted).toBe(false);
    expect(result.status).toBe("failure");
  });
});
