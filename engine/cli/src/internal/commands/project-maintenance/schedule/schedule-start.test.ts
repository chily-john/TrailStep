import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildScheduleStartArgv,
  type ScheduleStartRunnerOptions,
  startScheduleRunInBackground,
} from "./schedule-start.js";

async function project(taskId: string): Promise<string> {
  const cwd = resolve(join("node_modules", ".tmp-trailstep-schedule-tests", taskId));
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(cwd, { recursive: true });
  return cwd;
}

describe("schedule start", () => {
  it("builds argv with runName immediately after workflowRef and before --input", () => {
    const input = { family: "generalization", scope: "Inspect." };
    const argv = buildScheduleStartArgv({
      cliEntry: "/cli/index.js",
      workflowRef: "@mountain/flows#projectReview",
      runName: "projectReview-20260101-000000-aabbccdd",
      input,
    });
    expect(argv).toEqual([
      "/cli/index.js",
      "@mountain/flows#projectReview",
      "projectReview-20260101-000000-aabbccdd",
      "--input",
      JSON.stringify(input),
    ]);
  });

  it("delegates to an injected runner with the exact argv and reports success/failure", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    const cliEntry = join(cwd, "fake-cli.js");
    await writeFile(cliEntry, "// stub\n", "utf8");
    const calls: ScheduleStartRunnerOptions[] = [];
    const input = { limit: 5 };
    const result = await startScheduleRunInBackground({
      projectRoot: cwd,
      workflowRef: "@mountain/flows#retro",
      runName: "retro-20260101-000000-aabbccdd",
      input,
      cliEntry,
      env: {},
      runner: async (options) => {
        calls.push(options);
        return { exitCode: 0 };
      },
    });
    expect(result).toEqual({ started: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.argv).toEqual([
      cliEntry,
      "@mountain/flows#retro",
      "retro-20260101-000000-aabbccdd",
      "--input",
      JSON.stringify(input),
    ]);
    expect(calls[0]?.cwd).toBe(cwd);

    const failed = await startScheduleRunInBackground({
      projectRoot: cwd,
      workflowRef: "@mountain/flows#retro",
      runName: "retro-2",
      input,
      cliEntry,
      env: {},
      runner: async () => ({ exitCode: 1 }),
    });
    expect(failed).toMatchObject({ started: false, code: "schedule_start_failed" });

    const thrown = await startScheduleRunInBackground({
      projectRoot: cwd,
      workflowRef: "@mountain/flows#retro",
      runName: "retro-3",
      input,
      cliEntry,
      env: {},
      runner: async () => {
        throw new Error("boom");
      },
    });
    expect(thrown).toMatchObject({ started: false, code: "schedule_start_failed", error: "boom" });
  });
});
