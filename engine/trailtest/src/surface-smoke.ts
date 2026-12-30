import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listRunSummaries, readEventsForRun } from "@trailstep/core";

import { runSpawnedCli } from "./run-cli.js";
import { readPendingWait } from "./wait-answer.js";

const CLI_TIMEOUT_MS = 20_000;
const WAIT_TIMEOUT_MS = 10_000;

/** Options for {@link runSurfaceSmoke}. */
export interface RunSurfaceSmokeOptions {
  /** Path to the built `@trailstep/cli` entrypoint. */
  readonly cliEntry: string;
  /**
   * Optional project root. When omitted a fresh OS temp directory is created
   * and removed after the smoke run; when supplied, callers own cleanup.
   */
  readonly cwd?: string;
}

/** Result of a passing surface smoke run. */
export interface RunSurfaceSmokeResult {
  readonly cwd: string;
  readonly checks: readonly string[];
  readonly runId: string;
  readonly waitRunId: string;
}

function isolatedEnv(project: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("TRAILSTEP_")) {
      env[key] = value;
    }
  }
  const home = join(project, "home");
  const tmp = join(project, "tmp");
  env.HOME = home;
  env.USERPROFILE = home;
  env.TMPDIR = tmp;
  env.TEMP = tmp;
  env.TMP = tmp;
  return env;
}

function fixtureWorkflow(coreUrl: string, source: string): string {
  return source.replace("__CORE_URL__", JSON.stringify(coreUrl));
}

async function writeFixtures(project: string, coreUrl: string): Promise<void> {
  const workflows = join(project, "workflows");
  await mkdir(workflows, { recursive: true });
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(join(project, "home"), { recursive: true });
  await mkdir(join(project, "tmp"), { recursive: true });

  await writeFile(
    join(workflows, "smoke-run.mjs"),
    fixtureWorkflow(
      coreUrl,
      `import { authoring } from __CORE_URL__;
const { done, jsonSchema, step } = authoring;
const inputSchema = jsonSchema({
  type: "object",
  properties: { value: { type: "string" } },
  required: ["value"],
  additionalProperties: false,
});
const outputSchema = jsonSchema({
  type: "object",
  properties: { value: { type: "string" }, run: { type: "boolean" } },
  required: ["value", "run"],
  additionalProperties: false,
});
export default {
  id: "smoke-run",
  input: inputSchema,
  output: outputSchema,
  start: (input) =>
    step({ id: "pass" })
      .do((stepInput) => done({ ...stepInput, run: true }))(input),
};
`,
    ),
    "utf8",
  );

  await writeFile(
    join(workflows, "smoke-wait.mjs"),
    fixtureWorkflow(
      coreUrl,
      `import { authoring } from __CORE_URL__;
const { done, jsonSchema, step } = authoring;
const inputSchema = jsonSchema({
  type: "object",
  properties: {},
  additionalProperties: false,
});
const outputSchema = jsonSchema({
  type: "object",
  properties: { approved: { type: "boolean" }, ok: { type: "boolean" } },
  required: ["approved", "ok"],
  additionalProperties: false,
});
export default {
  id: "smoke-wait",
  input: inputSchema,
  output: outputSchema,
  start: (input) =>
    step({ id: "approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve smoke wait?",
        output: { approved: "boolean" },
      })
      .do(({ waits }) => done({ approved: waits.approval.approved, ok: true }))(input),
};
`,
    ),
    "utf8",
  );
}

function assertQuietStderr(stderr: string, label: string): void {
  if (stderr.trim().length > 0) {
    throw new Error(`surface smoke ${label}: expected quiet stderr, got ${JSON.stringify(stderr)}`);
  }
}

/**
 * Layer-safe CLI/workflow/core smoke. Creates an isolated temp project, runs a
 * fixture workflow through the built CLI in machine JSON mode, then drives a
 * real wait -> CLI answer -> CLI continue roundtrip. Never imports MCP or CLI
 * code and leaves no repo artifacts.
 */
