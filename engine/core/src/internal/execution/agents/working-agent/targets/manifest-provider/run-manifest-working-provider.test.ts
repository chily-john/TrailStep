import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { TrailStepConfig } from "../../../../../../contracts/agents/agents.types.js";
import { TrailStepFailureError } from "../../../../../../contracts/failures/failures.js";
import type {
  WorkingAgentProcessRequest,
  WorkingAgentProcessResult,
} from "../../../../../../contracts/process/process.types.js";
import type { PlainObject } from "../../../../../../json/json.js";
import type { AgentStepRequestConfig } from "../../../../../authoring/step/step.js";
import { WorkflowCancellationError } from "../../../../cancellation/cancellation.js";
import { isAbortLikeError } from "../../../../failures/report-unexpected-failure.js";
import type { WorkingAgentFiles } from "../../../step-agent-files/step-agent-files.js";
import { isTransientWorkingAgentFailure } from "../../failures/failures.js";
import { spawnManifestPhase } from "./manifest-working-spawn.js";
import { runManifestWorkingProvider } from "./run-manifest-working-provider.js";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

afterEach(() => {
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
});

function stubWindowsPlatform(): void {
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
}

async function writeNpmShim(binDir: string): Promise<void> {
  // The shim's entrypoint must exist: `resolveCliCommandForSpawn` refuses a
  // shim it cannot resolve rather than launching it through `cmd.exe`.
  const entrypoint = join(binDir, "node_modules/fake-pi/dist/cli.js");
  await mkdir(dirname(entrypoint), { recursive: true });
  await writeFile(entrypoint, "// fake pi entrypoint\n", "utf8");
  await writeFile(
    join(binDir, "pi.cmd"),
    [
      "@ECHO off",
      "SETLOCAL",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\fake-pi\\dist\\cli.js" %*',
    ].join("\n"),
    "utf8",
  );
}

function jsonOutputSchema(): AgentStepRequestConfig<PlainObject, { answer: string }>["output"] {
  return {
    validate: (value: unknown): value is { answer: string } =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { answer?: unknown }).answer === "string",
    diagnostics: () => [],
    assert: (value: unknown) => {
      if (
        typeof value !== "object" ||
        value === null ||
        typeof (value as { answer?: unknown }).answer !== "string"
      ) {
        throw new Error("expected { answer: string }");
      }
      return value as { answer: string };
    },
    jsonSchema: {
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"],
      additionalProperties: false,
    },
    captureMode: "json",
  };
}

describe("runManifestWorkingProvider Windows shim resolution", () => {
  it("resolves npm .cmd shims to node before spawning with shell:false", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-manifest-shim-"));
    const binDir = join(dir, "bin");
    await mkdir(binDir, { recursive: true });
    await writeNpmShim(binDir);
    stubWindowsPlatform();

    const stepDir = join(dir, "steps", "0001-review");
    await mkdir(stepDir, { recursive: true });
    const promptFile = join(stepDir, "prompt.md");
    const outputFile = join(stepDir, "output.json");
    await writeFile(promptFile, "Review this.", "utf8");

    const config = {
      providers: {
        pi: {
          source: { type: "local-manifest", path: "pi.json" },
          manifest: {
            schemaVersion: 1,
            id: "pi",
            displayName: "Pi",
            working: {
              supported: true,
              command: "pi",
              args: ["-p", "--mode", "json", "@{{promptFile}}"],
              output: { style: "provider-output-file" },
              followUp: {
                supported: true,
                resumeArgs: ["--resume", "{{sessionId}}"],
                sessionIdFlag: "--session-id",
              },
            },
            interactive: { supported: true, command: "pi" },
            model: { supported: true },
            thinking: { supported: true },
          },
        },
      },
    } as unknown as TrailStepConfig;

    const requests: WorkingAgentProcessRequest[] = [];
    const emittedEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];

    const output = await runManifestWorkingProvider({
      config,
      step: {
        id: "review",
        output: jsonOutputSchema(),
        prompt: "Review this.",
        requirements: { size: "medium" },
      },
      role: { size: "medium" },
      cwd: dir,
      env: { PATH: binDir },
      target: { provider: "pi" },
      files: {
        stepDir,
        promptFile,
        outputFile,
        usageFile: join(stepDir, "usage.json"),
        workFile: join(stepDir, "work.txt"),
        repairPromptFile: join(stepDir, "repair-prompt.md"),
        attemptsFile: join(stepDir, "attempts.json"),
        stderrFile: join(stepDir, "stderr.txt"),
      },
      renderedPrompt: "Review this.",
      timeoutMs: 30_000,
      runner: async (request) => {
        requests.push(request);
        await writeFile(outputFile, JSON.stringify({ answer: "looks good" }), "utf8");
        return { exitCode: 0 };
      },
      emit: async (event) => {
        emittedEvents.push({ type: event.type, payload: event.payload });
      },
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "looks good" });
    expect(requests).toHaveLength(2); // Two phases
    // Shim resolved to the Node entrypoint; shell stays false.
    expect(requests[0]?.command).toBe(process.execPath);
    expect(requests[0]?.args[0]).toBe(join(binDir, "node_modules/fake-pi/dist/cli.js"));
    // Check events emitted
    const eventTypes = emittedEvents.map((e) => e.type);
    expect(eventTypes).toContain("agent.spawned");
    expect(eventTypes).toContain("agent.promptSent");
    expect(eventTypes).toContain("agent.outputReceived");
    expect(eventTypes).toContain("agent.sessionResumed");
    expect(eventTypes).toContain("agent.outputRequested");
  });
});

