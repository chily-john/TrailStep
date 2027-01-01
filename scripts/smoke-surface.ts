// biome-ignore-all lint/style/noExcessiveLinesPerFile: single-file post-build smoke entrypoint; real-surface fixture staging stays inline to respect the scripts/ single-file guard
// Real-surface smoke entry point. Runs the built trailtest surface harness plus
// the package-owned MCP and dashboard smoke tests, then drives the built CLI
// through focused validation and implementationLoop fail-fast fixtures. This is
// a post-build maintenance entry (see the scripts/ entry classification): it
// requires installed dependencies and built dist artifacts, while root
// `pnpm smoke:surface` runs `pnpm build` first so callers can invoke it from a
// clean tree. Direct invocation still fails loudly via requireBuild when dist
// is missing. It stays single-file and uses node: builtins only (dynamic import
// is an absolute file URL to built dist), so the scripts/ guard still applies
// without relative runtime imports.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const trailtestDist = join(root, "engine", "trailtest", "dist", "index.js");
const cliEntry = join(root, "engine", "cli", "dist", "index.js");
const coreDist = join(root, "engine", "core", "dist", "index.js");
const flowsDist = join(root, "mountain", "flows", "dist", "index.js");
const mcpIndexDist = join(root, "engine", "mcp", "dist", "index.js");
const mcpServerDist = join(root, "engine", "mcp", "dist", "server.js");

const PACKAGE_TEST_TIMEOUT_MS = 10 * 60 * 1000;
const PACKAGE_TEST_MAX_BUFFER = 4 * 1024 * 1024;
const FIXTURE_CLI_TIMEOUT_MS = 2 * 60 * 1000;
const FIXTURE_CLI_MAX_BUFFER = 1024 * 1024;
const OUTPUT_TAIL_CHARS = 4000;

interface ManagedCommandRequest {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
}

interface ManagedCommandResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
  readonly truncated: boolean;
}

type RunManagedCommand = (request: ManagedCommandRequest) => Promise<ManagedCommandResult>;

interface CoreModule {
  readonly authoring?: {
    readonly runManagedCommand?: RunManagedCommand;
  };
}

interface TrailtestSurfaceModule {
  readonly runSurfaceSmoke: (options: { readonly cliEntry: string }) => Promise<{
    readonly checks: readonly string[];
    readonly runId: string;
    readonly waitRunId: string;
  }>;
}

function requireBuild(paths: readonly string[]): void {
  const missing = paths.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `scripts/smoke-surface.ts requires a prior \`pnpm build\` (root \`pnpm smoke:surface\` builds first); missing:\n${missing.join("\n")}`,
    );
  }
}

function tail(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= OUTPUT_TAIL_CHARS ? trimmed : trimmed.slice(-OUTPUT_TAIL_CHARS);
}

