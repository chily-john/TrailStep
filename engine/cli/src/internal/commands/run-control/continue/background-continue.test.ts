import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { authoring } from "@trailstep/core";
import { resolveCliEntry } from "@trailstep/mcp";
import { afterAll, describe, expect, it, vi } from "vitest";

import {
  type ContinueRunnerOptions,
  resolveContinueCliEntry,
  startContinueInBackground,
  statusFromEvents,
} from "./background-continue.js";

const trstResume = startContinueInBackground;

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

let tempRoot: string | undefined;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `${prefix}-`));
  tempRoot = tempRoot ?? dir;
  return dir;
}

function eventLine(
  type: Event["type"],
  index: number,
  payload: Record<string, unknown> = {},
  stepId?: string,
): string {
  return JSON.stringify({
    id: `evt-${index}-${type}`,
    runId: "run-test",
    workflowId: "wf-test",
    ...(stepId === undefined ? {} : { stepId }),
    type,
    timestamp: new Date().toISOString(),
    schemaVersion: "v0",
    payload,
  });
}

/** Writes the given event types (starting at `workflow.started`) as the run's trail. */
async function writeRunEvents(
  runDir: string,
  ...extraTypes: readonly Event["type"][]
): Promise<void> {
  await mkdir(runDir, { recursive: true });
  const types: readonly Event["type"][] = ["workflow.started", ...extraTypes];
  const lines = types.map((type, index) => eventLine(type, index + 1));
  await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");
}

async function writeStartedRun(runDir: string): Promise<void> {
  await writeRunEvents(runDir);
}

async function waitForFile(path: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return await readFile(path, "utf8");
    } catch {
      await sleep(25);
    }
  }
  throw new Error(`file never appeared: ${path}`);
}