function twoPhaseManifestConfig(
  working: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  source: Record<string, unknown> = {
    type: "local-manifest",
    path: "worker.trailstep-provider.json",
  },
): TrailStepConfig {
  return {
    providers: {
      worker: {
        source,
        manifest: {
          schemaVersion: 1,
          id: "worker",
          displayName: "Worker",
          working,
          interactive: { supported: false, reason: "No interactive mode" },
          model: { supported: true },
          thinking: { supported: true },
          ...extra,
        },
      },
    },
  } as unknown as TrailStepConfig;
}

async function createTwoPhaseFiles(dir: string): Promise<WorkingAgentFiles> {
  const stepDir = join(dir, "steps", "0001-review");
  await mkdir(stepDir, { recursive: true });
  const promptFile = join(stepDir, "prompt.md");
  await writeFile(promptFile, "Front-loaded prompt.", "utf8");
  return {
    stepDir,
    promptFile,
    outputFile: join(stepDir, "output.json"),
    usageFile: join(stepDir, "usage.json"),
    workFile: join(stepDir, "work.txt"),
    repairPromptFile: join(stepDir, "repair-prompt.md"),
    attemptsFile: join(stepDir, "attempts.json"),
    stderrFile: join(stepDir, "stderr.txt"),
  };
}

function twoPhaseStep(): AgentStepRequestConfig<PlainObject, { answer: string }> {
  return {
    id: "review",
    output: jsonOutputSchema(),
    prompt: "Review this.",
    requirements: { size: "medium" },
  };
}

function envelopeFollowUpWorking(): Record<string, unknown> {
  return {
    supported: true,
    command: "worker",
    args: ["--prompt-file", "{{promptFile}}"],
    output: { style: "stdout-json-envelope", parsing: { resultField: "result" } },
    followUp: {
      supported: true,
      sessionIdFlag: "--session",
      resumeArgs: [
        "--resume",
        "{{sessionId}}",
        "--prompt-file",
        "{{promptFile}}",
        "--output-file",
        "{{outputFile}}",
      ],
    },
  };
}

function outputFileFollowUpWorking(followUp: Record<string, unknown>): Record<string, unknown> {
  return {
    supported: true,
    command: "worker",
    args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
    output: { style: "provider-output-file" },
    followUp,
  };
}

function createMockEmit() {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  return {
    emit: async (event: { type: string; payload: Record<string, unknown> }) => {
      events.push({ type: event.type, payload: event.payload });
    },
    getEvents: () => events,
  };
}

