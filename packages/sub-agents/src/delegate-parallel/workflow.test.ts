import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { initGitRepoInto, runWorkflow } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { delegateParallelInputShape } from "./schema.js";
import { delegateParallel, normalizeDelegateParallelTasks } from "./workflow.js";

const trailstepConfig = {
  version: 1,
  customProviders: { local: { binary: "local-agent" } },
  agents: { medium: [{ provider: "local" }] },
} as const;

describe("delegateParallel", () => {
  it("normalizes tasks deterministically with shared defaults and per-task worktrees", () => {
    const normalized = normalizeDelegateParallelTasks(
      {
        context: "Shared context",
        maxTurns: 4,
        summarize: true,
        worktree: { enabled: true, baseRef: "main" },
        tasks: [
          {
            id: "api client",
            mode: "explore",
            task: " Map API client ",
            context: "Task context",
          },
          {
            id: "review-1",
            mode: "review",
            task: "Review patch",
            maxTurns: 2,
            worktree: { enabled: true, path: "custom/path" },
          },
        ],
      },
      "parallel-run",
    );

    expect(normalized.status).toBe("ready");
    if (normalized.status !== "ready") {
      throw new Error(normalized.summary);
    }
    expect(normalized.tasks).toEqual([
      {
        id: "api client",
        mode: "explore",
        branchId: "delegate-api-client",
        input: {
          task: "Map API client",
          mode: "explore",
          context: "Shared context\n\nTask context",
          maxTurns: 4,
          summarize: true,
          worktree: {
            enabled: true,
            baseRef: "main",
            path: ".trailstep/worktrees/parallel-run/api-client",
            branch: "trailstep/delegate/parallel-run/api-client",
          },
        },
      },
      {
        id: "review-1",
        mode: "review",
        branchId: "delegate-review-1",
        input: {
          task: "Review patch",
          mode: "review",
          context: "Shared context",
          maxTurns: 2,
          summarize: true,
          worktree: {
            enabled: true,
            baseRef: "main",
            path: "custom/path",
            branch: "trailstep/delegate/parallel-run/review-1",
          },
        },
      },
    ]);
  });

  it("applies shared architecture to every task and lets a task override it", () => {
    const shared = `## Shared architecture

SHARED_ARCH_TOKEN: shared ruling.`;
    const override = `## Task architecture

TASK_ARCH_TOKEN: override ruling.`;

    expect(
      delegateParallelInputShape.diagnostics({
        architecture: shared,
        tasks: [{ id: "inherits", mode: "explore", task: "Inherit", architecture: override }],
      }),
    ).toEqual([]);

    const normalized = normalizeDelegateParallelTasks(
      {
        architecture: shared,
        tasks: [
          { id: "inherits", mode: "explore", task: "Inherit" },
          { id: "overrides", mode: "implement", task: "Override", architecture: override },
        ],
      },
      "parallel-run",
    );

    expect(normalized.status).toBe("ready");
    if (normalized.status !== "ready") {
      throw new Error(normalized.summary);
    }
    expect(normalized.tasks.map((task) => task.input.architecture)).toEqual([shared, override]);
  });

  it("blocks duplicate task ids before fanning out", () => {
    const normalized = normalizeDelegateParallelTasks(
      {
        tasks: [
          { id: "same", mode: "explore", task: "one" },
          { id: "same", mode: "implement", task: "two" },
        ],
      },
      "parallel-run",
    );

    expect(normalized).toEqual({
      status: "blocked",
      summary: "delegateParallel task id 'same' is duplicated.",
    });
  });

  it("fans out to mode-specific delegate workflows with task-based requested branches and aggregate output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-delegate-parallel-"));
    const requestedBranches: string[] = [];
    const promptFiles: string[] = [];

    const result = await runWorkflow({
      workflow: delegateParallel,
      input: {
        context: "Shared",
        maxTurns: 1,
        tasks: [
          { id: "map", mode: "explore", task: "Map area" },
          { id: "fix", mode: "implement", task: "Fix issue" },
        ],
      },
      runName: "delegate-parallel-run",
      cwd,
      trailstepConfig,
      scheduler: { workers: 2 },
      eventSink(event) {
        if (event.type === "step.started" && event.payload.requestedBranchId !== undefined) {
          requestedBranches.push(String(event.payload.requestedBranchId));
        }
      },
      workingAgentProcessRunner: async (request) => {
        promptFiles.push(request.promptFile);
        const prompt = await readFile(request.promptFile, "utf8");
        const task = prompt.includes("Map area") ? "map" : "fix";
        await writeFile(
          request.outputFile,
          JSON.stringify({
            status: "completed",
            summary: `Done ${task}`,
            result: `ok:${task}`,
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output.status).toBe("completed");
    expect(Object.keys(result.output.branches ?? {})).toEqual(["delegate-map", "delegate-fix"]);
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "done",
          output: {
            status: "completed",
            summary: "Done map",
            result: "ok:map",
            questionsAsked: 0,
            turns: 1,
          },
        }),
        expect.objectContaining({
          status: "done",
          output: {
            status: "completed",
            summary: "Done fix",
            result: "ok:fix",
            questionsAsked: 0,
            turns: 1,
          },
        }),
      ]),
    );
    expect(requestedBranches).toEqual(expect.arrayContaining(["delegate-map", "delegate-fix"]));
    expect(promptFiles).toHaveLength(2);
  });

  it("renders shared architecture into every task prompt and honors per-task overrides", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-delegate-parallel-architecture-"));
    const shared = `## Project architecture

SHARED_ARCH_TOKEN: run continuity is a disk read.`;
    const override = `## Project architecture

TASK_ARCH_TOKEN: only this task sees these rulings.`;
    const prompts = new Map<string, string>();

    const result = await runWorkflow({
      workflow: delegateParallel,
      input: {
        architecture: shared,
        maxTurns: 1,
        tasks: [
          { id: "inherits", mode: "explore", task: "INHERIT_TASK" },
          { id: "overrides", mode: "implement", task: "OVERRIDE_TASK", architecture: override },
        ],
      },
      runName: "delegate-parallel-architecture",
      cwd,
      trailstepConfig,
      scheduler: { workers: 2 },
      workingAgentProcessRunner: async (request) => {
        const prompt = await readFile(request.promptFile, "utf8");
        const task = prompt.includes("INHERIT_TASK") ? "inherits" : "overrides";
        prompts.set(task, prompt);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: `Done ${task}` }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(prompts.size).toBe(2);
    const inheritedPrompt = prompts.get("inherits");
    const overridePrompt = prompts.get("overrides");
    if (inheritedPrompt === undefined || overridePrompt === undefined) {
      throw new Error("expected both task prompts");
    }
    expect(inheritedPrompt).toContain(shared);
    expect(inheritedPrompt).not.toContain(override);
    expect(inheritedPrompt.indexOf(shared)).toBeLessThan(inheritedPrompt.indexOf("## Mode"));
    expect(overridePrompt).toContain(override);
    expect(overridePrompt).not.toContain(shared);
    expect(overridePrompt.indexOf(override)).toBeLessThan(overridePrompt.indexOf("## Mode"));
  });

  it("renders no architecture section when neither shared nor task architecture is supplied", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-delegate-parallel-no-architecture-"));
    let prompt = "";

    const result = await runWorkflow({
      workflow: delegateParallel,
      input: {
        maxTurns: 1,
        tasks: [{ id: "plain", mode: "explore", task: "PLAIN_TASK" }],
      },
      runName: "delegate-parallel-no-architecture",
      cwd,
      trailstepConfig,
      workingAgentProcessRunner: async (request) => {
        prompt = await readFile(request.promptFile, "utf8");
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Done" }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(prompt).toContain("PLAIN_TASK");
    expect(prompt).not.toContain("## Project architecture");
  });

  it("fails fast when a delegated branch fails under current scheduler semantics", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-delegate-parallel-fail-fast-"));
    const requestedBranches: string[] = [];
    const attempts: string[] = [];

    const result = await runWorkflow({
      workflow: delegateParallel,
      input: {
        maxTurns: 1,
        tasks: [
          { id: "bad", mode: "implement", task: "Fail this task" },
          { id: "queued", mode: "review", task: "Should not start" },
        ],
      },
      runName: "delegate-parallel-fail-fast",
      cwd,
      trailstepConfig,
      scheduler: { workers: 1 },
      eventSink(event) {
        if (event.type === "step.started" && event.payload.requestedBranchId !== undefined) {
          requestedBranches.push(String(event.payload.requestedBranchId));
        }
      },
      workingAgentProcessRunner: async (request) => {
        attempts.push(request.promptFile);
        return { exitCode: 1, stdout: "agent failed" };
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected delegateParallel to fail fast");
    }
    expect(result.failure).toMatchObject({
      code: "agent_target_exhausted",
      // The aggregate names the last target failure so a persistent provider
      // problem (for example a rate limit) is actionable at the run level.
      message: expect.stringContaining(
        "exhausted 1 target(s); last failure: agent_provider_failed",
      ),
    });
    // The provider exited with a deterministic failure (exit code 1), so the
    // automatic step retry must not re-run the delegate turn: exactly one
    // dispatch happens and no step.attemptFailed event is emitted. If retry
    // semantics change for deterministic provider failures, this assertion
    // fails rather than silently accepting either count.
    expect(attempts).toHaveLength(1);
    const stepAttemptFailed = result.events.filter((event) => event.type === "step.attemptFailed");
    expect(stepAttemptFailed).toHaveLength(0);
    // The failing branch fails fast, the queued branch is never started, and
    // the run fails immediately.
    expect(requestedBranches).toEqual(expect.arrayContaining(["delegate-bad"]));
    expect(requestedBranches).not.toContain("delegate-queued");

    const branches = await readBranchStatesFromTrail(result.runDir);
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ requestedBranchId: "delegate-bad", status: "failed" }),
        expect.objectContaining({ requestedBranchId: "delegate-queued", status: "cancelled" }),
      ]),
    );
  });

  it("propagates managed worktree defaults to each task before delegate execution", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-delegate-parallel-worktrees-"));
    await initializeGitRepository(cwd);
    const executionCwds: string[] = [];

    const result = await runWorkflow({
      workflow: delegateParallel,
      input: {
        maxTurns: 1,
        worktree: { enabled: true, cleanup: "never" },
        tasks: [
          { id: "first task", mode: "explore", task: "Inspect first" },
          { id: "second", mode: "review", task: "Inspect second" },
        ],
      },
      runName: "delegate-parallel-worktrees",
      cwd,
      trailstepConfig,
      scheduler: { workers: 2 },
      workingAgentProcessRunner: async (request) => {
        executionCwds.push(request.cwd);
        await writeFile(
          request.outputFile,
          JSON.stringify({ status: "completed", summary: "Done" }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const firstPath = join(
      cwd,
      ".trailstep",
      "worktrees",
      "delegate-parallel-worktrees",
      "first-task",
    );
    const secondPath = join(
      cwd,
      ".trailstep",
      "worktrees",
      "delegate-parallel-worktrees",
      "second",
    );
    expect(executionCwds).toEqual(expect.arrayContaining([firstPath, secondPath]));
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({
            status: "completed",
            worktreePath: firstPath,
            worktreeBranch: "trailstep/delegate/delegate-parallel-worktrees/first-task",
            worktreeCleanup: expect.objectContaining({ requested: "never", status: "kept" }),
          }),
        }),
        expect.objectContaining({
          status: "done",
          output: expect.objectContaining({
            status: "completed",
            worktreePath: secondPath,
            worktreeBranch: "trailstep/delegate/delegate-parallel-worktrees/second",
            worktreeCleanup: expect.objectContaining({ requested: "never", status: "kept" }),
          }),
        }),
      ]),
    );
  });
});

