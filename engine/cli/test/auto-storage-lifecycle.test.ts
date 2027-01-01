import { mkdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { readStorageLifecycleState } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { main } from "../src/index.js";
import { tmpProject } from "../src/test-support/isolated.js";
import { markProjectRoot } from "../src/test-support/project-root-fixture.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const TEST_ROOT = tmpProject("trailstep-auto-storage-command-tests-");

async function createProject(taskId: string): Promise<string> {
  const cwd = resolve(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(cwd, { recursive: true });
  await markProjectRoot(cwd);
  return cwd;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeTerminalRun(cwd: string, runId: string, ageDays: number): Promise<string> {
  const timestamp = new Date(Date.now() - ageDays * DAY_MS).toISOString();
  const runDir = join(cwd, ".trailstep", "runs", runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${eventLine(runId, "workflow.started", timestamp)}\n${eventLine(runId, "workflow.completed", timestamp)}\n`,
    "utf8",
  );
  return runDir;
}

function eventLine(runId: string, type: string, timestamp: string): string {
  return JSON.stringify({
    id: `${runId}-${type}`,
    runId,
    workflowId: "auto-storage-command-workflow",
    type,
    timestamp,
    schemaVersion: "v0",
    payload: {},
  });
}

async function writeWorkflow(cwd: string): Promise<string> {
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  const path = join(workflowDir, "echo.mjs");
  await writeFile(
    path,
    `import { authoring } from '@trailstep/core';
    const { done, step } = authoring;
    const schema = {
      validate: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
      diagnostics: () => [],
      assert: (value, label) => {
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
        throw new Error(label + ' must be an object');
      },
      jsonSchema: { type: 'object' },
    };
    export default {
      id: 'auto-echo',
      input: schema,
      output: schema,
      start: (input) => step({ id: 'echo' }).do((stepInput) => done(stepInput))(input),
    };`,
    "utf8",
  );
  return "./workflows/echo.mjs";
}

async function runCli(
  cwd: string,
  argv: readonly string[],
  extra: {
    readonly agentSessionTerminalRunner?: () => Promise<{ exitCode: number }>;
  } = {},
): Promise<{ readonly code: number; readonly lines: string[]; readonly errors: string[] }> {
  const lines: string[] = [];
  const errors: string[] = [];
  const agentSessionTerminalRunner = extra.agentSessionTerminalRunner;
  const code = await main({
    argv,
    cwd,
    homeDir: join(cwd, "home"),
    env: {},
    io: {
      writeLine: (line) => lines.push(line),
      writeError: (line) => errors.push(line),
    },
    ...(agentSessionTerminalRunner === undefined
      ? {}
      : { agentSessionTerminalRunner: async () => await agentSessionTerminalRunner() }),
  });
  return { code, lines, errors };
}

async function writeBadTmpEntry(cwd: string): Promise<void> {
  const badDir = join(cwd, ".trailstep", "tmp", "bad-entry");
  await mkdir(badDir, { recursive: true });
  await writeFile(join(badDir, "file.txt"), "data", "utf8");
  await symlink("file.txt", join(badDir, "link.txt"));
  const old = new Date(Date.now() - 2 * DAY_MS);
  await utimes(badDir, old, old);
}

function openConfig(lifecycle?: Record<string, unknown>): Record<string, unknown> {
  return {
    version: 1,
    customProviders: {
      local: { binary: "local-agent", interactiveArgs: ["{{promptFile}}"] },
    },
    agents: { default: [{ provider: "local" }] },
    ...(lifecycle === undefined ? {} : { storage: { lifecycle } }),
  };
}

describe("automatic storage lifecycle command entrypoints", () => {
  it("triggers before run --json while preserving the machine JSON stdout contract", async ({
    task,
  }) => {
    const cwd = await createProject(`${task.id}-run-json`);
    const workflow = await writeWorkflow(cwd);
    const oldRunDir = await writeTerminalRun(cwd, "old-run", 10);

    const result = await runCli(cwd, [
      workflow,
      "auto-trigger-run",
      "--input",
      '{"ok":true}',
      "--json",
    ]);

    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines).toHaveLength(1);
    expect(JSON.parse(result.lines[0] as string)).toEqual({
      runId: "auto-trigger-run",
      runDir: expect.stringContaining(join(".trailstep", "runs", "auto-trigger-run")),
      status: "started",
      workflow,
    });
    await expect(stat(oldRunDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(cwd, ".trailstep", "runs", ".archive", "old-run.tar.gz")),
    ).resolves.toBeDefined();
    await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({ lastEntry: "run" });
  });

  it("triggers before runs --json while preserving the machine JSON stdout contract", async ({
    task,
  }) => {
    const cwd = await createProject(`${task.id}-runs-json`);
    const oldRunDir = await writeTerminalRun(cwd, "old-runs-entry", 10);

    const result = await runCli(cwd, ["runs", "--json"]);

    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines).toHaveLength(1);
    expect(Array.isArray(JSON.parse(result.lines[0] as string))).toBe(true);
    await expect(stat(oldRunDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(cwd, ".trailstep", "runs", ".archive", "old-runs-entry.tar.gz")),
    ).resolves.toBeDefined();
    await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({ lastEntry: "runs" });
  });

  it("triggers on open and resolves run-or-open's open branch through one underlying command path", async ({
    task,
  }) => {
    const openCwd = await createProject(`${task.id}-open`);
    await writeJson(join(openCwd, ".trailstep", "config.json"), openConfig());
    const oldOpenRun = await writeTerminalRun(openCwd, "old-open-run", 10);
    const opened = await runCli(openCwd, ["open"], {
      agentSessionTerminalRunner: async () => ({ exitCode: 0 }),
    });
    expect(opened.code).toBe(0);
    expect(opened.errors).toEqual([]);
    await expect(stat(oldOpenRun)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readStorageLifecycleState(openCwd)).resolves.toMatchObject({ lastEntry: "open" });

    const bareCwd = await createProject(`${task.id}-run-or-open`);
    await writeJson(
      join(bareCwd, ".trailstep", "config.json"),
      openConfig({
        enabled: true,
        archiveAfter: false,
        deleteAfter: false,
        tmp: { archiveAfter: "1d", deleteAfter: false },
        throttle: false,
      }),
    );
    await writeBadTmpEntry(bareCwd);
    const bare = await runCli(bareCwd, ["local"], {
      agentSessionTerminalRunner: async () => ({ exitCode: 0 }),
    });
    expect(bare.code).toBe(0);
    const failureWarnings = bare.errors.filter((line) =>
      line.includes("tmp-archive bad-entry failed"),
    );
    expect(failureWarnings).toHaveLength(1);
    await expect(readStorageLifecycleState(bareCwd)).resolves.toMatchObject({ lastEntry: "open" });
  });

  it("keeps machine JSON stderr quiet on cleanup failures while human mode warns, without breaking stdout", async ({
    task,
  }) => {
    const lifecycle = {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: "1d", deleteAfter: false },
      throttle: false,
    };
    const runCwd = await createProject(`${task.id}-failure-run`);
    const workflow = await writeWorkflow(runCwd);
    await writeJson(join(runCwd, ".trailstep", "config.json"), { storage: { lifecycle } });
    await writeBadTmpEntry(runCwd);
    const runResult = await runCli(runCwd, [
      workflow,
      "failure-run",
      "--input",
      '{"ok":true}',
      "--json",
    ]);
    expect(runResult.code).toBe(0);
    expect(runResult.lines).toHaveLength(1);
    expect(JSON.parse(runResult.lines[0] as string)).toMatchObject({
      runId: "failure-run",
      status: "started",
    });
    expect(runResult.errors).toEqual([]);

    const runsCwd = await createProject(`${task.id}-failure-runs`);
    await writeJson(join(runsCwd, ".trailstep", "config.json"), { storage: { lifecycle } });
    await writeBadTmpEntry(runsCwd);
    const runsResult = await runCli(runsCwd, ["runs", "--json"]);
    expect(runsResult.code).toBe(0);
    expect(runsResult.lines).toHaveLength(1);
    expect(JSON.parse(runsResult.lines[0] as string)).toEqual([]);
    expect(runsResult.errors).toEqual([]);

    const humanCwd = await createProject(`${task.id}-failure-human`);
    const humanWorkflow = await writeWorkflow(humanCwd);
    await writeJson(join(humanCwd, ".trailstep", "config.json"), { storage: { lifecycle } });
    await writeBadTmpEntry(humanCwd);
    const humanResult = await runCli(humanCwd, [
      humanWorkflow,
      "failure-human-run",
      "--input",
      '{"ok":true}',
    ]);
    expect(humanResult.code).toBe(0);
    expect(humanResult.errors.join("\n")).toContain("tmp-archive bad-entry failed");
  });

  it("runs configured cleaners on automatic triggers and keeps machine JSON stderr quiet", async ({
    task,
  }) => {
    const cleanerRef = "./fixtures/warn.mjs#clean";
    const cleanerSource =
      'export function clean() { return { schemaVersion: 1, actions: [], skipped: [], failures: [{ target: "item", message: "cleaner failed" }], warnings: ["cleaner warning"] }; }\n';
    const lifecycle = {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      throttle: false,
      cleaners: [{ ref: cleanerRef }],
    };

    const machineCwd = await createProject(`${task.id}-cleaner-machine`);
    const machineWorkflow = await writeWorkflow(machineCwd);
    await writeJson(join(machineCwd, ".trailstep", "config.json"), {
      storage: { lifecycle },
    });
    await mkdir(join(machineCwd, "fixtures"), { recursive: true });
    await writeFile(join(machineCwd, "fixtures", "warn.mjs"), cleanerSource, "utf8");
    const machine = await runCli(machineCwd, [
      machineWorkflow,
      "cleaner-machine-run",
      "--input",
      '{"ok":true}',
      "--json",
    ]);
    expect(machine.code).toBe(0);
    expect(machine.errors).toEqual([]);
    expect(machine.lines).toHaveLength(1);
    expect(JSON.parse(machine.lines[0] as string)).toMatchObject({
      runId: "cleaner-machine-run",
      status: "started",
    });
    await expect(readStorageLifecycleState(machineCwd)).resolves.toMatchObject({
      lastOutcome: "completed-with-failures",
      failures: 1,
      cleaners: {
        [cleanerRef]: {
          outcome: "ok",
          actions: 0,
          skipped: 0,
          failures: 1,
          warnings: 1,
        },
      },
    });

    const humanCwd = await createProject(`${task.id}-cleaner-human`);
    const humanWorkflow = await writeWorkflow(humanCwd);
    await writeJson(join(humanCwd, ".trailstep", "config.json"), {
      storage: { lifecycle },
    });
    await mkdir(join(humanCwd, "fixtures"), { recursive: true });
    await writeFile(join(humanCwd, "fixtures", "warn.mjs"), cleanerSource, "utf8");
    const human = await runCli(humanCwd, [
      humanWorkflow,
      "cleaner-human-run",
      "--input",
      '{"ok":true}',
    ]);
    expect(human.code).toBe(0);
    expect(human.errors.join("\n")).toContain("cleaner warning");
    expect(human.errors.join("\n")).toContain(
      `automatic storage lifecycle cleaner ${cleanerRef} item failed: cleaner failed`,
    );
  });
});