describe("runManifestWorkingProvider two-phase follow-up", () => {
  it("runs Phase 1 and Phase 2, capturing raw work output and the format result", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-two-phase-envelope-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit, getEvents } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Raw work report: reviewed everything." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "formatted" }) }),
        };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "formatted" });
    expect(requests).toHaveLength(2);

    // Phase 1: work-only prompt overwrite, raw work capture, session pinning.
    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(phase1Args).toEqual(["--prompt-file", files.promptFile, "--session", sessionId]);
    expect(requests[0]?.stdio).toBe("pipe");
    expect(requests[0]?.promptFile).toBe(files.promptFile);
    const workPrompt = await readFile(files.promptFile, "utf8");
    expect(workPrompt).toContain("# TrailStep working-agent task");
    expect(workPrompt).toContain("Do the review.");
    await expect(readFile(files.workFile, "utf8")).resolves.toBe(
      "Raw work report: reviewed everything.",
    );

    // Phase 2: pinned resume in the same session, output prompt, final output.
    expect(requests[1]?.args).toEqual([
      "--resume",
      sessionId,
      "--prompt-file",
      files.repairPromptFile,
      "--output-file",
      files.outputFile,
    ]);
    expect(requests[1]?.stdio).toBe("pipe");
    const repairPrompt = await readFile(files.repairPromptFile, "utf8");
    expect(repairPrompt).toContain("# TrailStep format follow-up");
    expect(repairPrompt).toContain('"answer"');

    // Check events
    const events = getEvents();
    const eventTypes = events.map((e) => e.type);
    expect(eventTypes).toContain("agent.spawned");
    expect(eventTypes).toContain("agent.promptSent");
    expect(eventTypes).toContain("agent.outputReceived");
    expect(eventTypes).toContain("agent.sessionResumed");
    expect(eventTypes).toContain("agent.outputRequested");

    const usage = JSON.parse(await readFile(files.usageFile, "utf8")) as Record<string, unknown>;
    expect(usage).toEqual({ sessionId, provider: "worker", phases: 2 });
  });

  it("forwards providerStderrMode into both phase spawn requests", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-two-phase-stderr-mode-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      providerStderrMode: "capture",
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Raw work report." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "formatted" }) }),
        };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "formatted" });
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => request.stderrMode)).toEqual(["capture", "capture"]);
  });

  it("lets the provider write the work file directly for provider-output-file style", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-two-phase-output-file-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(
        outputFileFollowUpWorking({
          supported: true,
          sessionIdFlag: "--session",
          resumeArgs: [
            "--resume",
            "{{sessionId}}",
            "--prompt-file",
            "{{promptFile}}",
            "--output-file",
            "{{outputFile}}",
          ],
        }),
      ),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          await writeFile(request.outputFile, "work via -o", "utf8");
          return { exitCode: 0 };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "via -o final" }), "utf8");
        return { exitCode: 0 };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "via -o final" });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.stdio).toBe("inherit");
    expect(requests[1]?.stdio).toBe("inherit");
    expect(requests[0]?.outputFile).toBe(files.workFile);
    expect(requests[1]?.outputFile).toBe(files.outputFile);
    await expect(readFile(files.workFile, "utf8")).resolves.toBe("work via -o");
  });

  it("retries Phase 2 in the same session when output validation fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-two-phase-no-retry-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(
          outputFileFollowUpWorking({
            supported: true,
            sessionIdFlag: "--session",
            resumeArgs: [
              "--resume",
              "{{sessionId}}",
              "--prompt-file",
              "{{promptFile}}",
              "--output-file",
              "{{outputFile}}",
            ],
          }),
        ),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            await writeFile(request.outputFile, "worker report", "utf8");
            return { exitCode: 0 };
          }
          // Phase 2 writes invalid JSON - each format attempt retries in-session
          await writeFile(request.outputFile, "not json", "utf8");
          return { exitCode: 0 };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    // After MAX_FORMAT_ATTEMPTS format attempts the target is exhausted.
    expect(failure.code).toBe("agent_target_failed");
    // 1 work + 3 format attempts: the worker is never re-run for format failures.
    expect(requests).toHaveLength(4);
  });

  it("throws agent_provider_invalid when followUp.supported has no resumeArgs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-two-phase-no-resume-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(
          outputFileFollowUpWorking({ supported: true, sessionIdFlag: "--session" }),
        ),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          return { exitCode: 0 };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    expect((caught as TrailStepFailureError).failure.code).toBe("agent_provider_invalid");
    expect(requests).toHaveLength(0);
  });

  it("falls back to single-phase when followUp.supported is false", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-two-phase-false-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit, getEvents } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(
        outputFileFollowUpWorking({ supported: false, reason: "no resume support" }),
      ),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "legacy-false" }), "utf8");
        return { exitCode: 0 };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    // Legacy single-phase: front-loaded prompt, one spawn, output.json owned by it.
    expect(output).toEqual({ answer: "legacy-false" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.outputFile).toBe(files.outputFile);
    expect(getEvents().map((e) => e.type)).toEqual([
      "agent.spawned",
      "agent.promptSent",
      "agent.outputReceived",
    ]);
  });
});

