// biome-ignore-all lint/style/noExcessiveLinesPerFile: single-file post-build sandbox entrypoint; real-surface staging stays inline to respect the scripts/ single-file guard
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { ArchInventoryApi } from "./arch-inventory.js";

// Ephemeral full-project repro: builds a fresh sandbox project under the OS
// tmpdir, drives the local CLI build (never a global `trailstep`) through the
// stages registered at the bottom runner: init or --skip-init stub config,
// fixture workflow, workflows list, run, output, wait/answer/continue, failure,
// optional agent, validation-focused, implementation-loop-fail-fast, doctor,
// MCP listTools, and dashboard, verifying artifacts at every stage. The
// sandbox is deleted on success unless --keep is passed, and always kept (with
// its path printed) on failure.
//
// Isolation mirrors engine/cli/src/test/setup-clean-env.ts: HOME/USERPROFILE
// point into the sandbox and TRAILSTEP_* variables are stripped. The CLI has no
// global `--project` flag (only `trailstep mcp` does), so every CLI command
// runs with the sandbox as its cwd, which scopes `.trailstep/config.json`,
// discovery, and `.trailstep/runs` to the sandbox and prevents the repo root's
// own .trailstep/config.json from resolving.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const inventoryModule = (await import(
  new URL("./arch-inventory.ts", import.meta.url).href
)) as ArchInventoryApi;
const workspacePackages = new Map(
  inventoryModule.discoverProjectRoots(root).packages.map((pkg) => [pkg.name, pkg.path]),
);

function packageDir(packageName: string): string {
  const directory = workspacePackages.get(packageName);
  if (directory === undefined) {
    throw new Error(
      `workspace package ${packageName} is not discovered by the workspace inventory`,
    );
  }
  return directory;
}

const cliEntry = join(root, packageDir("@trailstep/cli"), "dist", "index.js");
const coreDist = join(root, packageDir("@trailstep/core"), "dist", "index.js");
const flowsDist = join(root, packageDir("@mountain/flows"), "dist", "index.js");
const mcpServerDist = join(root, packageDir("@trailstep/mcp"), "dist", "server.js");

const FIXTURE_PACKAGE = "@sandbox/trailstep-review-fixture";
const FIXTURE_REF = `${FIXTURE_PACKAGE}:review`;
const RUN_NAME = "sandbox-run";
const RUN_INPUT = '{"ok":true}';
const PROVIDER_PACKAGE_DIR = ["node_modules", "@trailstep", "provider-claude"];
const EXPECTED_MCP_TOOLS = [
  "trst_answer",
  "trst_describe_workflow",
  "trst_list_workflows",
  "trst_resume",
  "trst_run_workflow",
  "trst_watch",
];

const INIT_TIMEOUT_MS = 7 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 3 * 60 * 1000;
const POLL_INTERVAL_MS = 25;
const OUTPUT_TAIL_CHARS = 3000;

type Expectation = { pattern: string; response: string };

type RunCliOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  expectations?: Expectation[];
  timeoutMs?: number;
  acceptedExitCodes?: readonly number[];
};

type CliResult = { code: number | null; stdout: string; stderr: string };

type CliExit = { code: number | null; signal?: NodeJS.Signals | null; error?: Error };

// Scripted answers for the interactive `trailstep init` flow (init has no
// --yes flag). Each response is written only after its prompt is observed on
// stdout, because @clack/prompts drops keypresses that arrive while no prompt
// is listening. Select prompts submit the highlighted first option on Enter
// ("\r"); confirm prompts submit immediately on the "n" keypress.
const INIT_PROMPTS = [
  { pattern: "Provider", response: "\r" },
  { pattern: "Model override", response: "\r" },
  { pattern: "Reasoning/thinking override", response: "\r" },
  { pattern: "Configure another agent?", response: "n" },
  { pattern: "Configure recommended run artifact lifecycle storage?", response: "n" },
  { pattern: "Register the TrailStep MCP server", response: "n" },
];

const keepSandbox = process.argv.includes("--keep");
const skipInit = process.argv.includes("--skip-init");

class StageError extends Error {
  readonly stage: string;

