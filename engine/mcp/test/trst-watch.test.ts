import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { ToolReportError } from "../src/tools/tool_result.js";
import { trst_watch } from "../src/tools/trst_watch.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeStub(dir: string, name: string, source: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, source, "utf8");
  return file;
}

function expectToolErrorCode(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(ToolReportError);
  const payload = (error as ToolReportError).payload as { error?: { code?: string } };
  expect(payload.error?.code).toBe(code);
}

describe("trst_watch thin CLI wrapper", () => {
  it("spawns the CLI watch contract with default brief verbosity and returns the bare JSON snapshot", async () => {
    const dir = await tempDir("trst-watch-wrapper-default-");
    const argvLog = join(dir, "argv.json");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.STUB_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ state: "terminal", runId: "run-1", sinceCursor: 0, cursor: 42, timedOut: false, lastEventType: "workflow.completed", requestedWaitMs: 14400000, effectiveWaitMs: 14400000, output: { ok: true } }) + "\\n");`,
    );
    const result = await trst_watch(
      { runId: "run-1" },
      { cwd: dir, cliEntry: stub, env: { STUB_ARGV_LOG: argvLog } },
    );
    expect(result).toMatchObject({
      state: "terminal",
      runId: "run-1",
      sinceCursor: 0,
      cursor: 42,
      timedOut: false,
      requestedWaitMs: 14_400_000,
      effectiveWaitMs: 14_400_000,
      output: { ok: true },
    });
    const argv = JSON.parse(await readFile(argvLog, "utf8")) as string[];
    expect(argv).toEqual(["watch", "run-1", "--json", "--verbosity", "brief"]);
    expect(argv).not.toContain("--progress-jsonl");
    expect(argv).not.toContain("--max-wait-ms");
  });

  it("maps optional cursor, verbosity, maxWaitMs, and waitFor to CLI flags", async () => {
    const dir = await tempDir("trst-watch-wrapper-args-");
    const argvLog = join(dir, "argv.json");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.STUB_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ state: "in-progress", runId: "run-2", sinceCursor: 0, cursor: 0, timedOut: false, requestedWaitMs: 5000, effectiveWaitMs: 5000, lines: [] }) + "\\n");`,
    );
    const result = await trst_watch(
      { runId: "run-2", cursor: 0, verbosity: "full", maxWaitMs: 5000, waitFor: "terminal" },
      { cwd: dir, cliEntry: stub, env: { STUB_ARGV_LOG: argvLog } },
    );
    expect(result.state).toBe("in-progress");
    const argv = JSON.parse(await readFile(argvLog, "utf8")) as string[];
    expect(argv).toEqual([
      "watch",
      "run-2",
      "--json",
      "--verbosity",
      "full",
      "--cursor",
      "0",
      "--max-wait-ms",
      "5000",
      "--wait-for",
      "terminal",
    ]);
  });

  it("forwards --progress-jsonl stderr lines when a progress token is supplied", async () => {
    const dir = await tempDir("trst-watch-wrapper-progress-");
    const argvLog = join(dir, "argv.json");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `import { writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
writeFileSync(process.env.STUB_ARGV_LOG, JSON.stringify(argv), "utf8");
if (argv.includes("--progress-jsonl")) {
  process.stderr.write(JSON.stringify({ type: "progress", state: "in-progress", lastEventType: "step.started", step: "delegate-turn", elapsedMs: 0 }) + "\\n");
  process.stderr.write("not-json\\n");
  process.stderr.write(JSON.stringify({ type: "progress", state: "in-progress", lastEventType: "step.progress", step: "delegate-turn", elapsedMs: 1200 }) + "\\n");
}
process.stdout.write(JSON.stringify({ state: "in-progress", runId: "run-1", sinceCursor: 0, cursor: 0, timedOut: true, requestedWaitMs: 600, effectiveWaitMs: 600 }) + "\\n");`,
    );
    const progress: {
      state?: string;
      step?: string;
      lastEventType?: string;
      elapsedMs?: number;
    }[] = [];
    const result = await trst_watch(
      { runId: "run-1", maxWaitMs: 600 },
      {
        cwd: dir,
        cliEntry: stub,
        progress: true,
        progressIntervalMs: 80,
        onProgress: (line) => {
          progress.push(line);
        },
        env: { STUB_ARGV_LOG: argvLog },
      },
    );
    expect(result).toMatchObject({ state: "in-progress", timedOut: true, effectiveWaitMs: 600 });
    const argv = JSON.parse(await readFile(argvLog, "utf8")) as string[];
    expect(argv).toContain("--progress-jsonl");
    expect(progress).toEqual([
      {
        type: "progress",
        state: "in-progress",
        lastEventType: "step.started",
        step: "delegate-turn",
        elapsedMs: 0,
      },
      {
        type: "progress",
        state: "in-progress",
        lastEventType: "step.progress",
        step: "delegate-turn",
        elapsedMs: 1200,
      },
    ]);
  });

  it("spawns without progress and emits no callbacks when no progress token is supplied", async () => {
    const dir = await tempDir("trst-watch-wrapper-noprogress-");
    const argvLog = join(dir, "argv.json");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.STUB_ARGV_LOG, JSON.stringify(process.argv.slice(2)), "utf8");
process.stdout.write(JSON.stringify({ state: "terminal", runId: "run-1", sinceCursor: 0, cursor: 0, timedOut: false, requestedWaitMs: 14400000, effectiveWaitMs: 14400000 }) + "\\n");`,
    );
    let callbacks = 0;
    const result = await trst_watch(
      { runId: "run-1" },
      {
        cwd: dir,
        cliEntry: stub,
        onProgress: () => {
          callbacks += 1;
        },
        env: { STUB_ARGV_LOG: argvLog },
      },
    );
    expect(result.state).toBe("terminal");
    expect(callbacks).toBe(0);
    const argv = JSON.parse(await readFile(argvLog, "utf8")) as string[];
    expect(argv).not.toContain("--progress-jsonl");
  });

  it("returns crashed/unknown exit-2/3 snapshots as normal structured results", async () => {
    const dir = await tempDir("trst-watch-wrapper-crash-");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `const runId = process.argv[3];
if (runId === "stale") {
  process.stdout.write(JSON.stringify({ state: "crashed", runId: "stale", sinceCursor: 0, cursor: 0, timedOut: false, requestedWaitMs: 0, effectiveWaitMs: 0, crash: { code: "no-live-process", reason: "no owner" } }) + "\\n");
  process.exit(2);
}
process.stdout.write(JSON.stringify({ state: "crashed", runId: "unknown", sinceCursor: 0, cursor: 0, timedOut: false, requestedWaitMs: 0, effectiveWaitMs: 0, crash: { code: "unknown-run-state", reason: "cancellation pending" } }) + "\\n");
process.exit(3);`,
    );
    const stale = await trst_watch({ runId: "stale", maxWaitMs: 0 }, { cwd: dir, cliEntry: stub });
    expect(stale).toMatchObject({
      state: "crashed",
      crash: { code: "no-live-process" },
    });
    const unknown = await trst_watch(
      { runId: "unknown", maxWaitMs: 0 },
      { cwd: dir, cliEntry: stub },
    );
    expect(unknown).toMatchObject({
      state: "crashed",
      crash: { code: "unknown-run-state" },
    });
  });

  it("parses an error envelope after advisory progress lines as a structured tool error", async () => {
    const dir = await tempDir("trst-watch-wrapper-error-");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `process.stderr.write(JSON.stringify({ type: "progress", state: "started", elapsedMs: 0 }) + "\\n");
process.stderr.write(JSON.stringify({ error: { code: "run_not_found", message: "Run not found or unreadable: nope", details: {} } }) + "\\n");
process.exit(1);`,
    );
    let progressCount = 0;
    let failure: unknown;
    try {
      await trst_watch(
        { runId: "nope" },
        {
          cwd: dir,
          cliEntry: stub,
          progress: true,
          onProgress: () => {
            progressCount += 1;
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    expect(progressCount).toBe(1);
    expectToolErrorCode(failure, "run_not_found");
    expect((failure as ToolReportError).payload).toMatchObject({
      error: { message: "Run not found or unreadable: nope" },
    });
  });

  it("rejects invalid arguments and missing CLI entries as structured errors", async () => {
    const dir = await tempDir("trst-watch-wrapper-validate-");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `process.stdout.write(JSON.stringify({ state: "terminal", runId: "r", sinceCursor: 0, cursor: 0, timedOut: false, requestedWaitMs: 0, effectiveWaitMs: 0 }) + "\\n");`,
    );
    const cases: readonly [unknown, string][] = [
      [{}, "usage_error"],
      [{ runId: "r", verbosity: "loud" }, "usage_error"],
      [{ runId: "r", waitFor: "forever" }, "usage_error"],
      [{ runId: "r", cursor: -1 }, "usage_error"],
      [{ runId: "r", maxWaitMs: 1.5 }, "usage_error"],
    ];
    for (const [params, code] of cases) {
      let failure: unknown;
      try {
        await trst_watch(params as never, { cwd: dir, cliEntry: stub });
      } catch (error) {
        failure = error;
      }
      expectToolErrorCode(failure, code);
    }
    let missing: unknown;
    try {
      await trst_watch({ runId: "r" }, { cwd: dir, cliEntry: join(dir, "missing-cli.mjs") });
    } catch (error) {
      missing = error;
    }
    expectToolErrorCode(missing, "cli_entry_not_found");
  });

  it("maps a spawn error to spawn_failed with errno and threads homeDir into the child env", async () => {
    const dir = await tempDir("trst-watch-wrapper-spawn-");
    const homeLog = join(dir, "home.txt");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `import { writeFileSync } from "node:fs";
writeFileSync(process.env.STUB_HOME_LOG, process.env.HOME ?? "", "utf8");
process.stdout.write(JSON.stringify({ state: "terminal", runId: "r", sinceCursor: 0, cursor: 0, timedOut: false, requestedWaitMs: 0, effectiveWaitMs: 0 }) + "\\n");`,
    );
    let spawnFailure: unknown;
    try {
      await trst_watch({ runId: "r" }, { cwd: join(dir, "missing-cwd"), cliEntry: stub });
    } catch (error) {
      spawnFailure = error;
    }
    expectToolErrorCode(spawnFailure, "spawn_failed");
    expect((spawnFailure as ToolReportError).payload).toMatchObject({
      error: { details: { errno: "ENOENT" } },
    });

    const customHome = join(dir, "custom-home");
    await trst_watch(
      { runId: "r" },
      {
        cwd: dir,
        cliEntry: stub,
        homeDir: customHome,
        env: { STUB_HOME_LOG: homeLog },
      },
    );
    expect(await readFile(homeLog, "utf8")).toBe(customHome);
  });

  it("aborts the spawned CLI on caller signal and returns a structured aborted error", async () => {
    const dir = await tempDir("trst-watch-wrapper-abort-");
    const marker = join(dir, "terminated.txt");
    const stub = await writeStub(
      dir,
      "stub-cli.mjs",
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => {
  writeFileSync(process.env.STUB_TERM_MARKER, "terminated", "utf8");
  process.exit(0);
});
process.stderr.write(JSON.stringify({ type: "progress", state: "started", elapsedMs: 0 }) + "\\n");
setInterval(() => {}, 1000);`,
    );
    const controller = new AbortController();
    let failure: unknown;
    try {
      await trst_watch(
        { runId: "r", maxWaitMs: 5000 },
        {
          cwd: dir,
          cliEntry: stub,
          progress: true,
          signal: controller.signal,
          env: { STUB_TERM_MARKER: marker },
          onProgress: () => {
            controller.abort();
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    expectToolErrorCode(failure, "aborted");
    expect(existsSync(marker)).toBe(true);
  });
});