function leanManifestConfig(): TrailStepConfig {
  return {
    providers: {
      worker: {
        source: { type: "local-manifest", path: "worker.trailstep-provider.json" },
        manifest: {
          schemaVersion: 1,
          id: "worker",
          displayName: "Worker",
          working: {
            supported: true,
            command: "worker",
            args: [
              "--prompt-file",
              "{{promptFile}}",
              "{{tools}}",
              "{{skills}}",
              "{{mcpArgs}}",
              "{{extensionsArgs}}",
              "{{contextFilesArgs}}",
              "--output-file",
              "{{outputFile}}",
            ],
            output: { style: "provider-output-file" },
            followUp: {
              supported: true,
              sessionIdFlag: "--session",
              resumeArgs: [
                "--resume",
                "{{sessionId}}",
                "--prompt-file",
                "{{promptFile}}",
                "{{tools}}",
                "{{skills}}",
                "{{mcpArgs}}",
                "{{extensionsArgs}}",
                "{{contextFilesArgs}}",
                "--output-file",
                "{{outputFile}}",
              ],
            },
          },
          interactive: { supported: false, reason: "No interactive mode" },
          model: { supported: false },
          thinking: { supported: false },
          hygiene: {
            tools: { flag: "--tools" },
            skills: { flag: "--skill", disableFlag: "--no-skills" },
            mcp: { disableFlag: "--no-mcp" },
            extensions: { disableFlag: "--no-extensions" },
            contextFiles: { disableFlag: "--no-context-files" },
          },
        },
      },
    },
  } as unknown as TrailStepConfig;
}

// Context files are loaded by default, so the lean execution block renders
// the suppression flags for skills, MCP and extensions only.
const LEAN_HYGIENE_ARGS = ["--no-skills", "--no-mcp", "--no-extensions"];

function configWithExecution(execution: {
  readonly settings?: { readonly execution?: unknown };
  readonly workflows?: Record<string, { readonly settings?: { readonly execution?: unknown } }>;
}): TrailStepConfig {
  const base = leanManifestConfig() as unknown as Record<string, unknown>;
  return {
    ...base,
    ...(execution.settings === undefined ? {} : { settings: execution.settings }),
    ...(execution.workflows === undefined ? {} : { workflows: execution.workflows }),
  } as unknown as TrailStepConfig;
}

describe("runManifestWorkingProvider lean execution hygiene", () => {
  async function runLeanPhase(
    dir: string,
    requests: WorkingAgentProcessRequest[],
    step: AgentStepRequestConfig<PlainObject, { answer: string }>,
  ): Promise<{ output: { answer: string }; files: WorkingAgentFiles }> {
    const files = await createTwoPhaseFiles(dir);
    const { emit } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: leanManifestConfig(),
      step,
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the lean work.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          await writeFile(request.outputFile, "lean work report", "utf8");
          return { exitCode: 0 };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "lean" }), "utf8");
        return { exitCode: 0 };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });
    return { output, files };
  }

  it("emits lean hygiene args in both phases when an execution block is present", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-lean-exec-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const { output, files } = await runLeanPhase(dir, requests, {
      ...twoPhaseStep(),
      execution: {},
    });

    expect(output).toEqual({ answer: "lean" });
    expect(requests).toHaveLength(2);

    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(phase1Args).toEqual([
      "--prompt-file",
      files.promptFile,
      ...LEAN_HYGIENE_ARGS,
      "--output-file",
      files.workFile,
      "--session",
      sessionId,
    ]);
    expect(phase1Args).not.toContain("--tools");
    expect(phase1Args).not.toContain("--skill");

    expect(requests[1]?.args).toEqual([
      "--resume",
      sessionId,
      "--prompt-file",
      files.repairPromptFile,
      ...LEAN_HYGIENE_ARGS,
      "--output-file",
      files.outputFile,
    ]);
  });

  it("keeps omitted execution byte-for-byte identical to previous args", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-no-exec-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const { files } = await runLeanPhase(dir, requests, twoPhaseStep());

    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(phase1Args).toEqual([
      "--prompt-file",
      files.promptFile,
      "--output-file",
      files.workFile,
      "--session",
      sessionId,
    ]);
    expect(requests[1]?.args).toEqual([
      "--resume",
      sessionId,
      "--prompt-file",
      files.repairPromptFile,
      "--output-file",
      files.outputFile,
    ]);
  });

  it("fails fast with agent_execution_invalid before spawning when execution is malformed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-bad-exec-"));
    const requests: WorkingAgentProcessRequest[] = [];

    let caught: unknown;
    try {
      await runLeanPhase(dir, requests, {
        ...twoPhaseStep(),
        execution: { mcp: "yes" },
      } as unknown as AgentStepRequestConfig<PlainObject, { answer: string }>);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    expect((caught as TrailStepFailureError).failure.code).toBe("agent_execution_invalid");
    expect(requests).toHaveLength(0);
  });
});