function readEnv(name: string): string | undefined {
  return (process.env as Readonly<Record<string, string | undefined>>)[name];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    throw new Error(
      `smoke:surface ${label} expected parseable JSON\n--- output tail ---\n${tail(text)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`smoke:surface ${label} expected a JSON object, got ${tail(text)}`);
  }
  return parsed as Record<string, unknown>;
}

function recordArray(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null && !Array.isArray(item),
      )
    : [];
}

const WINDOWS_CMD_SAFE_TOKEN = /^[A-Za-z0-9_@+=,./\\:-]+$/u;

function quoteWindowsCmdToken(token: string): string {
  if (token.length === 0) {
    return '""';
  }
  if (WINDOWS_CMD_SAFE_TOKEN.test(token)) {
    return token;
  }
  // Fixed argv quoting for cmd.exe /c: repo-controlled arguments only, never a
  // free-form shell string. Escape cmd-expanded characters and embedded quotes.
  const escaped = token
    .replaceAll("^", "^^")
    .replaceAll("%", "^%")
    .replaceAll("!", "^!")
    .replaceAll('"', '\\"');
  return `"${escaped}"`;
}

function buildPackageTestArgv(
  filter: string,
  file: string,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  const args = ["--filter", filter, "exec", "vitest", "run", file];
  if (platform !== "win32") {
    return ["pnpm", ...args];
  }
  // runManagedCommand uses shell:false, so .cmd shims cannot be spawned
  // directly on Windows; wrap the bounded, repo-controlled argv in cmd.exe.
  const commandLine = ["pnpm.cmd", ...args].map(quoteWindowsCmdToken).join(" ");
  const comSpec = readEnv("ComSpec") ?? "cmd.exe";
  return [comSpec, "/d", "/s", "/c", commandLine];
}

async function runManagedChecked(
  run: RunManagedCommand,
  label: string,
  request: ManagedCommandRequest,
  options: { readonly propagate?: boolean } = {},
): Promise<ManagedCommandResult> {
  let result: ManagedCommandResult;
  try {
    result = await run(request);
  } catch (error) {
    throw new Error(`smoke:surface ${label} failed to start: ${messageOf(error)}`);
  }
  if (options.propagate === true) {
    if (result.stdout.length > 0) {
      process.stdout.write(result.stdout);
    }
    if (result.stderr.length > 0) {
      process.stderr.write(result.stderr);
    }
  }
  const diagnostics = `--- output tail ---\n${tail(result.output)}`;
  if (result.timedOut) {
    throw new Error(`smoke:surface ${label} timed out\n${diagnostics}`);
  }
  if (result.truncated) {
    throw new Error(
      `smoke:surface ${label} output exceeded the managed command buffer limit\n${diagnostics}`,
    );
  }
  if (result.aborted || result.exitCode !== 0 || result.signal !== null) {
    const outcome = result.aborted
      ? "aborted"
      : result.signal !== null
        ? `signal ${result.signal}`
        : `status ${String(result.exitCode)}`;
    throw new Error(`smoke:surface ${label} failed with ${outcome}\n${diagnostics}`);
  }
  return result;
}

async function runPackageTest(
  run: RunManagedCommand,
  filter: string,
  file: string,
  label: string,
): Promise<void> {
  await runManagedChecked(
    run,
    label,
    {
      argv: buildPackageTestArgv(filter, file),
      cwd: root,
      timeoutMs: PACKAGE_TEST_TIMEOUT_MS,
      maxBuffer: PACKAGE_TEST_MAX_BUFFER,
    },
    { propagate: true },
  );
}

function isolatedEnv(project: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("TRAILSTEP_")) {
      env[key] = undefined;
    }
  }
  const home = join(project, "home");
  const scratch = join(project, "tmp");
  env.HOME = home;
  env.USERPROFILE = home;
  env.TMPDIR = scratch;
  env.TEMP = scratch;
  env.TMP = scratch;
  return env;
}

async function prepareFixtureProject(project: string): Promise<Record<string, string | undefined>> {
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(join(project, "home"), { recursive: true });
  await mkdir(join(project, "tmp"), { recursive: true });
  await mkdir(join(project, "workflows"), { recursive: true });
  return isolatedEnv(project);
}

async function runBuiltCli(
  run: RunManagedCommand,
  project: string,
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  label: string,
): Promise<string> {
  const result = await runManagedChecked(
    run,
    label,
    {
      argv: [process.execPath, cliEntry, ...args],
      cwd: project,
      env,
      timeoutMs: FIXTURE_CLI_TIMEOUT_MS,
      maxBuffer: FIXTURE_CLI_MAX_BUFFER,
    },
    { propagate: false },
  );
  return result.stdout;
}

async function runValidationFixture(run: RunManagedCommand, fixtureRoot: string): Promise<void> {
  const project = join(fixtureRoot, "validation-project");
  const env = await prepareFixtureProject(project);
  const flowsUrl = pathToFileURL(flowsDist).href;
  await writeFile(
    join(project, "package.json"),
    `${JSON.stringify(
      { name: "smoke-surface-validation", version: "0.0.0", private: true, type: "module" },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    join(project, "workflows", "validation.mjs"),
    `import { validation } from ${JSON.stringify(flowsUrl)};\nexport default validation;\n`,
    "utf8",
  );
  await mkdir(join(project, ".mountain"), { recursive: true });
  const pass = 'node -e "process.exit(0)"';
  await writeFile(
    join(project, ".mountain", "verification.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        commands: {
          edit: pass,
          focusedTests: "node marker.mjs",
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
  const markerScript = join(project, "marker.mjs");
  const markerFile = join(project, "focused-marker.txt");
  await writeFile(
    markerScript,
    `import { writeFileSync } from "node:fs";\nwriteFileSync("focused-marker.txt", "focused-ok", "utf8");\n`,
    "utf8",
  );

  const runName = "validation-focused";
  const started = parseJsonObject(
    await runBuiltCli(
      run,
      project,
      env,
      [
        "./workflows/validation.mjs",
        runName,
        "--input",
        JSON.stringify({ tier: "focused" }),
        "--json",
      ],
      "validation focused run",
    ),
    "validation focused run",
  );
  if (started.runId !== runName) {
    throw new Error(
      `smoke:surface validation focused run ack mismatch: ${JSON.stringify(started)}`,
    );
  }
  const output = parseJsonObject(
    await runBuiltCli(
      run,
      project,
      env,
      ["output", runName, "--json"],
      "validation focused output",
    ),
    "validation focused output",
  );
  if (output.status !== "completed") {
    throw new Error(
      `smoke:surface validation focused expected completed, got ${JSON.stringify(output)}`,
    );
  }
  const focusedCheck = recordArray(output.checks).find(
    (check) =>
      check.passed === true &&
      check.provenance === "runner" &&
      typeof check.command === "string" &&
      check.command.includes("marker.mjs"),
  );
  if (focusedCheck === undefined) {
    throw new Error(
      `smoke:surface validation focused expected a runner-provenance focused check, got ${JSON.stringify(output.checks)}`,
    );
  }
  const focusedCommand = recordArray(output.commands).find(
    (command) =>
      command.source === "verification" &&
      command.key === "focusedTests" &&
      command.passed === true,
  );
  if (focusedCommand === undefined) {
    throw new Error(
      `smoke:surface validation focused expected a passing focusedTests command, got ${JSON.stringify(output.commands)}`,
    );
  }
  if (!existsSync(markerFile)) {
    throw new Error(`smoke:surface validation focused marker missing at ${markerFile}`);
  }
  const marker = await readFile(markerFile, "utf8");
  if (!marker.includes("focused-ok")) {
    throw new Error(`smoke:surface validation focused marker content mismatch: ${marker}`);
  }

  await rm(markerFile, { force: true });
  await writeFile(join(project, ".mountain", "verification.json"), "{ not json\n", "utf8");
  const malformedName = "validation-malformed";
  await runBuiltCli(
    run,
    project,
    env,
    [
      "./workflows/validation.mjs",
      malformedName,
      "--input",
      JSON.stringify({ tier: "focused" }),
      "--json",
    ],
    "validation malformed run",
  );
  const malformed = parseJsonObject(
    await runBuiltCli(
      run,
      project,
      env,
      ["output", malformedName, "--json"],
      "validation malformed output",
    ),
    "validation malformed output",
  );
  if (malformed.status !== "blocked") {
    throw new Error(
      `smoke:surface validation malformed expected blocked, got ${JSON.stringify(malformed)}`,
    );
  }
  if (recordArray(malformed.checks).length !== 0) {
    throw new Error(
      `smoke:surface validation malformed expected zero checks, got ${JSON.stringify(malformed.checks)}`,
    );
  }
  if (recordArray(malformed.commands).length !== 0) {
    throw new Error(
      `smoke:surface validation malformed expected zero commands, got ${JSON.stringify(malformed.commands)}`,
    );
  }
  const malformedSummaries = recordArray(malformed.findings)
    .map((finding) => (typeof finding.summary === "string" ? finding.summary : ""))
    .join("\n");
  if (!malformedSummaries.includes("verification_contract_invalid")) {
    throw new Error(
      `smoke:surface validation malformed expected verification_contract_invalid, got ${JSON.stringify(malformed.findings)}`,
    );
  }
  if (existsSync(markerFile)) {
    throw new Error("smoke:surface validation malformed unexpectedly executed the marker command");
  }
}

async function readStartedStepIds(project: string, runName: string): Promise<string[]> {
  const raw = await readFile(join(project, ".trailstep", "runs", runName, "events.jsonl"), "utf8");
  const started: string[] = [];
  for (const line of raw.split("\n")) {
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
      started.push(record.stepId);
    }
  }
  return started;
}

async function runImplementationLoopFailFastFixture(
  run: RunManagedCommand,
  fixtureRoot: string,
): Promise<void> {
  const project = join(fixtureRoot, "implementation-loop-project");
  const env = await prepareFixtureProject(project);
  const flowsUrl = pathToFileURL(flowsDist).href;
  await writeFile(
    join(project, "package.json"),
    `${JSON.stringify(
      {
        name: "smoke-surface-implementation-loop",
        version: "0.0.0",
        private: true,
        type: "module",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    join(project, "workflows", "implementation-loop.mjs"),
    `import { implementationLoop } from ${JSON.stringify(flowsUrl)};\nexport default implementationLoop;\n`,
    "utf8",
  );
  const canaryPath = join(project, "agent-canary.txt");
  const providerPath = join(project, "canary-provider.mjs");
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
  const config = {
    version: 1,
    customProviders: {
      stub: {
        binary: process.execPath,
        args: [providerPath, "{{promptFile}}", "{{outputFile}}"],
      },
    },
    agents: { default: [{ provider: "stub" }] },
  };
  await mkdir(join(project, ".trailstep"), { recursive: true });
  await writeFile(
    join(project, ".trailstep", "config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );

  const scenarios: readonly {
    readonly runName: string;
    readonly setup: () => Promise<void>;
    readonly expected: string;
  }[] = [
    {
      runName: "loop-fail-fast-malformed",
      setup: async () => {
        await mkdir(join(project, ".mountain"), { recursive: true });
        await writeFile(join(project, ".mountain", "verification.json"), "{ not json\n", "utf8");
      },
      expected: "verification_contract_invalid",
    },
    {
      runName: "loop-fail-fast-empty",
      setup: async () => {
        await rm(join(project, ".mountain"), { recursive: true, force: true });
      },
      expected: "validation_contract_empty",
    },
  ];
  for (const scenario of scenarios) {
    await rm(canaryPath, { force: true });
    await scenario.setup();
    const started = parseJsonObject(
      await runBuiltCli(
        run,
        project,
        env,
        [
          "./workflows/implementation-loop.mjs",
          scenario.runName,
          "--input",
          JSON.stringify({ request: "Do the bounded work.", verificationTier: "focused" }),
          "--json",
        ],
        `implementationLoop ${scenario.runName} run`,
      ),
      `implementationLoop ${scenario.runName} run`,
    );
    if (started.runId !== scenario.runName) {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} ack mismatch: ${JSON.stringify(started)}`,
      );
    }
    const output = parseJsonObject(
      await runBuiltCli(
        run,
        project,
        env,
        ["output", scenario.runName, "--json"],
        `implementationLoop ${scenario.runName} output`,
      ),
      `implementationLoop ${scenario.runName} output`,
    );
    if (output.status !== "blocked") {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} expected blocked, got ${JSON.stringify(output)}`,
      );
    }
    if (recordArray(output.checks).length !== 0) {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} expected zero checks, got ${JSON.stringify(output.checks)}`,
      );
    }
    if (recordArray(output.changedFiles).length !== 0) {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} expected zero changedFiles, got ${JSON.stringify(output.changedFiles)}`,
      );
    }
    const summaries = recordArray(output.findings)
      .map((finding) => (typeof finding.summary === "string" ? finding.summary : ""))
      .join("\n");
    if (!summaries.includes(scenario.expected)) {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} expected ${scenario.expected}, got ${JSON.stringify(output.findings)}`,
      );
    }
    const startedSteps = await readStartedStepIds(project, scenario.runName);
    if (!startedSteps.includes("prepare-loop") || !startedSteps.includes("done")) {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} expected prepare-loop and done steps, got ${JSON.stringify(startedSteps)}`,
      );
    }
    for (const forbidden of ["plan", "implement", "fix"] as const) {
      if (startedSteps.includes(forbidden)) {
        throw new Error(
          `smoke:surface implementationLoop ${scenario.runName} unexpectedly started ${forbidden}: ${JSON.stringify(startedSteps)}`,
        );
      }
    }
    if (existsSync(canaryPath)) {
      throw new Error(
        `smoke:surface implementationLoop ${scenario.runName} invoked the stub provider canary at ${canaryPath}`,
      );
    }
  }
}

requireBuild([trailtestDist, cliEntry, coreDist, flowsDist, mcpIndexDist, mcpServerDist]);
const coreModule = (await import(pathToFileURL(coreDist).href)) as CoreModule;
const runManaged = coreModule.authoring?.runManagedCommand;
if (typeof runManaged !== "function") {
  throw new Error(
    "scripts/smoke-surface.ts could not load authoring.runManagedCommand from built @trailstep/core",
  );
}
const trailtest = (await import(pathToFileURL(trailtestDist).href)) as TrailtestSurfaceModule;
const surface = await trailtest.runSurfaceSmoke({ cliEntry });
console.log(`[smoke:surface] trailtest CLI/workflow/core smoke ok (${surface.checks.join(", ")})`);
await runPackageTest(
  runManaged,
  "@trailstep/mcp",
  "test/surface-smoke.test.ts",
  "MCP in-memory smoke",
);
console.log("[smoke:surface] MCP in-memory seven-tool smoke ok");
await runPackageTest(
  runManaged,
  "@trailstep/dashboard",
  "src/server/runs.test.ts",
  "dashboard generated-run smoke",
);
console.log("[smoke:surface] dashboard runtime-generated-run smoke ok");

const configuredTmp = readEnv("TRAILSTEP_TMP_DIR")?.trim();
const fixtureParent =
  configuredTmp !== undefined && configuredTmp.length > 0 ? resolve(configuredTmp) : tmpdir();
await mkdir(fixtureParent, { recursive: true });
let fixtureRoot: string | undefined;
let primaryError: unknown;
try {
  fixtureRoot = await mkdtemp(join(fixtureParent, "trailstep-smoke-surface-"));
  await runValidationFixture(runManaged, fixtureRoot);
  console.log("[smoke:surface] validation focused + malformed-contract fixture ok");
  await runImplementationLoopFailFastFixture(runManaged, fixtureRoot);
  console.log("[smoke:surface] implementationLoop fail-fast fixture ok");
} catch (error) {
  primaryError = error;
} finally {
  if (fixtureRoot !== undefined) {
    let cleanupError: unknown;
    try {
      await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      if (existsSync(fixtureRoot)) {
        cleanupError = new Error(`smoke:surface fixture cleanup left ${fixtureRoot} behind`);
      }
    } catch (error) {
      cleanupError = error;
    }
    if (cleanupError !== undefined) {
      if (primaryError === undefined) {
        primaryError = cleanupError;
      } else {
        console.error(`[smoke:surface] fixture cleanup error: ${messageOf(cleanupError)}`);
      }
    }
  }
}
if (primaryError !== undefined) {
  throw primaryError;
}
console.log("[smoke:surface] all real-surface smokes passed");