interface TrailBranchState {
  readonly branchId: string;
  readonly requestedBranchId?: string;
  readonly status: string;
}

/** Fold branch status from the event trail: branch.created + branch.statusChanged. */
async function readBranchStatesFromTrail(runDir: string): Promise<TrailBranchState[]> {
  const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
  const events = contents
    .split("\n")
    .filter((line) => line.length > 0)
    .map(
      (line) =>
        JSON.parse(line) as { readonly type: string; readonly payload: Record<string, unknown> },
    );
  const byId = new Map<string, TrailBranchState>();
  for (const event of events) {
    const branchId = event.payload.branchId;
    if (typeof branchId !== "string") continue;
    const current = byId.get(branchId);
    if (event.type === "branch.created") {
      const requestedBranchId = event.payload.requestedBranchId;
      byId.set(branchId, {
        branchId,
        status: current?.status ?? "queued",
        ...(typeof requestedBranchId === "string" ? { requestedBranchId } : {}),
      });
    } else if (event.type === "branch.statusChanged") {
      const status = event.payload.status;
      if (typeof status === "string") {
        byId.set(branchId, { ...(current ?? { branchId, status: "queued" }), status });
      }
    }
  }
  return [...byId.values()];
}

async function initializeGitRepository(cwd: string): Promise<void> {
  initGitRepoInto(cwd, {
    gitignore: false,
    readme: "# fixture\n",
    commitMessage: "initial",
  });
}