describe("runManifestWorkingProvider config execution knob", () => {
  async function runWithConfig(
    config: TrailStepConfig,
    requests: WorkingAgentProcessRequest[],
  ): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-config-exec-"));
    const files = await createTwoPhaseFiles(dir);
    const { emit } = createMockEmit();

    await runManifestWorkingProvider({
      config,
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the configured work.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          await writeFile(request.outputFile, "configured work report", "utf8");
          return { exitCode: 0 };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "configured" }), "utf8");
        return { exitCode: 0 };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });
  }

  it("applies the global settings.execution block to the provider args", async () => {
    const requests: WorkingAgentProcessRequest[] = [];

    await runWithConfig(
      configWithExecution({ settings: { execution: { contextFiles: true } } }),
      requests,
    );

    const phase1Args = requests[0]?.args ?? [];
    expect(phase1Args).not.toContain("--no-context-files");
    expect(phase1Args).toContain("--no-skills");
    expect(phase1Args).toContain("--no-mcp");
    expect(phase1Args).toContain("--no-extensions");
  });

  it("renders the context file suppression flag for false and project-only", async () => {
    for (const contextFiles of [false, "project-only"] as const) {
      const requests: WorkingAgentProcessRequest[] = [];

      await runWithConfig(
        configWithExecution({ settings: { execution: { contextFiles } } }),
        requests,
      );

      expect(requests[0]?.args ?? []).toContain("--no-context-files");
    }
  });

  it("lets the per-workflow settings.execution block win over the global one", async () => {
    const requests: WorkingAgentProcessRequest[] = [];

    await runWithConfig(
      configWithExecution({
        settings: { execution: { contextFiles: true, skills: ["global-skill"] } },
        workflows: {
          "test-workflow": {
            settings: { execution: { contextFiles: false, skills: ["workflow-skill"] } },
          },
        },
      }),
      requests,
    );

    const phase1Args = requests[0]?.args ?? [];
    // The per-workflow block wins field by field.
    expect(phase1Args).toContain("--no-context-files");
    expect(phase1Args).toContain("--skill");
    expect(phase1Args).toContain("workflow-skill");
    expect(phase1Args).not.toContain("global-skill");
  });

  it("fails fast with a config-scoped diagnostic when a config block is invalid", async () => {
    const requests: WorkingAgentProcessRequest[] = [];

    let caught: unknown;
    try {
      await runWithConfig(
        configWithExecution({ settings: { execution: { contextFiles: "sometimes" } } }),
        requests,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_execution_invalid");
    expect(failure.message).toContain("settings.execution");
    expect(requests).toHaveLength(0);
  });
});