afterAll(async () => {
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

describe("trst_resume delegates to the real continue path", () => {
  it("invokes the CLI continue command with the resolved run dir", async () => {
    const runDir = await makeTempDir("trst-resume-basic");
    await writeRunEvents(runDir, "workflow.completed");

    const calls: ContinueRunnerOptions[] = [];
    const runner = async (options: ContinueRunnerOptions) => {
      calls.push(options);
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const result = await trstResume({ runId: runDir, runner });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.runDir).toBe(runDir);
    expect(calls[0]?.cliEntry.length).toBeGreaterThan(0);
    expect(result).toEqual({
      resumed: true,
      runDir,
      status: "completed",
    });
  });

  it("reports status waiting for a run parked on a durable wait", async () => {
    const runDir = await makeTempDir("trst-resume-waiting");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine("workflow.started", 1),
        eventLine("wait.started", 2, { waitId: "approval" }, "ask"),
      ].join("\n")}\n`,
      "utf8",
    );

    const result = await trstResume({
      runId: runDir,
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });

    expect(result.resumed).toBe(true);
    expect(result.status).toBe("waiting");
    expect(result.background).toBeUndefined();
  });

  it("maps a failed continue exit to resumed false with the CLI error text", async () => {
    const runDir = await makeTempDir("trst-resume-failed");
    await writeStartedRun(runDir);

    const result = await trstResume({
      runId: runDir,
      runner: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "Run is not waiting: x\n",
      }),
    });

    expect(result.resumed).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toBe("Run is not waiting: x");
  });

  it("reports status blocked for a completed run with blocked output", async () => {
    const runDir = await makeTempDir("trst-resume-blocked");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine("workflow.started", 1),
        eventLine("workflow.completed", 2, {
          output: { status: "blocked", summary: "Agent cell exceeded maxTurns." },
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    const result = await trstResume({
      runId: runDir,
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });

    expect(result.resumed).toBe(true);
    expect(result.status).toBe("blocked");
  });

  it("reports status cancelled for a cancelled run", async () => {
    const runDir = await makeTempDir("trst-resume-cancelled");
    await writeRunEvents(runDir, "workflow.cancelled");

    const result = await trstResume({
      runId: runDir,
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });

    expect(result.resumed).toBe(true);
    expect(result.status).toBe("cancelled");
  });

  it("passes the caller env through to the continue runner", async () => {
    const runDir = await makeTempDir("trst-resume-env-thread");
    await writeRunEvents(runDir, "workflow.completed");

    const calls: ContinueRunnerOptions[] = [];
    const env = { TRAILSTEP_RUNS_ROOT: "custom-runs", TRST_THREAD_CHECK: "bar" };
    const result = await trstResume({
      runId: runDir,
      env,
      runner: async (options) => {
        calls.push(options);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    expect(result.resumed).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.env).toEqual(env);
  });

  it("defaults env to process.env so TRAILSTEP_RUNS_ROOT is honored without explicit env", async () => {
    const cwd = await makeTempDir("trst-resume-process-env");
    const runsRoot = join(cwd, "custom-runs");
    const runDir = join(runsRoot, "env-resume");
    await writeRunEvents(runDir, "workflow.completed");
    vi.stubEnv("TRAILSTEP_RUNS_ROOT", runsRoot);
    try {
      const calls: ContinueRunnerOptions[] = [];
      const result = await trstResume({
        runId: "env-resume",
        cwd,
        runner: async (options) => {
          calls.push(options);
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      });
      expect(result.resumed).toBe(true);
      expect(result.runDir).toBe(runDir);
      expect(calls[0]?.runDir).toBe(runDir);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not call continue for a run directory without events", async () => {
    const missingDir = await makeTempDir("trst-resume-missing");
    let runnerCalled = false;
    const result = await trstResume({
      runId: missingDir,
      runner: async () => {
        runnerCalled = true;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    expect(runnerCalled).toBe(false);
    expect(result.resumed).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("does not call continue for a run without workflow.started", async () => {
    const runDir = await makeTempDir("trst-resume-no-start");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({
        id: "evt-step",
        runId: "run-test",
        workflowId: "wf-test",
        type: "step.completed",
        timestamp: new Date().toISOString(),
        schemaVersion: "v0",
        payload: {},
      })}\n`,
      "utf8",
    );

    let runnerCalled = false;
    const result = await trstResume({
      runId: runDir,
      runner: async () => {
        runnerCalled = true;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    expect(runnerCalled).toBe(false);
    expect(result.resumed).toBe(false);
    expect(result.error).toContain("no workflow.started event");
  });
});

describe("trst_resume starts the continue detached and returns in bounded time", () => {
  it("returns while the continue is still running instead of awaiting it", async () => {
    const dir = await makeTempDir("trst-resume-detached");
    const runDir = join(dir, "run");
    await writeStartedRun(runDir);
    // Boots, then sits doing nothing observable — exactly like a continue that is
    // loading modules and discovering workflows. It dies on its own so the child
    // does not outlive the test run.
    const fakeCli = join(dir, "slow-cli.mjs");
    await writeFile(fakeCli, "setTimeout(() => process.exit(0), 3000);\n", "utf8");

    const startedAt = Date.now();
    const result = await trstResume({
      runId: runDir,
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      verifyStartTimeoutMs: 300,
    });
    const elapsed = Date.now() - startedAt;

    // The regression test for the blocking bug: the call resolves in the
    // verification window, not after the multi-minute continue.
    expect(elapsed).toBeLessThan(5000);
    expect(result.resumed).toBe(true);
    expect(result.status).toBe("running");
    expect(result.background).toBe(true);
    expect(result.error).toBeUndefined();
  }, 20_000);

  it("reports failed when the continue exits non-zero before producing events", async () => {
    const dir = await makeTempDir("trst-resume-detached-fail");
    const runDir = join(dir, "run");
    await writeStartedRun(runDir);
    const fakeCli = join(dir, "failing-cli.mjs");
    await writeFile(fakeCli, "process.exit(7);\n", "utf8");

    const result = await trstResume({
      runId: runDir,
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      verifyStartTimeoutMs: 10_000,
    });

    expect(result.resumed).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toBeTruthy();
    expect(result.error).toContain("code 7");
  }, 20_000);

  it("returns started once the continue takes the run lock", async () => {
    const dir = await makeTempDir("trst-resume-detached-lock");
    const runDir = join(dir, "run");
    await writeStartedRun(runDir);
    const fakeCli = join(dir, "lock-cli.mjs");
    // The continue re-enters core, which takes run.lock before appending events.
    await writeFile(
      fakeCli,
      [
        'import { writeFile } from "node:fs/promises";',
        'import { join } from "node:path";',
        "const runDir = process.argv[3];",
        "await writeFile(",
        '  join(runDir, "run.lock"),',
        "  JSON.stringify({",
        "    schemaVersion: 1,",
        '    runId: "run",',
        "    pid: process.pid,",
        "    startedAt: new Date().toISOString(),",
        "    lastHeartbeatAt: new Date().toISOString(),",
        '    nonce: "fake-continue",',
        "  }),",
        '  "utf8",',
        ");",
        "setTimeout(() => process.exit(0), 2000);",
        "",
      ].join("\n"),
      "utf8",
    );

    const startedAt = Date.now();
    const result = await trstResume({
      runId: runDir,
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      verifyStartTimeoutMs: 10_000,
    });
    const elapsed = Date.now() - startedAt;

    expect(result.resumed).toBe(true);
    // Lock evidence ends the verification instead of waiting out the budget.
    expect(elapsed).toBeLessThan(9000);
  }, 20_000);

  it("returns already-running when a live continue holds the run lock without spawning", async () => {
    const dir = await makeTempDir("trst-resume-live-lock");
    const runDir = join(dir, "run");
    await writeStartedRun(runDir);
    await writeFile(
      join(runDir, "run.lock"),
      JSON.stringify({
        schemaVersion: 1,
        runId: "run",
        pid: process.pid,
        startedAt: new Date().toISOString(),
        lastHeartbeatAt: new Date().toISOString(),
        nonce: "live-lock",
      }),
      "utf8",
    );
    const spawnLog = join(dir, "spawned.log");
    const fakeCli = join(dir, "should-not-spawn.mjs");
    await writeFile(
      fakeCli,
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(spawnLog)}, "spawned\\n");`,
      "utf8",
    );

    const result = await trstResume({
      runId: runDir,
      env: { TRAILSTEP_CLI_ENTRY: fakeCli },
      verifyStartTimeoutMs: 500,
    });

    expect(result).toMatchObject({
      resumed: true,
      runDir,
      status: "already-running",
      background: true,
      alreadyRunning: true,
    });
    expect(result.error).toBeUndefined();
    await sleep(100);
    expect(existsSync(spawnLog)).toBe(false);
  }, 20_000);

  it("spawns only one continue when two resumes race on the same run", async () => {
    const dir = await makeTempDir("trst-resume-concurrent");
    const runDir = join(dir, "run");
    await writeStartedRun(runDir);
    const spawnLog = join(dir, "spawned.log");
    const fakeCli = join(dir, "slow-start-cli.mjs");
    await writeFile(
      fakeCli,
      [
        'import { appendFileSync } from "node:fs";',
        `appendFileSync(${JSON.stringify(spawnLog)}, "spawned\\n");`,
        "await new Promise((resolve) => setTimeout(resolve, 150));",
        'appendFileSync(new URL("events.jsonl", "file://" + process.argv[3] + "/"), JSON.stringify({ id: "evt-done", runId: "run", workflowId: "wf", type: "workflow.completed", timestamp: new Date().toISOString(), schemaVersion: "v0", payload: {} }) + "\\n");',
        "process.exit(0);",
        "",
      ].join("\n"),
      "utf8",
    );

    const [first, second] = await Promise.all([
      trstResume({
        runId: runDir,
        env: { TRAILSTEP_CLI_ENTRY: fakeCli },
        verifyStartTimeoutMs: 3000,
      }),
      trstResume({
        runId: runDir,
        env: { TRAILSTEP_CLI_ENTRY: fakeCli },
        verifyStartTimeoutMs: 3000,
      }),
    ]);

    // Exactly one caller spawned the child; the other attached to it.
    const spawnLines = (await readFile(spawnLog, "utf8")).trim().split("\n").filter(Boolean);
    expect(spawnLines).toHaveLength(1);
    const results = [first, second];
    const attached = results.filter((result) => result.alreadyRunning === true);
    expect(attached).toHaveLength(1);
    expect(attached[0]?.status).toBe("already-running");
    expect(attached[0]?.background).toBe(true);
    expect(attached[0]?.resumed).toBe(true);
    const spawned = results.find((result) => result.alreadyRunning !== true);
    expect(spawned?.resumed).toBe(true);
    expect(spawned?.error).toBeUndefined();
  }, 20_000);

  it("merges caller env over process.env for the background continue", async () => {
    const root = await makeTempDir("trst-resume-detached-env");
    const runsRoot = join(root, "custom-runs");
    const runDir = join(runsRoot, "env-run");
    await writeStartedRun(runDir);
    const scriptPath = join(root, "fake-cli.mjs");
    const dumpPath = join(root, "env-dump.json");
    await writeFile(
      scriptPath,
      [
        'import { writeFileSync } from "node:fs";',
        "writeFileSync(",
        "  process.env.TRST_TEST_ENV_DUMP,",
        "  JSON.stringify({",
        "    inherited: process.env.TRST_TEST_INHERITED,",
        "    marker: process.env.TRST_TEST_MARKER,",
        "    runsRoot: process.env.TRAILSTEP_RUNS_ROOT ?? null,",
        "    hasPath: Boolean(process.env.PATH),",
        "  }),",
        '  "utf8",',
        ");",
        "process.exit(0);",
        "",
      ].join("\n"),
      "utf8",
    );

    vi.stubEnv("TRST_TEST_INHERITED", "from-process");
    vi.stubEnv("TRST_TEST_MARKER", "from-process");
    try {
      const result = await trstResume({
        runId: "env-run",
        cwd: root,
        env: {
          TRAILSTEP_CLI_ENTRY: scriptPath,
          TRAILSTEP_RUNS_ROOT: runsRoot,
          TRST_TEST_ENV_DUMP: dumpPath,
          TRST_TEST_MARKER: "caller",
        },
        verifyStartTimeoutMs: 10_000,
      });

      expect(result.resumed).toBe(true);
      expect(result.runDir).toBe(runDir);

      const dump = JSON.parse(await waitForFile(dumpPath)) as {
        inherited?: string;
        marker?: string;
        runsRoot?: string | null;
        hasPath?: boolean;
      };
      // Caller env wins over process.env…
      expect(dump.marker).toBe("caller");
      expect(dump.runsRoot).toBe(runsRoot);
      // …while the rest of process.env (including PATH) reaches the child even
      // though the caller env omitted it.
      expect(dump.inherited).toBe("from-process");
      expect(dump.hasPath).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 20_000);
});

describe("statusFromEvents derives the continue status from the trail, never from CLI prose", () => {
  const event = (type: Event["type"]): Event => ({
    id: `evt-${type}`,
    runId: "run-test",
    workflowId: "wf-test",
    type,
    timestamp: new Date(0).toISOString(),
    schemaVersion: "v0",
    payload: {},
  });

  it("maps each terminal event to its status", () => {
    expect(statusFromEvents([event("workflow.started"), event("workflow.completed")])).toBe(
      "completed",
    );
    expect(
      statusFromEvents([
        event("workflow.started"),
        {
          ...event("workflow.completed"),
          payload: { output: { status: "blocked", summary: "stopped" } },
        },
      ]),
    ).toBe("blocked");
    expect(statusFromEvents([event("workflow.started"), event("workflow.failed")])).toBe("failed");
    expect(statusFromEvents([event("workflow.started"), event("workflow.cancelled")])).toBe(
      "cancelled",
    );
  });

  it("never maps a pending cancel request to cancelled or waiting", () => {
    const bareCancel = [event("workflow.started"), event("workflow.cancelRequested")];
    expect(statusFromEvents(bareCancel)).toBe("running");
    // A pending wait must not be reported as answerable while the request is pending.
    expect(
      statusFromEvents([
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("wait.started"),
      ]),
    ).toBe("running");
    expect(
      statusFromEvents([
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.cancelled"),
      ]),
    ).toBe("cancelled");
  });

  it("ignores a cancel request superseded by workflow.resumed", () => {
    expect(
      statusFromEvents([
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.resumed"),
        event("step.started"),
      ]),
    ).toBe("running");
  });

  it("ignores a terminal event from a superseded cycle", () => {
    expect(
      statusFromEvents([
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.cancelled"),
        event("workflow.resumed"),
        event("step.started"),
      ]),
    ).toBe("running");
  });

  it("keeps running when a new request follows a resume, never waiting", () => {
    expect(
      statusFromEvents([
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.resumed"),
        event("step.started"),
        event("workflow.cancelRequested"),
      ]),
    ).toBe("running");
  });

  it("does not report a wait terminated by step.cancelled as waiting", () => {
    const rootWait = {
      ...event("wait.started"),
      stepId: "ask",
      payload: { waitId: "approval" },
    } as Event;
    const rootCancelled = { ...event("step.cancelled"), stepId: "ask" } as Event;
    expect(statusFromEvents([event("workflow.started"), rootWait, rootCancelled])).toBe("running");

    // A legacy unscoped cancellation cannot resolve an arbitrary branch wait,
    // and must not present that wait as waiting either.
    const branchWait = {
      ...event("wait.started"),
      stepId: "ask",
      payload: { waitId: "approval", branchId: "branch-a" },
    } as Event;
    expect(statusFromEvents([event("workflow.started"), branchWait, rootCancelled])).toBe(
      "running",
    );
  });

  it("maps a trailing wait.started to waiting", () => {
    const wait = {
      ...event("wait.started"),
      stepId: "ask",
      payload: { waitId: "approval" },
    } as Event;
    expect(statusFromEvents([event("workflow.started"), wait])).toBe("waiting");
  });

  it("maps a mid-run trail to running", () => {
    expect(statusFromEvents([event("workflow.started"), event("step.started")])).toBe("running");
  });

  it("maps an empty trail to unknown", () => {
    expect(statusFromEvents([])).toBe("unknown");
  });
});

describe("CLI entry resolution for the continue adapter", () => {
  it("honors the TRAILSTEP_CLI_ENTRY override with the shared MCP path normalization", () => {
    const env = { TRAILSTEP_CLI_ENTRY: "C:/cli/dist/index.js" };
    expect(resolveContinueCliEntry(undefined, env)).toBe(resolve("C:/cli/dist/index.js"));
    expect(resolveContinueCliEntry(undefined, env)).toBe(
      resolveCliEntry(env, { allowWorkspaceLookup: true }),
    );
  });

  it("normalizes an explicit CLI entry through the same policy as the MCP resolver", () => {
    expect(resolveContinueCliEntry("./cli/dist/index.js", {})).toBe(resolve("./cli/dist/index.js"));
    expect(resolveContinueCliEntry("./cli/dist/index.js", {})).toBe(
      resolveCliEntry({}, { cliEntry: "./cli/dist/index.js", allowWorkspaceLookup: true }),
    );
  });

  it("resolves an existing workspace cli entry (or undefined when unbuilt)", () => {
    const entry = resolveContinueCliEntry(undefined, {});
    if (entry === undefined) {
      // Unbuilt workspace: the resolver must return undefined, not a bogus path.
      expect(entry).toBeUndefined();
      return;
    }
    expect(existsSync(entry)).toBe(true);
    expect(entry.replace(/\\/gu, "/")).toContain("engine/cli/dist/index.js");
  });

  it("detects the running CLI through the built dist layout package.json", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "trst-cli-entry-detect-"));
    const distDir = join(packageRoot, "dist");
    const entry = join(distDir, "index.js");
    await mkdir(distDir, { recursive: true });
    await writeFile(entry, "// cli entry\n", "utf8");
    await writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "@trailstep/cli", version: "0.0.0" }),
      "utf8",
    );
    const originalArgv = [...process.argv];
    process.argv[1] = entry;
    try {
      // allow no workspace fallback check in this function: process detection
      // must return the running built entry itself.
      expect(resolveContinueCliEntry(undefined, {})).toBe(entry);
    } finally {
      process.argv.length = 0;
      process.argv.push(...originalArgv);
      await rm(packageRoot, { recursive: true, force: true });
    }
  });
});