export async function runSurfaceSmoke(
  options: RunSurfaceSmokeOptions,
): Promise<RunSurfaceSmokeResult> {
  const owned = options.cwd === undefined;
  const project = options.cwd ?? (await mkdtemp(join(tmpdir(), "trailstep-surface-smoke-")));
  const env = isolatedEnv(project);
  const checks: string[] = [];

  try {
    const coreUrl = import.meta.resolve("@trailstep/core");
    await writeFixtures(project, coreUrl);

    const runId = "smoke-run";
    const runResult = await runSpawnedCli({
      cliEntry: options.cliEntry,
      args: [
        "./workflows/smoke-run.mjs",
        runId,
        "--input",
        JSON.stringify({ value: "smoke" }),
        "--json",
      ],
      cwd: project,
      env,
      timeoutMs: CLI_TIMEOUT_MS,
      json: true,
    });
    if (runResult.code !== 0) {
      throw new Error(`surface smoke run exited ${String(runResult.code)}: ${runResult.stderr}`);
    }
    assertQuietStderr(runResult.stderr, "fixture run");
    const runAck = runResult.json as { readonly runId?: unknown; readonly status?: unknown };
    if (runAck.runId !== runId || runAck.status !== "started") {
      throw new Error(`surface smoke run: unexpected ack ${JSON.stringify(runResult.json)}`);
    }
    checks.push("fixture-run-machine-json");

    const outputResult = await runSpawnedCli({
      cliEntry: options.cliEntry,
      args: ["output", runId, "--json"],
      cwd: project,
      env,
      timeoutMs: CLI_TIMEOUT_MS,
      json: true,
    });
    if (outputResult.code !== 0) {
      throw new Error(
        `surface smoke output exited ${String(outputResult.code)}: ${outputResult.stderr}`,
      );
    }
    assertQuietStderr(outputResult.stderr, "fixture output");
    if (JSON.stringify(outputResult.json) !== JSON.stringify({ value: "smoke", run: true })) {
      throw new Error(
        `surface smoke output: unexpected typed result ${JSON.stringify(outputResult.json)}`,
      );
    }
    checks.push("fixture-output-machine-json");

    const waitRunId = "smoke-wait";
    const waitResult = await runSpawnedCli({
      cliEntry: options.cliEntry,
      args: ["./workflows/smoke-wait.mjs", waitRunId, "--input", "{}", "--json"],
      cwd: project,
      env,
      timeoutMs: CLI_TIMEOUT_MS,
      json: true,
    });
    if (waitResult.code !== 0) {
      throw new Error(
        `surface smoke waiting run exited ${String(waitResult.code)}: ${waitResult.stderr}`,
      );
    }
    assertQuietStderr(waitResult.stderr, "waiting run");
    const waitAck = waitResult.json as { readonly runId?: unknown };
    if (waitAck.runId !== waitRunId) {
      throw new Error(
        `surface smoke waiting run: unexpected ack ${JSON.stringify(waitResult.json)}`,
      );
    }

    const waitRunDir = join(project, ".trailstep", "runs", waitRunId);
    const pending = await readPendingWait({
      runDir: waitRunDir,
      waitId: "approval",
      timeoutMs: WAIT_TIMEOUT_MS,
    });
    if (pending.request?.outputSchema === undefined) {
      throw new Error("surface smoke wait: pending wait has no output schema");
    }
    checks.push("pending-wait-core-read");

    const answerResult = await runSpawnedCli({
      cliEntry: options.cliEntry,
      args: [
        "answer",
        waitRunId,
        "approval",
        "--json",
        JSON.stringify({ approved: true }),
        "--machine-json",
      ],
      cwd: project,
      env,
      timeoutMs: CLI_TIMEOUT_MS,
      json: true,
    });
    if (answerResult.code !== 0) {
      throw new Error(
        `surface smoke answer exited ${String(answerResult.code)}: ${answerResult.stderr}`,
      );
    }
    assertQuietStderr(answerResult.stderr, "answer");
    const answerAck = answerResult.json as { readonly persisted?: unknown };
    if (answerAck.persisted !== true) {
      throw new Error(
        `surface smoke answer: unexpected payload ${JSON.stringify(answerResult.json)}`,
      );
    }
    checks.push("wait-answer-machine-json");

    const continueResult = await runSpawnedCli({
      cliEntry: options.cliEntry,
      args: ["continue", waitRunId, "--machine-json"],
      cwd: project,
      env,
      timeoutMs: CLI_TIMEOUT_MS,
      json: true,
    });
    if (continueResult.code !== 0) {
      throw new Error(
        `surface smoke continue exited ${String(continueResult.code)}: ${continueResult.stderr}`,
      );
    }
    assertQuietStderr(continueResult.stderr, "continue");
    const continueAck = continueResult.json as { readonly resumed?: unknown };
    if (continueAck.resumed !== true) {
      throw new Error(
        `surface smoke continue: unexpected payload ${JSON.stringify(continueResult.json)}`,
      );
    }
    checks.push("wait-answer-continue-machine-json");

    const waitOutput = await runSpawnedCli({
      cliEntry: options.cliEntry,
      args: ["output", waitRunId, "--json"],
      cwd: project,
      env,
      timeoutMs: CLI_TIMEOUT_MS,
      json: true,
    });
    if (waitOutput.code !== 0) {
      throw new Error(
        `surface smoke wait output exited ${String(waitOutput.code)}: ${waitOutput.stderr}`,
      );
    }
    assertQuietStderr(waitOutput.stderr, "wait output");
    if (JSON.stringify(waitOutput.json) !== JSON.stringify({ approved: true, ok: true })) {
      throw new Error(
        `surface smoke wait output: unexpected typed result ${JSON.stringify(waitOutput.json)}`,
      );
    }
    checks.push("continued-output-machine-json");

    const summaries = await listRunSummaries({ cwd: project });
    const completed = summaries
      .filter((summary) => [runId, waitRunId].includes(summary.runId))
      .map((summary) => `${summary.runId}:${summary.status}`)
      .sort();
    if (
      JSON.stringify(completed) !== JSON.stringify([`${runId}:completed`, `${waitRunId}:completed`])
    ) {
      throw new Error(`surface smoke summaries: unexpected statuses ${JSON.stringify(completed)}`);
    }
    const waitEventTypes = new Set((await readEventsForRun(waitRunDir)).map((event) => event.type));
    for (const expected of ["wait.started", "wait.satisfied", "workflow.completed"] as const) {
      if (!waitEventTypes.has(expected)) {
        throw new Error(`surface smoke wait events missing ${expected}`);
      }
    }
    checks.push("core-run-summaries");

    return { cwd: project, checks, runId, waitRunId };
  } finally {
    if (owned) {
      await rm(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