describe("runManifestWorkingProvider transient format spawn retry", () => {
  const fastSpawnRetry = { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 };

  it("retries the format phase in the same session on transient exit codes and succeeds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-transient-retry-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit, getEvents } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      spawnRetry: fastSpawnRetry,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Raw work report: reviewed everything." };
        }
        if (requests.length === 2) {
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "formatted" }) }),
        };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "formatted" });
    // Work once, then two format spawns in the SAME session.
    expect(requests).toHaveLength(3);
    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(requests[1]?.args).toContain(sessionId);
    expect(requests[2]?.args).toContain(sessionId);

    // The transient failure is visible the moment it happens.
    const failed = getEvents().find((event) => event.type === "agent.attemptFailed");
    expect(failed?.payload).toMatchObject({
      phase: "format",
      exitCode: 3221225794,
      transient: true,
      decision: "retryFormat",
    });

    const attempts = JSON.parse(await readFile(files.attemptsFile, "utf8")) as Array<{
      decision: string;
      transient: boolean;
      exitCode: number;
    }>;
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      decision: "retryFormat",
      transient: true,
      exitCode: 3221225794,
    });

    await expect(readFile(files.stderrFile, "utf8")).resolves.toContain("STATUS_DLL_INIT_FAILED");
  });

  it("fails immediately on non-transient format exit codes without retrying", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-real-failure-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        spawnRetry: fastSpawnRetry,
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          return { exitCode: 7, stderr: "real failure" };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    expect((caught as TrailStepFailureError).failure.code).toBe("agent_provider_failed");
    // Work + exactly one format spawn: real failures are not retried.
    expect(requests).toHaveLength(2);
  });

  it("retries a thrown transient format spawn error in the same session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-spawn-retry-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit, getEvents } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      spawnRetry: fastSpawnRetry,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Raw work report: reviewed everything." };
        }
        if (requests.length === 2) {
          const error = new Error("spawn worker EAGAIN") as NodeJS.ErrnoException;
          error.code = "EAGAIN";
          throw error;
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "formatted" }) }),
        };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "formatted" });
    // Work once, then two format spawns in the SAME session.
    expect(requests).toHaveLength(3);
    const sessionId = (requests[0]?.args ?? []).at(-1);
    expect(requests[1]?.args).toContain(sessionId);
    expect(requests[2]?.args).toContain(sessionId);
    const failed = getEvents().find((event) => event.type === "agent.attemptFailed");
    expect(failed?.payload).toMatchObject({
      phase: "format",
      failureCode: "agent_provider_spawn_error",
      transient: true,
      decision: "retryFormat",
    });
  });

  it("stops retrying format spawns when the signal aborts during backoff", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-backoff-cancel-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const controller = new AbortController();
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        signal: controller.signal,
        spawnRetry: { maxAttempts: 3, baseDelayMs: 500, factor: 1, maxDelayMs: 500 },
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          setTimeout(() => controller.abort(), 10);
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).not.toBeInstanceOf(TrailStepFailureError);
    expect(isAbortLikeError(caught)).toBe(true);
    expect((caught as Error).name).toBe("AbortError");
    expect(requests).toHaveLength(2);
  });

  it("stops retrying a thrown transient format spawn when the signal aborts during backoff", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-thrown-backoff-cancel-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const controller = new AbortController();
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        signal: controller.signal,
        spawnRetry: { maxAttempts: 3, baseDelayMs: 500, factor: 1, maxDelayMs: 500 },
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          setTimeout(() => controller.abort(), 10);
          const error = new Error("spawn worker EAGAIN") as NodeJS.ErrnoException;
          error.code = "EAGAIN";
          throw error;
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(isAbortLikeError(caught)).toBe(true);
    expect((caught as Error).name).toBe("AbortError");
    expect(requests).toHaveLength(2);
    expect(requests.filter((request) => request.outputFile.endsWith("work.txt"))).toHaveLength(1);
  });

  it("exhausts transient retries and fails with the recorded attempt trail", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-transient-exhausted-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        spawnRetry: { maxAttempts: 2, baseDelayMs: 0, factor: 1, maxDelayMs: 0 },
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    expect((caught as TrailStepFailureError).failure.code).toBe("agent_provider_failed");
    expect(requests).toHaveLength(3); // work + 2 format spawns

    const attempts = JSON.parse(await readFile(files.attemptsFile, "utf8")) as Array<{
      decision: string;
    }>;
    expect(attempts.map((attempt) => attempt.decision)).toEqual(["retryFormat", "fail"]);
  });
});

