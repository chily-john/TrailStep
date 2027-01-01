import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { readStorageLifecycleState } from "@trailstep/core";
import { describe, expect, it } from "vitest";
import { main } from "../src/index.js";
import { tmpProject } from "../src/test-support/isolated.js";
import { markProjectRoot } from "../src/test-support/project-root-fixture.js";

const TEST_ROOT = tmpProject("trailstep-storage-cleaner-cli-tests-");

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeSource(path: string, source: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, source, "utf8");
}

async function createProject(taskId: string): Promise<string> {
  const cwd = resolve(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(cwd, { recursive: true });
  await markProjectRoot(cwd);
  return cwd;
}

async function writeTerminalRun(cwd: string, runId: string): Promise<void> {
  const runDir = join(cwd, ".trailstep", "runs", runId);
  await mkdir(runDir, { recursive: true });
  const timestamp = "2020-01-01T00:00:00.000Z";
  await writeFile(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({
      id: `${runId}-started`,
      runId,
      workflowId: "cleaner-cli-workflow",
      type: "workflow.started",
      timestamp,
      schemaVersion: "v0",
      payload: { runName: runId },
    })}\n${JSON.stringify({
      id: `${runId}-completed`,
      runId,
      workflowId: "cleaner-cli-workflow",
      type: "workflow.completed",
      timestamp,
      schemaVersion: "v0",
      payload: {},
    })}\n`,
    "utf8",
  );
}

async function runCli(
  cwd: string,
  argv: readonly string[],
): Promise<{
  readonly code: number;
  readonly lines: readonly string[];
  readonly errors: string[];
}> {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await main({
    argv,
    cwd,
    homeDir: join(cwd, "home"),
    env: { TRAILSTEP_RUNS_ROOT: ".trailstep/runs" },
    prompts: undefined,
    io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
  });
  return { code, lines, errors };
}

describe("CLI storage lifecycle cleaners end to end", () => {
  it("resolves a package manifest cleaner, emits plan/apply JSON, and keeps dry-run non-mutating", async ({
    task,
  }) => {
    const cwd = await createProject(task.id);
    try {
      const cleanerRef = "@acme/cleaners#worktrees";
      const packageDir = join(cwd, "node_modules", "@acme", "cleaners");
      await writeJson(join(packageDir, "package.json"), {
        name: "@acme/cleaners",
        type: "module",
        exports: { ".": { import: "./index.mjs" } },
        trailstep: { cleaners: { worktrees: "./index.mjs#worktreesCleaner" } },
      });
      await writeSource(
        join(packageDir, "index.mjs"),
        `export function worktreesCleaner(request) {
          if (request.options.failOnApply === true && request.mode === "apply") {
            return {
              schemaVersion: 1,
              actions: [],
              skipped: [],
              failures: [{ target: "apply-target", message: "cleaner apply failed" }],
              warnings: [],
            };
          }
          return {
            schemaVersion: 1,
            actions: request.runs.entries.map((entry) => ({
              kind: "worktree-remove",
              target: entry.runId,
              reason: request.mode + ":" + String(request.options.tag),
            })),
            skipped: [{ target: "kept", reason: "pinned" }],
            failures: [],
            warnings: [],
            summary: "cleaner " + request.mode,
          };
        }\n`,
      );
      await writeJson(join(cwd, ".trailstep", "config.json"), {
        storage: {
          lifecycle: {
            enabled: true,
            archiveAfter: false,
            deleteAfter: false,
            tmp: { archiveAfter: false, deleteAfter: false },
            cleaners: [{ ref: cleanerRef, options: { tag: "dry" } }],
          },
        },
      });
      await writeTerminalRun(cwd, "cleaner-run-1");

      const before = (await readdir(join(cwd, ".trailstep"))).sort();
      const dryRun = await runCli(cwd, ["storage", "gc", "--dry-run", "--json"]);
      expect(dryRun.code).toBe(0);
      expect(dryRun.errors).toEqual([]);
      expect(dryRun.lines).toHaveLength(1);
      expect(JSON.parse(dryRun.lines[0] as string)).toMatchObject({
        schemaVersion: 1,
        dryRun: true,
        planned: [],
        applied: [],
        failures: [],
        cleaners: [
          {
            ref: cleanerRef,
            outcome: "ok",
            mode: "plan",
            actions: [{ kind: "worktree-remove", target: "cleaner-run-1", reason: "plan:dry" }],
            skipped: [{ target: "kept", reason: "pinned" }],
            failures: [],
            warnings: [],
            summary: "cleaner plan",
          },
        ],
      });
      await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();
      expect((await readdir(join(cwd, ".trailstep"))).sort()).toEqual(before);
      await expect(stat(join(cwd, ".trailstep", ".storage-lifecycle.lock"))).rejects.toMatchObject({
        code: "ENOENT",
      });

      const apply = await runCli(cwd, ["storage", "gc", "--json"]);
      expect(apply.code).toBe(0);
      expect(apply.errors).toEqual([]);
      expect(apply.lines).toHaveLength(1);
      expect(JSON.parse(apply.lines[0] as string)).toMatchObject({
        schemaVersion: 1,
        dryRun: false,
        cleaners: [
          {
            ref: cleanerRef,
            outcome: "ok",
            mode: "apply",
            actions: [{ kind: "worktree-remove", target: "cleaner-run-1", reason: "apply:dry" }],
            summary: "cleaner apply",
          },
        ],
      });
      await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({
        lastOutcome: "explicit-gc",
        failures: 0,
        cleaners: {
          [cleanerRef]: { outcome: "ok", actions: 1, skipped: 1, failures: 0, warnings: 0 },
        },
      });

      await writeJson(join(cwd, ".trailstep", "config.json"), {
        storage: {
          lifecycle: {
            enabled: true,
            archiveAfter: false,
            deleteAfter: false,
            tmp: { archiveAfter: false, deleteAfter: false },
            cleaners: [
              { ref: cleanerRef, options: { tag: "dry", failOnApply: true }, timeoutMs: 5_000 },
            ],
          },
        },
      });
      const failingApply = await runCli(cwd, ["storage", "gc", "--json"]);
      expect(failingApply.code).toBe(0);
      expect(failingApply.errors).toEqual([]);
      expect(JSON.parse(failingApply.lines[0] as string)).toMatchObject({
        dryRun: false,
        cleaners: [
          {
            ref: cleanerRef,
            outcome: "ok",
            failures: [{ target: "apply-target", message: "cleaner apply failed" }],
          },
        ],
      });
      await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({
        lastOutcome: "explicit-gc-with-failures",
        failures: 1,
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("isolates timeout, crash, invalid report and healthy cleaners in one machine sweep", async ({
    task,
  }) => {
    const cwd = await createProject(`${task.id}-isolation`);
    try {
      const refs = {
        timeout: "./fixtures/timeout.mjs#clean",
        crash: "./fixtures/crash.mjs#clean",
        invalid: "./fixtures/invalid.mjs#clean",
        healthy: "./fixtures/healthy.mjs#clean",
      };
      await writeSource(
        join(cwd, "fixtures", "timeout.mjs"),
        "export function clean() { while (true) {} }\n",
      );
      await writeSource(
        join(cwd, "fixtures", "crash.mjs"),
        'export function clean() { process.stderr.write("crash boom\\n"); process.exit(3); }\n',
      );
      await writeSource(
        join(cwd, "fixtures", "invalid.mjs"),
        "export function clean() { return { schemaVersion: 1, actions: 'bad', skipped: [], failures: [], warnings: [] }; }\n",
      );
      await writeSource(
        join(cwd, "fixtures", "healthy.mjs"),
        `export function clean() {
          return {
            schemaVersion: 1,
            actions: [{ kind: "healthy", target: "run-1", reason: "ok" }],
            skipped: [],
            failures: [],
            warnings: ["healthy warning"],
            summary: "healthy summary",
          };
        }\n`,
      );
      await writeJson(join(cwd, ".trailstep", "config.json"), {
        storage: {
          lifecycle: {
            enabled: true,
            archiveAfter: false,
            deleteAfter: false,
            tmp: { archiveAfter: false, deleteAfter: false },
            cleaners: [
              { ref: refs.timeout, timeoutMs: 150 },
              { ref: refs.crash, timeoutMs: 5_000 },
              { ref: refs.invalid, timeoutMs: 5_000 },
              { ref: refs.healthy, timeoutMs: 5_000 },
            ],
          },
        },
      });

      const result = await runCli(cwd, ["storage", "gc", "--dry-run", "--json"]);
      expect(result.code).toBe(0);
      expect(result.errors).toEqual([]);
      expect(result.lines).toHaveLength(1);
      const payload = JSON.parse(result.lines[0] as string) as {
        readonly cleaners: readonly {
          readonly ref: string;
          readonly outcome: string;
          readonly failures: readonly { readonly message: string }[];
        }[];
      };
      expect(payload.cleaners.map((cleaner) => [cleaner.ref, cleaner.outcome])).toEqual([
        [refs.timeout, "timed-out"],
        [refs.crash, "runtime-error"],
        [refs.invalid, "invalid-report"],
        [refs.healthy, "ok"],
      ]);
      expect(payload.cleaners[0]?.failures[0]?.message).toContain("timed out");
      expect(payload.cleaners[1]?.failures[0]?.message).toContain("exit code 3");
      expect(payload.cleaners[2]?.failures[0]?.message).toContain("actions must be an array");
      expect(payload.cleaners[3]).toMatchObject({
        outcome: "ok",
        failures: [],
      });
      await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();
      const config = await readFile(join(cwd, ".trailstep", "config.json"), "utf8");
      expect(JSON.parse(config)).toMatchObject({
        storage: { lifecycle: { cleaners: expect.any(Array) } },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
