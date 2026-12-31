import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import { runScheduleDue } from "./schedule-due.js";
import type { SchedulesDocument } from "./schedule-schema.js";
import { schedulesLockPath, schedulesStatePath } from "./schedule-state.js";
import { schedulesFilePath } from "./schedule-store.js";

const WORKFLOW_SOURCE = `import { authoring } from '@trailstep/core';
const { done, jsonSchema, step } = authoring;
const schema = jsonSchema({
  type: 'object',
  additionalProperties: false,
  required: ['family', 'scope'],
  properties: {
    family: { type: 'string', enum: ['generalization', 'architecture'] },
    scope: { type: 'string' },
  },
});
export default {
  id: 'fixture-review',
  input: schema,
  output: jsonSchema({ type: 'object' }),
  start: (input) => step({ id: 'noop' }).do(() => done({ ok: true }))(input),
};
`;

async function project(taskId: string): Promise<string> {
  const cwd = resolve(join("node_modules", ".tmp-trailstep-schedule-tests", taskId));
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(join(cwd, "workflows"), { recursive: true });
  await markProjectRoot(cwd);
  await writeFile(join(cwd, "workflows", "review.mjs"), WORKFLOW_SOURCE, "utf8");
  return cwd;
}

function schedule(overrides: Record<string, unknown> = {}) {
  return {
    id: "alpha",
    workflow: "./workflows/review.mjs",
    every: "1h",
    enabled: true,
    input: { family: "generalization", scope: "Inspect." },
    ...overrides,
  };
}

async function writeSchedules(
  cwd: string,
  schedules: readonly Record<string, unknown>[],
): Promise<void> {
  await mkdir(join(cwd, ".mountain"), { recursive: true });
  const document: SchedulesDocument = {
    schemaVersion: 1,
    schedules: schedules as unknown as SchedulesDocument["schedules"],
  };
  await writeFile(schedulesFilePath(cwd), JSON.stringify(document, null, 2), "utf8");
}