describe("runManifestWorkingProvider provider rate limits", () => {
  const fastSpawnRetry = { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 };
  const rateLimitDetail =
    '429: {"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}';

  function rateLimitedTranscript(): string {
    return JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: rateLimitDetail,
      },
    });
  }

  function formattedEnvelope(answer: string): string {
    return JSON.stringify({ result: JSON.stringify({ answer }) });
  }

  it("retries a rate-limited format phase in the same session and succeeds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-rate-limit-retry-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit, getEvents } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      spawnRetry: fastSpawnRetry,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Raw work report: reviewed everything." };
        }
        if (requests.length === 2) {
          return { exitCode: 0, stdout: rateLimitedTranscript() };
        }
        return { exitCode: 0, stdout: formattedEnvelope("formatted") };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "formatted" });
    // Work once, then three format spawns in the SAME session: one rate limit
    // retry that is not counted as a validation attempt, then success.
    expect(requests).toHaveLength(3);
    const sessionId = requests[0]?.args.at(-1);
    expect(requests[1]?.args).toContain(sessionId);
    expect(requests[2]?.args).toContain(sessionId);

    const failed = getEvents().find((event) => event.type === "agent.attemptFailed");
    expect(failed?.payload).toMatchObject({
      phase: "format",
      attempt: 1,
      spawnTry: 1,
      rateLimited: true,
      transient: true,
      decision: "retryFormat",
    });
    expect(String(failed?.payload.message)).toContain("rate limited by the provider");
    expect(String(failed?.payload.message)).not.toContain("output validation");

    const attempts = JSON.parse(await readFile(files.attemptsFile, "utf8")) as Array<{
      decision: string;
      transient: boolean;
      rateLimited?: boolean;
    }>;
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      decision: "retryFormat",
      transient: true,
      rateLimited: true,
    });

    // The repair prompt was never rewritten as a validation failure: a rate
    // limit retries the send, it does not claim the model produced a bad shape.
    const repairPrompt = await readFile(files.repairPromptFile, "utf8");
    expect(repairPrompt).toContain("Reformat your last answer");
    expect(repairPrompt).not.toContain("failed validation");
    expect(getEvents().filter((event) => event.type === "agent.spawned")).toHaveLength(3);
    const formatSpawns = getEvents()
      .filter((event) => event.type === "agent.spawned")
      .map((event) => (event.payload.provenance as { formatSpawnTry?: number }).formatSpawnTry);
    expect(formatSpawns).toEqual([undefined, 1, 2]);
  });

  it("stops retrying a rate-limited format phase when the signal aborts during backoff", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-rate-limit-cancel-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const controller = new AbortController();
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        signal: controller.signal,
        spawnRetry: { maxAttempts: 3, baseDelayMs: 500, factor: 1, maxDelayMs: 500 },
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          setTimeout(() => controller.abort(), 10);
          return { exitCode: 0, stdout: rateLimitedTranscript() };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(isAbortLikeError(caught)).toBe(true);
    expect((caught as Error).name).toBe("AbortError");
    expect(requests).toHaveLength(2);
    expect(requests.filter((request) => request.outputFile.endsWith("work.txt"))).toHaveLength(1);
  });

  it("treats a rate-limited work phase as transient and never spends format attempts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-work-rate-limit-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        spawnRetry: fastSpawnRetry,
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          return { exitCode: 0, stdout: rateLimitedTranscript() };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_provider_failed");
    expect(failure.message).toContain("rate limited by the provider");
    expect(failure.message).not.toContain("output validation");
    expect(failure.details).toMatchObject({ phase: "work", rateLimited: true });
    // Only the work phase ran; the format budget was not touched.
    expect(requests).toHaveLength(1);
  });

  it("fails clearly when the format phase stays rate limited after the retry budget", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-format-rate-limit-exhausted-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    let caught: unknown;
    try {
      await runManifestWorkingProvider({
        config: twoPhaseManifestConfig(envelopeFollowUpWorking()),
        step: twoPhaseStep(),
        role: { size: "medium" },
        cwd: dir,
        target: { provider: "worker" },
        files,
        renderedPrompt: "Do the review.",
        timeoutMs: 30_000,
        spawnRetry: { maxAttempts: 2, baseDelayMs: 0, factor: 1, maxDelayMs: 0 },
        runner: async (request): Promise<WorkingAgentProcessResult> => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          return { exitCode: 0, stdout: rateLimitedTranscript() };
        },
        emit,
        runId: "test-run",
        workflowId: "test-workflow",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_provider_failed");
    expect(failure.message).toContain("rate limited by the provider");
    expect(failure.message).toContain("after 2 attempt(s)");
    expect(failure.details).toMatchObject({ phase: "format", rateLimited: true, attempts: 2 });
    // Work + two format spawns (first attempt, one bounded rate-limit retry).
    expect(requests).toHaveLength(3);
  });
});

/**
 * The classified failure shapes of one spawn (PB5). The spawn primitive is the
 * agent-process family's spawn outcome now; a caller must still see the same
 * `agent_provider_timeout` / `agent_provider_spawn_error` shapes it saw before.
 */