  constructor(stage: string, message: string) {
    super(`stage "${stage}" failed: ${message}`);
    this.name = "StageError";
    this.stage = stage;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(undefined), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function tail(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > OUTPUT_TAIL_CHARS ? trimmed.slice(-OUTPUT_TAIL_CHARS) : trimmed;
}

interface KillableChild {
  readonly pid?: number;
  kill(signal?: NodeJS.Signals | number): boolean;
}

function safeKill(child: KillableChild, signal: NodeJS.Signals | number = "SIGKILL"): void {
  try {
    child.kill(signal);
  } catch {
    // The process may already have exited.
  }
}

// Cleanup for the CLI abort/timeout paths. POSIX children are spawned as their
// own process group so a negative-pid kill reaches descendants; Windows has no
// process groups here, so taskkill /T is tried first and direct kill is the
// fallback. Normal exits never invoke this.
function terminateCliProcessTree(child: KillableChild): void {
  const pid = child.pid;
  if (process.platform === "win32") {
    if (pid === undefined) {
      safeKill(child);
      return;
    }
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => safeKill(child));
      killer.unref?.();
    } catch {
      safeKill(child);
    }
    return;
  }
  if (pid !== undefined) {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Fall back to the direct child if the process group is already gone.
    }
  }
  safeKill(child);
}

function sandboxEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("TRAILSTEP_")) {
      env[key] = value;
    }
  }
  env.HOME = home;
  env.USERPROFILE = home;
  return env;
}

