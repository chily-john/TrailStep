import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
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

interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCli(
  cwd: string,
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
): Promise<CliResult> {
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await main({
    argv,
    cwd,
    env,
    prompts: undefined,
    io: {
      writeLine: (line) => out.push(line),
      writeError: (line) => err.push(line),
    },
  });
  return { exitCode, stdout: out.join("\n"), stderr: err.join("\n") };
}

const validSchedule = {
  id: "generalization-review",
  workflow: "./workflows/review.mjs",
  every: "1h",
  enabled: true,
  input: { family: "generalization", scope: "Inspect flows." },
};

async function writeSchedules(
  cwd: string,
  schedules: readonly Record<string, unknown>[],
): Promise<void> {
  await mkdir(join(cwd, ".mountain"), { recursive: true });
  await writeFile(
    schedulesFilePath(cwd),
    `${JSON.stringify({ schemaVersion: 1, schedules }, null, 2)}\n`,
    "utf8",
  );
}

describe("schedule command machine contract", () => {
  it("emits one bare JSON success payload for list --json and reports schema-only entries", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    await writeSchedules(cwd, [{ ...validSchedule, workflow: "@missing/pkg#nope" }]);
    const result = await runCli(cwd, ["schedule", "list", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const payload = JSON.parse(result.stdout);
    expect(payload).toMatchObject({
      schemaVersion: 1,
      path: ".mountain/schedules.json",
    });
    expect(payload.schedules).toHaveLength(1);
    expect(payload.schedules[0]).toMatchObject({
      id: "generalization-review",
      workflow: "@missing/pkg#nope",
      every: "1h",
      enabled: true,
      active: false,
    });
  });

  it("emits one JSON error envelope on stderr with empty stdout for malformed schedules", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    await mkdir(join(cwd, ".mountain"), { recursive: true });
    await writeFile(schedulesFilePath(cwd), "{broken", "utf8");
    const result = await runCli(cwd, ["schedule", "list", "--json"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    const envelope = JSON.parse(result.stderr);
    expect(envelope.error.code).toBe("schedules_invalid");
    expect(typeof envelope.error.message).toBe("string");
    expect(envelope.error.details).toBeDefined();
  });

  it("routes remove --json failure through the machine failure envelope", async ({ task }) => {
    const cwd = await project(task.id);
    const result = await runCli(cwd, ["schedule", "remove", "missing", "--json"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    const envelope = JSON.parse(result.stderr);
    expect(envelope.error.code).toBe("schedule_not_found");
  });
});

describe("schedule add/list/remove round-trip", () => {
  it("adds, lists, rejects duplicates, removes, and leaves no temp residue", async ({ task }) => {
    const cwd = await project(task.id);
    const add = await runCli(cwd, [
      "schedule",
      "add",
      "daily-review",
      "--workflow",
      "./workflows/review.mjs",
      "--every",
      "1d",
      "--input",
      JSON.stringify({ family: "generalization", scope: "Inspect flows." }),
      "--json",
    ]);
    expect(add.exitCode).toBe(0);
    expect(add.stderr).toBe("");
    expect(JSON.parse(add.stdout)).toEqual({
      id: "daily-review",
      workflow: "./workflows/review.mjs",
      every: "1d",
      enabled: true,
      input: { family: "generalization", scope: "Inspect flows." },
    });

    const list = await runCli(cwd, ["schedule", "list", "--json"]);
    expect(list.exitCode).toBe(0);
    expect(JSON.parse(list.stdout).schedules.map((entry: { id: string }) => entry.id)).toEqual([
      "daily-review",
    ]);

    const duplicate = await runCli(cwd, [
      "schedule",
      "add",
      "daily-review",
      "--workflow",
      "./workflows/review.mjs",
      "--every",
      "1d",
      "--input",
      JSON.stringify({ family: "generalization", scope: "Inspect flows." }),
      "--json",
    ]);
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stdout).toBe("");
    expect(JSON.parse(duplicate.stderr).error.code).toBe("schedule_exists");

    const remove = await runCli(cwd, ["schedule", "remove", "daily-review", "--json"]);
    expect(remove.exitCode).toBe(0);
    expect(JSON.parse(remove.stdout)).toEqual({ removed: "daily-review" });

    const persisted = JSON.parse(await readFile(schedulesFilePath(cwd), "utf8"));
    expect(persisted).toEqual({ schemaVersion: 1, schedules: [] });
    const entries = await readdir(join(cwd, ".mountain"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("stores disabled schedules and rejects invalid inputs/refs fail-closed", async ({ task }) => {
    const cwd = await project(task.id);
    const disabled = await runCli(cwd, [
      "schedule",
      "add",
      "paused",
      "--workflow",
      "./workflows/review.mjs",
      "--every",
      "1h",
      "--input",
      JSON.stringify({ family: "generalization", scope: "Inspect flows." }),
      "--disabled",
      "--json",
    ]);
    expect(disabled.exitCode).toBe(0);
    expect(JSON.parse(disabled.stdout).enabled).toBe(false);

    const badInput = await runCli(cwd, [
      "schedule",
      "add",
      "bad-input",
      "--workflow",
      "./workflows/review.mjs",
      "--every",
      "1h",
      "--input",
      JSON.stringify({ family: "generalization" }),
      "--json",
    ]);
    expect(badInput.exitCode).toBe(1);
    expect(badInput.stdout).toBe("");
    expect(JSON.parse(badInput.stderr).error.code).toBe("validation_failed");

    const badRef = await runCli(cwd, [
      "schedule",
      "add",
      "bad-ref",
      "--workflow",
      "@missing/pkg#nope",
      "--every",
      "1h",
      "--json",
    ]);
    expect(badRef.exitCode).toBe(1);
    expect(badRef.stdout).toBe("");
    expect(JSON.parse(badRef.stderr).error.code).toBe("workflow_not_found");
  });
});

describe("schedule due command", () => {
  it("reports empty definitions without creating .mountain for missing file and dry-run", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    const list = await runCli(cwd, ["schedule", "list", "--json"]);
    expect(list.exitCode).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({ schedules: [] });
    expect(existsSync(join(cwd, ".mountain"))).toBe(false);

    const dry = await runCli(cwd, ["schedule", "due", "--dry-run", "--json"]);
    expect(dry.exitCode).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({
      dryRun: true,
      due: [],
      started: [],
      skipped: [],
      nextDue: [],
    });
    expect(existsSync(join(cwd, ".mountain"))).toBe(false);
  });

  it("computes due with --now, rejects invalid --now, and dry-run writes nothing", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    await writeSchedules(cwd, [validSchedule]);
    const invalidNow = await runCli(cwd, [
      "schedule",
      "due",
      "--dry-run",
      "--now",
      "not-a-date",
      "--json",
    ]);
    expect(invalidNow.exitCode).toBe(1);
    expect(invalidNow.stdout).toBe("");
    expect(JSON.parse(invalidNow.stderr).error.code).toBe("schedule_invalid_now");

    const now = "2026-01-02T00:00:00Z";
    const dry = await runCli(cwd, ["schedule", "due", "--dry-run", "--now", now, "--json"]);
    expect(dry.exitCode).toBe(0);
    expect(dry.stderr).toBe("");
    const payload = JSON.parse(dry.stdout);
    expect(payload).toMatchObject({ now: "2026-01-02T00:00:00.000Z", dryRun: true });
    expect(payload.due).toHaveLength(1);
    expect(payload.started).toEqual([]);
    expect(existsSync(schedulesStatePath(cwd))).toBe(false);
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
    const entries = await readdir(join(cwd, ".mountain"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("pre-validates candidates before spawning anything", async ({ task }) => {
    const cwd = await project(task.id);
    await writeSchedules(cwd, [
      validSchedule,
      { ...validSchedule, id: "bad-ref", workflow: "@missing/pkg#nope" },
    ]);
    const result = await runCli(cwd, [
      "schedule",
      "due",
      "--json",
      "--now",
      "2026-01-02T00:00:00Z",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error.code).toBe("workflow_not_found");
    expect(existsSync(schedulesStatePath(cwd))).toBe(false);
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
  });

  it("starts a due schedule through the detached CLI path with exact argv order", async ({
    task,
  }) => {
    const cwd = await project(task.id);
    await writeSchedules(cwd, [validSchedule]);
    const fakeCli = join(cwd, "fake-cli.mjs");
    const argvFile = join(cwd, "started-argv.json");
    await writeFile(
      fakeCli,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.SCHEDULE_ARGV_FILE, JSON.stringify(process.argv.slice(2)));\n",
      "utf8",
    );
    const result = await runCli(
      cwd,
      ["schedule", "due", "--now", "2026-01-02T00:00:00Z", "--json"],
      { TRAILSTEP_CLI_ENTRY: fakeCli, SCHEDULE_ARGV_FILE: argvFile },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const payload = JSON.parse(result.stdout);
    expect(payload.started).toHaveLength(1);
    const runName = payload.started[0].runName as string;
    expect(runName).toMatch(/^fixture-review-/u);
    const argv = JSON.parse(await readFile(argvFile, "utf8")) as string[];
    expect(argv).toEqual([
      "./workflows/review.mjs",
      runName,
      "--input",
      JSON.stringify(validSchedule.input),
    ]);
    const state = JSON.parse(await readFile(schedulesStatePath(cwd), "utf8"));
    expect(state.schedules["generalization-review"]).toEqual({
      lastStartedAt: "2026-01-02T00:00:00.000Z",
      lastRunId: runName,
    });
    expect(existsSync(schedulesLockPath(cwd))).toBe(false);
  });
});