async function writeActiveRun(runsRoot: string, runId: string): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({
      id: "evt-1",
      runId,
      workflowId: "fixture-review",
      type: "workflow.started",
      timestamp: "2026-01-01T00:00:00.000Z",
      schemaVersion: "v0",
      payload: {},
    })}\n`,
    "utf8",
  );
  await writeFile(
    join(runDir, "run.lock"),
    JSON.stringify({
      schemaVersion: 1,
      runId,
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: "active",
    }),
    "utf8",
  );
}

const cliEntry = "/stub/cli/index.js";

describe("schedule due", () => {
  it("starts never-run due schedules with exact argv order and records state", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule()]);
    const calls: string[][] = [];
    const now = new Date("2026-01-02T03:04:05.000Z");
    const result = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now,
      dryRun: false,
      cliEntry,
      randomSuffix: () => "aabbccdd",
      runner: async (options) => {
        calls.push([...options.argv]);
        return { exitCode: 0 };
      },
    });
    expect(result.payload.dryRun).toBe(false);
    expect(result.payload.now).toBe(now.toISOString());
    expect(result.payload.due).toEqual([
      {
        id: "alpha",
        workflow: "./workflows/review.mjs",
        dueAt: now.toISOString(),
        nextDueAt: new Date(now.getTime() + 3_600_000).toISOString(),
      },
    ]);
    expect(result.payload.started).toHaveLength(1);
    const started = result.payload.started[0];
    expect(started?.id).toBe("alpha");
    expect(started?.runName).toBe("fixture-review-20260102-030405-aabbccdd");
    expect(calls).toEqual([
      [
        cliEntry,
        "./workflows/review.mjs",
        "fixture-review-20260102-030405-aabbccdd",
        "--input",
        JSON.stringify({ family: "generalization", scope: "Inspect." }),
      ],
    ]);
    expect(result.payload.nextDue).toEqual([
      { id: "alpha", nextDueAt: new Date(now.getTime() + 3_600_000).toISOString() },
    ]);
    const state = JSON.parse(await readFile(schedulesStatePath(cwd), "utf8"));
    expect(state).toEqual({
      schemaVersion: 1,
      schedules: {
        alpha: {
          lastStartedAt: now.toISOString(),
          lastRunId: "fixture-review-20260102-030405-aabbccdd",
        },
      },
    });
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
  });

  it("computes not-due and interval boundary from --now", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule()]);
    const start = new Date("2026-01-02T00:00:00.000Z");
    await mkdir(join(cwd, ".mountain"), { recursive: true });
    await writeFile(
      schedulesStatePath(cwd),
      JSON.stringify({
        schemaVersion: 1,
        schedules: { alpha: { lastStartedAt: start.toISOString(), lastRunId: "old-run" } },
      }),
      "utf8",
    );
    const calls: unknown[] = [];
    const notDue = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date(start.getTime() + 3_599_999),
      dryRun: false,
      cliEntry,
      runner: async () => {
        calls.push("called");
        return { exitCode: 0 };
      },
    });
    expect(notDue.payload.due).toEqual([]);
    expect(notDue.payload.started).toEqual([]);
    expect(notDue.payload.nextDue).toEqual([
      { id: "alpha", nextDueAt: "2026-01-02T01:00:00.000Z" },
    ]);
    expect(calls).toEqual([]);

    const boundary = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date(start.getTime() + 3_600_000),
      dryRun: true,
      cliEntry,
      runner: async () => {
        calls.push("called");
        return { exitCode: 0 };
      },
    });
    expect(boundary.payload.dryRun).toBe(true);
    expect(boundary.payload.due).toHaveLength(1);
    expect(boundary.payload.started).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("skips disabled schedules without starting or writing state", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule({ enabled: false })]);
    const calls: unknown[] = [];
    const result = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date("2026-01-02T00:00:00.000Z"),
      dryRun: false,
      cliEntry,
      runner: async () => {
        calls.push("called");
        return { exitCode: 0 };
      },
    });
    expect(result.payload.due).toEqual([]);
    expect(result.payload.started).toEqual([]);
    expect(result.payload.skipped).toEqual([{ id: "alpha", reason: "disabled" }]);
    expect(calls).toEqual([]);
    expect(existsSync(schedulesStatePath(cwd))).toBe(false);
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
  });

  it("skips active previous runs without updating lastStartedAt", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule()]);
    const startedAt = "2026-01-01T00:00:00.000Z";
    await mkdir(join(cwd, ".mountain"), { recursive: true });
    await writeFile(
      schedulesStatePath(cwd),
      JSON.stringify({
        schemaVersion: 1,
        schedules: { alpha: { lastStartedAt: startedAt, lastRunId: "active-run" } },
      }),
      "utf8",
    );
    await writeActiveRun(runsRoot, "active-run");
    const calls: unknown[] = [];
    const result = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date("2026-01-02T00:00:00.000Z"),
      dryRun: false,
      cliEntry,
      runner: async () => {
        calls.push("called");
        return { exitCode: 0 };
      },
    });
    expect(result.payload.due).toHaveLength(1);
    expect(result.payload.started).toEqual([]);
    expect(result.payload.skipped).toEqual([{ id: "alpha", reason: "active-run" }]);
    expect(calls).toEqual([]);
    const state = JSON.parse(await readFile(schedulesStatePath(cwd), "utf8"));
    expect(state.schedules.alpha.lastStartedAt).toBe(startedAt);
  });

  it("bounds starts per invocation and reports max-starts skips", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(
      cwd,
      ["a", "b", "c", "d", "e"].map((id) => schedule({ id })),
    );
    const calls: unknown[] = [];
    const result = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date("2026-01-02T00:00:00.000Z"),
      dryRun: false,
      cliEntry,
      randomSuffix: () => "suffix",
      runner: async () => {
        calls.push("called");
        return { exitCode: 0 };
      },
    });
    expect(result.payload.started.map((entry) => entry.id)).toEqual(["a", "b", "c", "d"]);
    expect(calls).toHaveLength(4);
    expect(result.payload.skipped).toEqual([{ id: "e", reason: "max-starts" }]);
    const state = JSON.parse(await readFile(schedulesStatePath(cwd), "utf8"));
    expect(Object.keys(state.schedules).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("pre-validates all due candidates before starting any", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [
      schedule({ id: "good" }),
      schedule({ id: "bad-ref", workflow: "@missing/pkg#nope" }),
    ]);
    const calls: unknown[] = [];
    await expect(
      runScheduleDue({
        projectRoot: cwd,
        runsRoot,
        invocationCwd: cwd,
        homeDir: join(cwd, "home"),
        now: new Date("2026-01-02T00:00:00.000Z"),
        dryRun: false,
        cliEntry,
        runner: async () => {
          calls.push("called");
          return { exitCode: 0 };
        },
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(calls).toEqual([]);
    expect(existsSync(schedulesStatePath(cwd))).toBe(false);
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);

    await writeSchedules(cwd, [
      schedule({ id: "good" }),
      schedule({ id: "bad-input", input: { family: "generalization" } }),
    ]);
    await expect(
      runScheduleDue({
        projectRoot: cwd,
        runsRoot,
        invocationCwd: cwd,
        homeDir: join(cwd, "home"),
        now: new Date("2026-01-02T00:00:00.000Z"),
        dryRun: true,
        cliEntry,
        runner: async () => {
          calls.push("called");
          return { exitCode: 0 };
        },
      }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect(calls).toEqual([]);
  });

  it("prevents overlapping starts with a typed lock error", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule()]);
    const now = new Date("2026-01-02T00:00:00.000Z");
    await mkdir(join(cwd, ".mountain"), { recursive: true });
    await writeFile(
      schedulesLockPath(cwd),
      JSON.stringify({
        schemaVersion: 1,
        pid: process.pid,
        nonce: "held",
        createdAt: now.toISOString(),
      }),
      "utf8",
    );
    const calls: unknown[] = [];
    await expect(
      runScheduleDue({
        projectRoot: cwd,
        runsRoot,
        invocationCwd: cwd,
        homeDir: join(cwd, "home"),
        now,
        dryRun: false,
        cliEntry,
        runner: async () => {
          calls.push("called");
          return { exitCode: 0 };
        },
      }),
    ).rejects.toMatchObject({ code: "schedule_lock_error" });
    expect(calls).toEqual([]);
  });

  it("dry-run and missing definitions create no state, lock, or temp files", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    const missing = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date("2026-01-02T00:00:00.000Z"),
      dryRun: false,
      cliEntry,
      runner: async () => ({ exitCode: 0 }),
    });
    expect(missing.payload.due).toEqual([]);
    expect(existsSync(join(cwd, ".mountain"))).toBe(false);

    await writeSchedules(cwd, [schedule()]);
    const before = await readdir(join(cwd, ".mountain"));
    const dry = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date("2026-01-02T00:00:00.000Z"),
      dryRun: true,
      cliEntry,
      runner: async () => ({ exitCode: 0 }),
    });
    expect(dry.payload.started).toEqual([]);
    expect(dry.payload.due).toHaveLength(1);
    expect(await readdir(join(cwd, ".mountain"))).toEqual(before);
    expect(existsSync(schedulesStatePath(cwd))).toBe(false);
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
  });

  it("recovers corrupt state with a warning and rewrites it on start", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule()]);
    await writeFile(schedulesStatePath(cwd), "{corrupt", "utf8");
    const result = await runScheduleDue({
      projectRoot: cwd,
      runsRoot,
      invocationCwd: cwd,
      homeDir: join(cwd, "home"),
      now: new Date("2026-01-02T00:00:00.000Z"),
      dryRun: false,
      cliEntry,
      randomSuffix: () => "abc",
      runner: async () => ({ exitCode: 0 }),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.payload.warnings).toHaveLength(1);
    expect(result.payload.started).toHaveLength(1);
    const state = JSON.parse(await readFile(schedulesStatePath(cwd), "utf8"));
    expect(state.schemaVersion).toBe(1);
    expect(state.schedules.alpha.lastRunId).toContain("fixture-review-");
  });

  it("fails with a typed error when the injected runner fails", async ({ task }) => {
    const cwd = await project(task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeSchedules(cwd, [schedule()]);
    await expect(
      runScheduleDue({
        projectRoot: cwd,
        runsRoot,
        invocationCwd: cwd,
        homeDir: join(cwd, "home"),
        now: new Date("2026-01-02T00:00:00.000Z"),
        dryRun: false,
        cliEntry,
        runner: async () => ({ exitCode: 2 }),
      }),
    ).rejects.toMatchObject({ code: "schedule_start_failed" });
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
  });
});