async function runCli(stage: string, args: string[], options: RunCliOptions): Promise<CliResult> {
  const {
    cwd,
    env,
    expectations = [],
    timeoutMs = COMMAND_TIMEOUT_MS,
    acceptedExitCodes = [0],
  } = options;
  const child = spawn(process.execPath, [cliEntry, ...args], {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let exit: CliExit | undefined;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdin.on("error", () => {
    // The child may exit before consuming every scripted answer.
  });
  const exited = new Promise<CliExit>((resolveExit) => {
    child.on("exit", (code, signal) => {
      const result: CliExit = { code, signal };
      exit = result;
      resolveExit(result);
    });
    child.on("error", (error) => {
      const result: CliExit = { code: null, error };
      exit = result;
      resolveExit(result);
    });
  });

  const deadline = Date.now() + timeoutMs;
  const combined = (): string => `${stdout}\n${stderr}`;
  const abort: (message: string) => never = (message) => {
    terminateCliProcessTree(child);
    throw new StageError(stage, `${message}\n--- output tail ---\n${tail(combined())}`);
  };

  try {
    if (expectations.length === 0) {
      child.stdin.end();
    }
    for (const { pattern, response } of expectations) {
      while (!stdout.includes(pattern)) {
        if (exit !== undefined) {
          abort(`CLI exited with code ${exit.code} before expected prompt "${pattern}"`);
        }
        if (Date.now() >= deadline) {
          abort(`timed out after ${timeoutMs}ms waiting for prompt "${pattern}"`);
        }
        await delay(POLL_INTERVAL_MS);
      }
      child.stdin.write(response);
    }
    if (expectations.length > 0) {
      // Every scripted answer has been written; closing stdin delivers EOF so
      // @clack/prompts' stdin keypress listener cannot keep the CLI process
      // alive after the final prompt resolves.
      child.stdin.end();
    }

    const remainingMs = Math.max(deadline - Date.now(), 1);
    const result = await raceWithTimeout(exited, remainingMs);
    if (result === undefined) {
      abort(`timed out after ${timeoutMs}ms waiting for the CLI to exit`);
    }
    if (result.error) {
      abort(`could not spawn the CLI: ${result.error.message}`);
    }
    if (result.code === null || !acceptedExitCodes.includes(result.code)) {
      abort(`CLI exited with code ${result.code}`);
    }
    return { code: result.code, stdout, stderr };
  } catch (error) {
    terminateCliProcessTree(child);
    if (error instanceof StageError) {
      throw error;
    }
    throw new StageError(stage, error instanceof Error ? error.message : String(error));
  }
}

async function expectPath(stage: string, path: string, label: string): Promise<void> {
  try {
    await access(path);
  } catch {
    throw new StageError(stage, `expected ${label} to exist at ${path}`);
  }
}

async function stage(name: string, run: () => Promise<unknown>): Promise<void> {
  console.log(`[sandbox] stage ${name}: running`);
  try {
    await run();
  } catch (error) {
    if (error instanceof StageError) {
      throw error;
    }
    throw new StageError(
      name,
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
  }
  console.log(`[sandbox] stage ${name}: ok`);
}

function preflight(): void {
  const dashboardRunsSource = join(
    root,
    packageDir("@trailstep/dashboard"),
    "src",
    "server",
    "runs.ts",
  );
  const missing = [cliEntry, coreDist, flowsDist, mcpServerDist, dashboardRunsSource].filter(
    (path) => !existsSync(path),
  );
  if (missing.length > 0) {
    throw new StageError(
      "preflight",
      `local build artifacts missing:\n${missing.join("\n")}\nRun \`pnpm build\` first.`,
    );
  }
}

async function writeConsumerPackage(sandbox: string): Promise<void> {
  const pkg = { name: "trailstep-sandbox", version: "0.0.0", private: true, type: "module" };
  await writeFile(join(sandbox, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
}

async function initStage(sandbox: string, home: string, env: NodeJS.ProcessEnv): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeConsumerPackage(sandbox);
  await runCli("init", ["init", "--scope", "project", "--no-install-skill"], {
    cwd: sandbox,
    env,
    expectations: INIT_PROMPTS,
    timeoutMs: INIT_TIMEOUT_MS,
  });
  const configPath = join(sandbox, ".trailstep", "config.json");
  await expectPath("init", configPath, ".trailstep/config.json in the sandbox");
  let config: unknown;
  try {
    config = JSON.parse(await readFile(configPath, "utf8"));
  } catch (error) {
    throw new StageError(
      "init",
      `.trailstep/config.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const agents = (config as { agents?: Record<string, unknown> } | null)?.agents ?? {};
  if (config === null || typeof config !== "object" || Object.keys(agents).length === 0) {
    throw new StageError("init", ".trailstep/config.json has no configured agents");
  }
  await expectPath(
    "init",
    join(sandbox, ...PROVIDER_PACKAGE_DIR, "package.json"),
    "the selected official provider package install",
  );
}

async function skipInitStage(sandbox: string, home: string): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeConsumerPackage(sandbox);
  const providerPath = join(sandbox, "stub-provider.mjs");
  await writeFile(
    providerPath,
    `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const [, , promptFile, outputFile] = process.argv;
const answer = readFileSync(promptFile, "utf8").includes("FAIL_STUB") ? "fail" : "stub-ok";
mkdirSync(dirname(outputFile), { recursive: true });
writeFileSync(outputFile, JSON.stringify({ answer }), "utf8");
`,
    "utf8",
  );
  const config = {
    version: 1,
    customProviders: {
      stub: { binary: process.execPath, args: [providerPath, "{{promptFile}}", "{{outputFile}}"] },
    },
    agents: { default: [{ provider: "stub" }] },
  };
  await mkdir(join(sandbox, ".trailstep"), { recursive: true });
  const configPath = join(sandbox, ".trailstep", "config.json");
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  await expectPath("skip-init", configPath, ".trailstep/config.json in the sandbox");
}

async function fixtureStage(sandbox: string): Promise<void> {
  const consumerPath = join(sandbox, "package.json");
  const consumer = JSON.parse(await readFile(consumerPath, "utf8")) as {
    dependencies?: Record<string, string>;
  };
  consumer.dependencies = { ...consumer.dependencies, [FIXTURE_PACKAGE]: "1.0.0" };
  await writeFile(consumerPath, `${JSON.stringify(consumer, null, 2)}\n`);

  const packageDir = join(sandbox, "node_modules", ...FIXTURE_PACKAGE.split("/"));
  await mkdir(packageDir, { recursive: true });
  const fixturePackage = {
    name: FIXTURE_PACKAGE,
    version: "1.0.0",
    type: "module",
    main: "./review.mjs",
    keywords: ["trailstep-workflow"],
  };
  await writeFile(join(packageDir, "package.json"), `${JSON.stringify(fixturePackage, null, 2)}\n`);

  const coreUrl = pathToFileURL(coreDist).href;
  const flowsUrl = pathToFileURL(flowsDist).href;
  const reviewSource = `import { authoring } from "${coreUrl}";

const { done, jsonSchema, step } = authoring;
const inputSchema = jsonSchema({
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
});
const outputSchema = jsonSchema({
  type: "object",
  properties: { ok: { type: "boolean" }, prepared: { type: "boolean" } },
  required: ["ok", "prepared"],
  additionalProperties: false,
});

const workflow = {
  id: "review",
  input: inputSchema,
  output: outputSchema,
  start: (input) =>
    step({ id: "prepare" })
      .do((stepInput) => done({ ...stepInput, prepared: true }))(input),
};

export const review = workflow;
export default workflow;
`;
  await writeFile(join(packageDir, "review.mjs"), reviewSource);
  await expectPath("fixture", join(packageDir, "review.mjs"), "the fixture workflow file");

  const workflowsDir = join(sandbox, "workflows");
  await mkdir(workflowsDir, { recursive: true });
  const flowImport = `import { authoring } from ${JSON.stringify(coreUrl)};\nconst { done, jsonSchema, step } = authoring;\n`;
  const objectSchema =
    'jsonSchema({ type: "object", properties: {}, additionalProperties: false })';
  await writeFile(
    join(workflowsDir, "waiting.mjs"),
    `${flowImport}export default { id: "waiting", input: ${objectSchema}, output: jsonSchema({ type: "object", properties: { approved: { type: "boolean" } }, required: ["approved"], additionalProperties: false }), start: (input) => step({ id: "approval" }).wait({ id: "approval", kind: "input", message: "Approve sandbox wait?", output: { approved: "boolean" } }).do(({ waits }) => done({ approved: waits.approval.approved === true }))(input) };\n`,
    "utf8",
  );
  await writeFile(
    join(workflowsDir, "failing.mjs"),
    `${flowImport}export default { id: "failing", input: ${objectSchema}, output: jsonSchema({ type: "object" }), start: (input) => step({ id: "boom" }).do(() => { throw new Error("intentional sandbox failure"); })(input) };\n`,
    "utf8",
  );
  await writeFile(
    join(workflowsDir, "agent.mjs"),
    `${flowImport}export default { id: "agent", input: ${objectSchema}, output: jsonSchema({ type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false }), agents: { worker: { size: "small" } }, start: (input) => step({ id: "ask" }).prompt(() => "Return a stub answer.", { agent: "worker", output: { answer: "string" } }).do((output) => done(output))(input) };\n`,
    "utf8",
  );
  await writeFile(
    join(workflowsDir, "validation.mjs"),
    `import { validation } from ${JSON.stringify(flowsUrl)};\nexport default validation;\n`,
    "utf8",
  );
  await writeFile(
    join(workflowsDir, "implementation-loop.mjs"),
    `import { implementationLoop } from ${JSON.stringify(flowsUrl)};\nexport default implementationLoop;\n`,
    "utf8",
  );
}

async function workflowsStage(
  sandbox: string,
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const { stdout } = await runCli("workflows", ["workflows"], { cwd: sandbox, env });
  if (!stdout.includes(FIXTURE_REF)) {
    throw new StageError(
      "workflows",
      `expected \`trailstep workflows\` to list ${FIXTURE_REF}\n--- output tail ---\n${tail(stdout)}`,
    );
  }
  void home;
}

async function runStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  const { stdout } = await runCli("run", [FIXTURE_REF, RUN_NAME, "--input", RUN_INPUT], {
    cwd: sandbox,
    env,
  });
  if (!stdout.includes("Workflow completed")) {
    throw new StageError(
      "run",
      `expected the run to report "Workflow completed"\n--- output tail ---\n${tail(stdout)}`,
    );
  }

  const eventsPath = join(sandbox, ".trailstep", "runs", RUN_NAME, "events.jsonl");
  await expectPath("run", eventsPath, "the run's events.jsonl");
  const events = await readFile(eventsPath, "utf8");
  for (const expected of ["step.started", "step.completed", "workflow.completed"]) {
    if (!events.includes(expected)) {
      throw new StageError("run", `events.jsonl is missing the ${expected} event`);
    }
  }
}

async function outputStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  const { stdout } = await runCli("output", ["output", RUN_NAME, "--json"], { cwd: sandbox, env });
  let parsed: { ok?: unknown; prepared?: unknown } | undefined;
  try {
    parsed = JSON.parse(stdout.trim()) as { ok?: unknown; prepared?: unknown };
  } catch {
    throw new StageError(
      "output",
      `expected parseable JSON output\n--- output tail ---\n${tail(stdout)}`,
    );
  }
  if (parsed?.ok !== true || parsed?.prepared !== true) {
    throw new StageError(
      "output",
      `expected the typed result {ok: true, prepared: true}, got ${JSON.stringify(parsed)}`,
    );
  }
}

async function doctorStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  // runCli fails the stage when doctor exits non-zero.
  await runCli("doctor", ["doctor"], { cwd: sandbox, env });
}

async function mcpStage(sandbox: string, home: string): Promise<void> {
  const mcpRequire = createRequire(join(root, packageDir("@trailstep/mcp"), "package.json"));
  let sdkPackage: { exports?: Record<string, { import?: unknown }> };
  let sdkRoot: string;
  try {
    const cjsClientPath = mcpRequire.resolve("@modelcontextprotocol/sdk/client/index.js");
    sdkRoot = resolve(dirname(cjsClientPath), "..", "..", "..");
    sdkPackage = JSON.parse(await readFile(join(sdkRoot, "package.json"), "utf8")) as {
      exports?: Record<string, { import?: unknown }>;
    };
  } catch (error) {
    throw new StageError(
      "mcp",
      `could not resolve @modelcontextprotocol/sdk: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const clientImport = sdkPackage.exports?.["./client"]?.import;
  const starImport = sdkPackage.exports?.["./*"]?.import;
  if (typeof clientImport !== "string" || typeof starImport !== "string") {
    throw new StageError("mcp", "unexpected @modelcontextprotocol/sdk exports map");
  }

  const { Client } = await import(pathToFileURL(join(sdkRoot, clientImport)).href);
  const { InMemoryTransport } = await import(
    pathToFileURL(join(sdkRoot, starImport.replace("*", "inMemory.js"))).href
  );
  const { createServer } = await import(pathToFileURL(mcpServerDist).href);

  const server = createServer({ projectDir: sandbox, homeDir: home });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "trailstep-sandbox", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const listed = await client.listTools();
  const names = listed.tools.map((tool: { name: string }) => tool.name).sort();
  await client.close().catch(() => undefined);

  if (JSON.stringify(names) !== JSON.stringify(EXPECTED_MCP_TOOLS)) {
    throw new StageError(
      "mcp",
      `expected MCP tools ${EXPECTED_MCP_TOOLS.join(", ")}; got ${names.join(", ")}`,
    );
  }
  console.log(`[sandbox] MCP listTools: ${names.join(", ")}`);
}

function parseJsonLine(stdout: string, stageName: string): Record<string, unknown> {
  try {
    return JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    throw new StageError(stageName, `expected parseable JSON output: ${tail(stdout)}`);
  }
}

async function waitAnswerContinueStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  const stageName = "wait-answer-continue";
  const runName = "wait-run";
  const options = { cwd: sandbox, env };
  const started = parseJsonLine(
    (
      await runCli(
        stageName,
        ["./workflows/waiting.mjs", runName, "--input", "{}", "--json"],
        options,
      )
    ).stdout,
    stageName,
  );
  if (started.runId !== runName) {
    throw new StageError(stageName, `waiting run ack mismatch: ${tail(JSON.stringify(started))}`);
  }
  const answered = parseJsonLine(
    (
      await runCli(
        stageName,
        [
          "answer",
          runName,
          "approval",
          "--json",
          JSON.stringify({ approved: true }),
          "--machine-json",
        ],
        options,
      )
    ).stdout,
    stageName,
  );
  if (answered.persisted !== true) {
    throw new StageError(stageName, `answer payload did not persist: ${JSON.stringify(answered)}`);
  }
  const continued = parseJsonLine(
    (await runCli(stageName, ["continue", runName, "--machine-json"], options)).stdout,
    stageName,
  );
  if (continued.resumed !== true) {
    throw new StageError(
      stageName,
      `continue payload did not resume: ${JSON.stringify(continued)}`,
    );
  }
  const events = await readFile(
    join(sandbox, ".trailstep", "runs", runName, "events.jsonl"),
    "utf8",
  );
  for (const expected of ["wait.started", "wait.satisfied", "workflow.completed"]) {
    if (!events.includes(expected)) {
      throw new StageError(stageName, `events.jsonl is missing ${expected}`);
    }
  }
  const output = parseJsonLine(
    (await runCli(stageName, ["output", runName, "--json"], options)).stdout,
    stageName,
  );
  if (output.approved !== true) {
    throw new StageError(stageName, `expected {approved: true}, got ${JSON.stringify(output)}`);
  }
}

async function failureStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  const result = await runCli(
    "failure",
    ["./workflows/failing.mjs", "fail-run", "--input", "{}", "--json"],
    { cwd: sandbox, env, acceptedExitCodes: [1] },
  );
  if (result.stdout.trim().length > 0) {
    throw new StageError("failure", `machine failure wrote stdout: ${tail(result.stdout)}`);
  }
  const payload = parseJsonLine(result.stderr, "failure");
  const error = payload.error as { code?: unknown } | undefined;
  if (typeof error?.code !== "string" || error.code.length === 0) {
    throw new StageError("failure", `error envelope has no code: ${tail(result.stderr)}`);
  }
}

async function agentStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  const runName = "agent-run";
  await runCli("agent", ["./workflows/agent.mjs", runName, "--input", "{}", "--json"], {
    cwd: sandbox,
    env,
  });
  const parsed = parseJsonLine(
    (await runCli("agent", ["output", runName, "--json"], { cwd: sandbox, env })).stdout,
    "agent",
  );
  if (parsed.answer !== "stub-ok") {
    throw new StageError(
      "agent",
      `expected stub answer "stub-ok", got ${tail(JSON.stringify(parsed))}`,
    );
  }
}

async function validationFocusedStage(sandbox: string, env: NodeJS.ProcessEnv): Promise<void> {
  const stageName = "validation-focused";
  const runName = "validation-focused-run";
  const mountainDir = join(sandbox, ".mountain");
  const markerScript = join(sandbox, "validation-focused-marker.mjs");
  const markerFile = join(sandbox, "validation-focused-marker.txt");
  try {
    await mkdir(mountainDir, { recursive: true });
    const pass = 'node -e "process.exit(0)"';
    await writeFile(
      join(mountainDir, "verification.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          commands: {
            edit: pass,
            focusedTests: "node validation-focused-marker.mjs",
            fullGate: pass,
            realSurface: pass,
            generatedSync: pass,
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      markerScript,
      `import { writeFileSync } from "node:fs";\nwriteFileSync("validation-focused-marker.txt", "focused-ok", "utf8");\n`,
      "utf8",
    );
    await rm(markerFile, { force: true });
    const started = parseJsonLine(
      (
        await runCli(
          stageName,
          ["./workflows/validation.mjs", runName, "--input", '{"tier":"focused"}', "--json"],
          { cwd: sandbox, env },
        )
      ).stdout,
      stageName,
    );
    if (started.runId !== runName) {
      throw new StageError(stageName, `validation run ack mismatch: ${JSON.stringify(started)}`);
    }
    const output = parseJsonLine(
      (await runCli(stageName, ["output", runName, "--json"], { cwd: sandbox, env })).stdout,
      stageName,
    );
    if (output.status !== "completed") {
      throw new StageError(
        stageName,
        `expected validation status completed, got ${JSON.stringify(output)}`,
      );
    }
    const checks = Array.isArray(output.checks)
      ? (output.checks as readonly Record<string, unknown>[])
      : [];
    const focusedCheck = checks.find(
      (check) =>
        check.passed === true &&
        check.provenance === "runner" &&
        typeof check.command === "string" &&
        check.command.includes("validation-focused-marker.mjs"),
    );
    if (focusedCheck === undefined) {
      throw new StageError(
        stageName,
        `expected a runner-provenance focused check, got ${JSON.stringify(output.checks)}`,
      );
    }
    const commands = Array.isArray(output.commands)
      ? (output.commands as readonly Record<string, unknown>[])
      : [];
    if (
      !commands.some(
        (command) =>
          command.source === "verification" &&
          command.key === "focusedTests" &&
          command.passed === true,
      )
    ) {
      throw new StageError(
        stageName,
        `expected a passing focusedTests command, got ${JSON.stringify(output.commands)}`,
      );
    }
    await expectPath(stageName, markerFile, "the focused validation marker");
    const marker = await readFile(markerFile, "utf8");
    if (!marker.includes("focused-ok")) {
      throw new StageError(stageName, `unexpected focused marker content: ${marker}`);
    }
  } finally {
    await rm(markerFile, { force: true });
    await rm(markerScript, { force: true });
    await rm(mountainDir, { recursive: true, force: true });
  }
}

async function implementationLoopFailFastStage(
  sandbox: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const stageName = "implementation-loop-fail-fast";
  const configPath = join(sandbox, ".trailstep", "config.json");
  const previousConfig = existsSync(configPath) ? await readFile(configPath, "utf8") : undefined;
  const canaryPath = join(sandbox, "agent-canary.txt");
  const providerPath = join(sandbox, "canary-provider.mjs");
  try {
    await writeFile(
      providerPath,
      `import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const canary = ${JSON.stringify(canaryPath)};
mkdirSync(dirname(canary), { recursive: true });
writeFileSync(canary, "agent-invoked", "utf8");
process.exit(1);
`,
      "utf8",
    );
    const canaryConfig = {
      version: 1,
      customProviders: {
        stub: {
          binary: process.execPath,
          args: [providerPath, "{{promptFile}}", "{{outputFile}}"],
        },
      },
      agents: { default: [{ provider: "stub" }] },
    };
    await mkdir(join(sandbox, ".trailstep"), { recursive: true });
    await writeFile(configPath, `${JSON.stringify(canaryConfig, null, 2)}\n`, "utf8");

    const scenarios: readonly {
      readonly runName: string;
      readonly setup: () => Promise<void>;
      readonly expected: string;
    }[] = [
      {
        runName: "loop-fail-fast-malformed",
        setup: async () => {
          await mkdir(join(sandbox, ".mountain"), { recursive: true });
          await writeFile(join(sandbox, ".mountain", "verification.json"), "{ not json\n", "utf8");
        },
        expected: "verification_contract_invalid",
      },
      {
        runName: "loop-fail-fast-empty",
        setup: async () => {
          await rm(join(sandbox, ".mountain"), { recursive: true, force: true });
        },
        expected: "validation_contract_empty",
      },
    ];
    for (const scenario of scenarios) {
      await rm(canaryPath, { force: true });
      await scenario.setup();
      const started = parseJsonLine(
        (
          await runCli(
            stageName,
            [
              "./workflows/implementation-loop.mjs",
              scenario.runName,
              "--input",
              JSON.stringify({ request: "Do the bounded work.", verificationTier: "focused" }),
              "--json",
            ],
            { cwd: sandbox, env },
          )
        ).stdout,
        stageName,
      );
      if (started.runId !== scenario.runName) {
        throw new StageError(
          stageName,
          `implementationLoop ack mismatch: ${JSON.stringify(started)}`,
        );
      }
      const output = parseJsonLine(
        (
          await runCli(stageName, ["output", scenario.runName, "--json"], {
            cwd: sandbox,
            env,
          })
        ).stdout,
        stageName,
      );
      if (output.status !== "blocked") {
        throw new StageError(
          stageName,
          `${scenario.runName} expected blocked, got ${JSON.stringify(output)}`,
        );
      }
      const checks = Array.isArray(output.checks) ? output.checks : [];
      const changedFiles = Array.isArray(output.changedFiles) ? output.changedFiles : [];
      if (checks.length !== 0 || changedFiles.length !== 0) {
        throw new StageError(
          stageName,
          `${scenario.runName} expected zero checks/changedFiles, got ${JSON.stringify(output)}`,
        );
      }
      const findings = Array.isArray(output.findings)
        ? (output.findings as readonly Record<string, unknown>[])
        : [];
      const summaries = findings
        .map((finding) => (typeof finding.summary === "string" ? finding.summary : ""))
        .join("\n");
      if (!summaries.includes(scenario.expected)) {
        throw new StageError(
          stageName,
          `${scenario.runName} expected ${scenario.expected}, got ${JSON.stringify(output.findings)}`,
        );
      }
      const eventsPath = join(sandbox, ".trailstep", "runs", scenario.runName, "events.jsonl");
      const rawEvents = await readFile(eventsPath, "utf8");
      const startedSteps: string[] = [];
      for (const line of rawEvents.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        let event: unknown;
        try {
          event = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (typeof event !== "object" || event === null || Array.isArray(event)) continue;
        const record = event as Record<string, unknown>;
        if (record.type === "step.started" && typeof record.stepId === "string") {
          startedSteps.push(record.stepId);
        }
      }
      if (!startedSteps.includes("prepare-loop") || !startedSteps.includes("done")) {
        throw new StageError(
          stageName,
          `${scenario.runName} expected prepare-loop and done steps, got ${JSON.stringify(startedSteps)}`,
        );
      }
      for (const forbidden of ["plan", "implement", "fix"]) {
        if (startedSteps.includes(forbidden)) {
          throw new StageError(
            stageName,
            `${scenario.runName} unexpectedly started ${forbidden}: ${JSON.stringify(startedSteps)}`,
          );
        }
      }
      if (existsSync(canaryPath)) {
        throw new StageError(
          stageName,
          `${scenario.runName} invoked the stub provider canary at ${canaryPath}`,
        );
      }
    }
  } finally {
    await rm(join(sandbox, ".mountain"), { recursive: true, force: true });
    await rm(canaryPath, { force: true });
    await rm(providerPath, { force: true });
    if (previousConfig !== undefined) {
      await writeFile(configPath, previousConfig, "utf8");
    } else {
      await rm(configPath, { force: true });
    }
  }
}

async function dashboardStage(sandbox: string): Promise<void> {
  const runsUrl = pathToFileURL(
    join(root, packageDir("@trailstep/dashboard"), "src", "server", "runs.ts"),
  ).href;
  const dashboard = (await import(runsUrl)) as {
    listRuns: (options: {
      cwd: string;
    }) => Promise<readonly { readonly runId: string; readonly status: string }[]>;
  };
  const statuses = new Map(
    (await dashboard.listRuns({ cwd: sandbox })).map((run) => [run.runId, run.status]),
  );
  const expected = skipInit
    ? ["sandbox-run", "wait-run", "agent-run"]
    : ["sandbox-run", "wait-run"];
  for (const runId of expected) {
    if (statuses.get(runId) !== "completed") {
      throw new StageError(
        "dashboard",
        `expected ${runId} completed, got ${JSON.stringify([...statuses])}`,
      );
    }
  }
  console.log(`[sandbox] dashboard runs: ${JSON.stringify([...statuses])}`);
}

async function main(): Promise<void> {
  preflight();
  const sandbox = await mkdtemp(join(tmpdir(), "trailstep-sandbox-"));
  const home = join(sandbox, "home");
  const env = sandboxEnv(home);
  console.log(`[sandbox] sandbox project: ${sandbox}`);

  try {
    if (skipInit) {
      console.log("[sandbox] --skip-init: writing stub-provider config without registry install");
      await stage("skip-init", () => skipInitStage(sandbox, home));
    } else {
      await stage("init", () => initStage(sandbox, home, env));
    }
    await stage("fixture", () => fixtureStage(sandbox));
    await stage("workflows", () => workflowsStage(sandbox, home, env));
    await stage("run", () => runStage(sandbox, env));
    await stage("output", () => outputStage(sandbox, env));
    await stage("wait-answer-continue", () => waitAnswerContinueStage(sandbox, env));
    await stage("failure", () => failureStage(sandbox, env));
    if (skipInit) {
      await stage("agent", () => agentStage(sandbox, env));
    }
    await stage("validation-focused", () => validationFocusedStage(sandbox, env));
    await stage("implementation-loop-fail-fast", () =>
      implementationLoopFailFastStage(sandbox, env),
    );
    await stage("doctor", () => doctorStage(sandbox, env));
    await stage("mcp", () => mcpStage(sandbox, home));
    await stage("dashboard", () => dashboardStage(sandbox));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[sandbox] ${message}`);
    console.error(`[sandbox] sandbox kept at ${sandbox}`);
    process.exitCode = 1;
    return;
  }

  if (keepSandbox) {
    console.log(`[sandbox] all stages passed; sandbox kept at ${sandbox}`);
  } else {
    await rm(sandbox, { recursive: true, force: true });
    console.log("[sandbox] all stages passed; sandbox removed");
  }
}

await main();