describe("runManifestWorkingProvider manifest cwd and env.values", () => {
  const providerCwdRelative = "./provider-root";
  const manifestEnv = {
    values: { MANIFEST_FLAG: "from-manifest", OVERRIDE_FLAG: "from-manifest" },
  };
  const legacySource = { type: "legacy-custom-provider" };

  it("applies manifest cwd and env.values for a migrated legacy provider in the single-phase path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-manifest-cwd-env-single-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(
        {
          supported: true,
          command: "worker",
          args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
          output: { style: "provider-output-file" },
        },
        { cwd: providerCwdRelative, env: manifestEnv },
        legacySource,
      ),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      env: { INHERITED_FLAG: "from-env", OVERRIDE_FLAG: "from-env" },
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the work.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "single" }), "utf8");
        return { exitCode: 0 };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "single" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.cwd).toBe(join(dir, "provider-root"));
    expect(requests[0]?.env).toEqual({
      INHERITED_FLAG: "from-env",
      OVERRIDE_FLAG: "from-manifest",
      MANIFEST_FLAG: "from-manifest",
    });
  });

  it("applies manifest cwd and env.values in both two-phase working spawns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-manifest-cwd-env-two-phase-"));
    const files = await createTwoPhaseFiles(dir);
    const requests: WorkingAgentProcessRequest[] = [];
    const { emit } = createMockEmit();

    const output = await runManifestWorkingProvider({
      config: twoPhaseManifestConfig(
        envelopeFollowUpWorking(),
        { cwd: providerCwdRelative, env: manifestEnv },
        legacySource,
      ),
      step: twoPhaseStep(),
      role: { size: "medium" },
      cwd: dir,
      env: { INHERITED_FLAG: "from-env", OVERRIDE_FLAG: "from-env" },
      target: { provider: "worker" },
      files,
      renderedPrompt: "Do the review.",
      timeoutMs: 30_000,
      runner: async (request): Promise<WorkingAgentProcessResult> => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Raw work report." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "two-phase" }) }),
        };
      },
      emit,
      runId: "test-run",
      workflowId: "test-workflow",
    });

    expect(output).toEqual({ answer: "two-phase" });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.cwd).toBe(join(dir, "provider-root"));
      expect(request.env).toEqual({
        INHERITED_FLAG: "from-env",
        OVERRIDE_FLAG: "from-manifest",
        MANIFEST_FLAG: "from-manifest",
      });
    }
  });
});

describe("spawnManifestPhase failure shapes", () => {
  const base = {
    phase: "work" as const,
    stepId: "step-1",
    provider: "worker",
    command: process.execPath,
    cwd: process.cwd(),
    promptFile: "unused-prompt.md",
    outputFile: "unused-output.json",
    stdio: "pipe" as const,
  };

  it("forwards the caller's abort reason to the phase spawn signal", async () => {
    const caller = new AbortController();
    const cancellation = new WorkflowCancellationError({
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "branch_failure",
      source: "branch:owner",
    });
    let observedReason: unknown;
    let caught: unknown;
    try {
      await spawnManifestPhase({
        ...base,
        args: ["--unused"],
        signal: caller.signal,
        runner: (request) =>
          new Promise<WorkingAgentProcessResult>((_resolve, reject) => {
            const abort = (): void => {
              observedReason = request.signal?.reason;
              reject(request.signal?.reason);
            };
            if (request.signal?.aborted === true) {
              abort();
              return;
            }
            request.signal?.addEventListener("abort", abort, { once: true });
            caller.abort(cancellation);
          }),
      });
    } catch (error) {
      caught = error;
    }

    expect(observedReason).toBe(cancellation);
    expect(caught).toBe(cancellation);
  });

  it("reports a timeout as agent_provider_timeout with phase, target and budget", async () => {
    let caught: unknown;
    try {
      await spawnManifestPhase({
        ...base,
        args: ["-e", "setInterval(() => {}, 1000)"],
        timeoutMs: 20,
        runner: (request) =>
          new Promise<WorkingAgentProcessResult>((_resolve, reject) => {
            request.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          }),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_provider_timeout");
    expect(failure.message).toBe(
      "Working agent step step-1 target 'worker' timed out after 20ms in work phase.",
    );
    expect(failure.details).toEqual({ phase: "work", target: "worker", timeoutMs: 20 });
  });

  it("reports an unusable command as agent_provider_spawn_error carrying the cause", async () => {
    let caught: unknown;
    try {
      await spawnManifestPhase({
        ...base,
        args: [],
        runner: async () => {
          const error = new Error("spawn /nonexistent ENOENT") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_provider_spawn_error");
    expect(failure.message).toBe("Working agent step step-1 could not start target 'worker'.");
    expect(failure.details).toEqual({
      cause: expect.stringContaining("ENOENT"),
      phase: "work",
      spawnErrorCode: "ENOENT",
      target: "worker",
    });
    expect(isTransientWorkingAgentFailure(caught)).toBe(false);
  });

  it("classifies a resource-exhausted spawn error from the real producer shape as transient", async () => {
    let caught: unknown;
    try {
      await spawnManifestPhase({
        ...base,
        args: [],
        runner: async () => {
          const error = new Error("spawn worker EAGAIN") as NodeJS.ErrnoException;
          error.code = "EAGAIN";
          throw error;
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_provider_spawn_error");
    expect(failure.details).toEqual({
      cause: "spawn worker EAGAIN",
      phase: "work",
      spawnErrorCode: "EAGAIN",
      target: "worker",
    });
    expect(isTransientWorkingAgentFailure(caught)).toBe(true);
  });
});
