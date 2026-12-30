import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Document, done, jsonSchema, step, type Workflow } from "../../../../api/authoring.js";
import { TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import { trailstepScratchInstruction } from "../../../../contracts/trailstep/trailstep.js";
import {
  parseTrailStepConfig,
  parseTrailStepProviderManifest,
  runWorkflow,
  type TrailStepAgentTarget,
  type TrailStepProviderManifest,
  type WorkingAgentProcessRequest,
  type WorkingAgentProcessRunner,
} from "../../../../index.js";
import { createRunDirectory } from "../../../run-store/artifacts/artifacts.js";
import {
  createRunContext,
  runContextStorage,
  withStepContext,
} from "../../../run-store/run-context/run-context.js";
import { writeCancellationMarker } from "../../cancellation/cancellation.js";
import { isAbortLikeError } from "../../failures/report-unexpected-failure.js";
import { readWorkingAgentOutput } from "../step-agent-output/step-agent-output.js";
import { buildWorkingAgentPrompt } from "./prompts/build-working-agent-prompt.js";
import { runWorkingAgentCommand } from "./run-working-agent-command.js";

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

beforeEach(() => {
  // Working-agent dispatch tests assert raw provider commands via injected
  // runners. Pin the platform so Windows CLI-shim resolution does not rewrite
  // commands based on the host machine's PATH (covered separately in
  // resolve-cli-command and run-manifest-working-provider tests).
  Object.defineProperty(process, "platform", { value: "linux", configurable: true });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalPlatformDescriptor !== undefined) {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);
  }
});

describe("runWorkingAgentCommand", () => {
  it("writes repeated working-agent outputs to distinct ordered step directories", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-ordered-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-ordered-artifacts-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "prepare" }).do(() =>
          step({ id: "review" })
            .prompt(({ input }) => `First review for ${input.task}.`, {
              output: { answer: "string" },
              agent: "reviewer",
            })
            .do((first) =>
              step({ id: "record" }).do(() =>
                step({ id: "review" })
                  .prompt("Second review.", {
                    output: { answer: "string" },
                    agent: "reviewer",
                  })
                  .do((second) => done({ answer: `${first.answer}/${second.answer}` }))({}),
              )(first),
            )({ task: input.task }),
        )(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "repeat" },
      runName: "working-agent-ordered-artifacts-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(
          request.outputFile,
          JSON.stringify({
            answer: request.outputFile.includes("0002-review") ? "first" : "second",
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const firstOutputFile = join(result.runDir, "steps", "0002-review", "output.json");
    const secondOutputFile = join(result.runDir, "steps", "0004-review", "output.json");
    expect(requests.map((request) => request.outputFile)).toEqual([
      firstOutputFile,
      secondOutputFile,
    ]);
    expect(firstOutputFile).not.toBe(secondOutputFile);
    await expect(readFile(firstOutputFile, "utf8")).resolves.toContain("first");
    await expect(readFile(secondOutputFile, "utf8")).resolves.toContain("second");
    await expect(readdir(join(result.runDir, "steps"))).resolves.toEqual([
      "0002-review",
      "0004-review",
    ]);
    await expect(
      readFile(join(result.runDir, "steps", "0002-review", "prompt.md"), "utf8"),
    ).resolves.toContain(firstOutputFile);
    expect(
      result.events.filter((event) => event.type === "step.started").map((event) => event.stepId),
    ).toEqual(["prepare", "review", "record", "review"]);
  });

  it("propagates providerStderrMode to the working-agent process request", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-stderr-mode-"));

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-stderr-mode-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const runWithMode = async (providerStderrMode?: "mirror" | "capture") => {
      const requests: WorkingAgentProcessRequest[] = [];
      const result = await runWorkflow({
        workflow,
        input: { task: "stderr-mode" },
        runName: `working-agent-stderr-${providerStderrMode ?? "default"}`,
        cwd,
        ...(providerStderrMode === undefined ? {} : { providerStderrMode }),
        trailstepConfig: parseTrailStepConfig({
          version: 1,
          customProviders: { worker: { binary: "worker-agent" } },
          agents: { medium: [{ provider: "worker" }] },
        }),
        workingAgentProcessRunner: async (request) => {
          requests.push(request);
          await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
          return { exitCode: 0 };
        },
      });
      expect(result.status).toBe("success");
      return requests;
    };

    expect((await runWithMode("capture"))[0]?.stderrMode).toBe("capture");
    expect((await runWithMode("mirror"))[0]?.stderrMode).toBe("mirror");
    expect((await runWithMode(undefined))[0]?.stderrMode).toBe("mirror");
  });

  it("falls back to the next working target and reports exhausted attempts when all targets fail", async () => {
    expect(runWorkingAgentCommand).toBeTypeOf("function");

    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-exhausted-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-exhausted-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({
          id: "review",
        })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "fallback" },
      runName: "working-agent-exhausted-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          first: { binary: "first-agent" },
          second: { binary: "second-agent" },
        },
        agents: {
          medium: [
            { provider: "first", model: "first-model" },
            { provider: "second", model: "second-model" },
          ],
        },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (request.model === "second-model") {
          await writeFile(request.outputFile, JSON.stringify({ wrong: "shape" }), "utf8");
          return { exitCode: 0 };
        }
        return { exitCode: 7 };
      },
    });

    expect(requests.map((request) => request.model)).toEqual(["first-model", "second-model"]);
    for (const request of requests) {
      expect(request.cwd).toBe(cwd);
      expect(request.cwd).not.toBe(result.runDir);
    }
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected all working targets to fail");
    }
    expect(result.failure.code).toBe("agent_target_exhausted");
    expect(result.failure.details).toMatchObject({
      roleName: "reviewer",
      attempts: [
        { target: "first", model: "first-model", code: "agent_provider_failed" },
        { target: "second", model: "second-model", code: "validation_failed" },
      ],
    });
  });

  it("emits one compact step.progress note per selected target before running", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-progress-"));

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-progress-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({
          id: "review",
        })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "progress" },
      runName: "working-agent-progress-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          first: { binary: "first-agent" },
          second: { binary: "second-agent" },
        },
        agents: {
          medium: [{ provider: "first" }, { provider: "second", model: "second-model" }],
        },
      }),
      workingAgentProcessRunner: async (request) => {
        if (request.command === "first-agent") {
          return { exitCode: 7 };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(
      result.events
        .filter((event) => event.type === "step.progress")
        .map((event) => event.payload.message),
    ).toEqual(["agent reviewer via first", "agent reviewer via second second-model"]);
  });

  it("emits agent heartbeat step.progress events while the agent step is in flight and stops on settle", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-heartbeat-"));
    vi.useFakeTimers();

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-heartbeat-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    let releaseRunner!: () => void;
    const runnerGate = new Promise<void>((resolve) => {
      releaseRunner = resolve;
    });
    let runnerStarted!: () => void;
    const runnerStartedGate = new Promise<void>((resolve) => {
      runnerStarted = resolve;
    });

    const runPromise = runWorkflow({
      workflow,
      input: { task: "heartbeat" },
      runName: "working-agent-heartbeat-run",
      cwd,
      env: { TRAILSTEP_AGENT_HEARTBEAT_INTERVAL_MS: "10" },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        runnerStarted();
        await runnerGate;
        await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    await runnerStartedGate;
    await vi.advanceTimersByTimeAsync(10);
    releaseRunner();
    const result = await runPromise;

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const heartbeats = () =>
      result.events.filter(
        (event) =>
          event.type === "step.progress" &&
          (event.payload.data as { heartbeat?: boolean } | undefined)?.heartbeat === true,
      );

    expect(heartbeats()).toHaveLength(1);
    expect(heartbeats()[0]?.payload.message).toBe("Agent step review still running (elapsed 10)");

    // The heartbeat timer is cleared when the agent step settles, so no
    // further heartbeats fire after completion.
    await vi.advanceTimersByTimeAsync(100);
    expect(heartbeats()).toHaveLength(1);
  });

  it("preserves provider failure details in exhausted target attempts", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-details-"));

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-details-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "spawn failure" },
      runName: "working-agent-details-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {},
        providers: {
          pi: {
            source: { type: "local-manifest", path: "./pi.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "pi",
              displayName: "Pi",
              working: {
                supported: true,
                command: "pi",
                args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
                followUp: {
                  supported: true,
                  resumeArgs: [
                    "--resume",
                    "{{sessionId}}",
                    "--prompt-file",
                    "{{promptFile}}",
                    "--output-file",
                    "{{outputFile}}",
                  ],
                  sessionIdFlag: "--session-id",
                },
              },
              interactive: { supported: false },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "pi" }] },
      }),
      workingAgentProcessRunner: async () => {
        throw new Error("spawn ENAMETOOLONG");
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected the provider target to fail");
    }
    expect(result.failure.code).toBe("agent_target_exhausted");
    expect(result.failure.details).toMatchObject({
      attempts: [
        {
          target: "pi",
          code: "agent_provider_spawn_error",
          details: { cause: "spawn ENAMETOOLONG" },
        },
      ],
    });
  });

  it("runs a manifest-only working provider with rendered args and reads the provider output file", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-manifest-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-manifest-provider-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "manifest dispatch" },
      runName: "working-agent-manifest-provider-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          "echo-agent": {
            source: { type: "local-manifest", path: "./echo-agent.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "echo-agent",
              displayName: "Echo Agent",
              working: {
                supported: true,
                command: "echo-agent",
                args: [
                  "--prompt-file",
                  "{{promptFile}}",
                  "--output-file",
                  "{{outputFile}}",
                  "--model",
                  "{{model}}",
                  "--thinking",
                  "{{thinking}}",
                ],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
                followUp: {
                  supported: true,
                  resumeArgs: [
                    "--resume",
                    "{{sessionId}}",
                    "--prompt-file",
                    "{{promptFile}}",
                    "--output-file",
                    "{{outputFile}}",
                  ],
                  sessionIdFlag: "--session-id",
                },
              },
              interactive: { supported: false, reason: "No interactive mode" },
              model: { supported: true },
              thinking: { supported: true, levels: ["high"] },
            },
          },
        },
        agents: { medium: [{ provider: "echo-agent", model: "tiny", thinking: "high" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "from manifest" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ answer: "from manifest" });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      command: "echo-agent",
      cwd,
      shell: false,
      stdio: "inherit",
      model: "tiny",
    });
    expect(requests[0]?.args).toEqual([
      "--prompt-file",
      requests[0]?.promptFile,
      "--output-file",
      requests[0]?.outputFile,
      "--model",
      "tiny",
      "--thinking",
      "high",
      "--session-id",
      expect.any(String),
    ]);
    expect(requests[0]?.promptFile).toContain(join("steps", "0001-review", "prompt.md"));
    expect(requests[0]?.outputFile).toContain(join("steps", "0001-review", "work.txt"));
  });

  it("runs stdout-envelope manifest providers without dropping parsed invocation fields", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-manifest-envelope-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-manifest-provider-envelope-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "manifest envelope" },
      runName: "working-agent-manifest-provider-envelope-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          claude: {
            source: { type: "local-package", packageName: "@trailstep/provider-claude", spec: "." },
            manifest: {
              schemaVersion: 1,
              id: "claude",
              displayName: "Claude",
              working: {
                supported: true,
                command: "claude",
                prompt: { kind: "prompt-file", reference: "at-prefixed-argument" },
                output: {
                  style: "stdout-json-envelope",
                  parsing: { resultField: "result" },
                },
              },
              interactive: {
                supported: true,
                command: "claude",
                requiresSystemPromptFile: true,
                systemPromptFileFlag: "--append-system-prompt-file",
              },
              model: { supported: true, flag: "--model" },
              thinking: { supported: true, flag: "--effort", levels: ["high"] },
            },
          },
        },
        agents: { medium: [{ provider: "claude", model: "sonnet", thinking: "high" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "from stdout envelope" }) }),
        };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ answer: "from stdout envelope" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ command: "claude", cwd, stdio: "pipe", model: "sonnet" });
    expect(requests[0]?.args).toEqual([
      "--model",
      "sonnet",
      "--effort",
      "high",
      `@${requests[0]?.promptFile}`,
    ]);
  });

  it("dispatches a config.providers registration even when legacy customProviders are also present", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-config-pi-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-config-pi-provider-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "config provider" },
      runName: "working-agent-config-pi-provider-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { legacy: { binary: "should-not-run" } },
        providers: {
          pi: {
            source: {
              type: "npm",
              packageName: "@trailstep/provider-pi",
              spec: "@trailstep/provider-pi",
              resolvedVersion: "0.1.0",
            },
            manifest: {
              schemaVersion: 1,
              id: "pi",
              displayName: "Pi",
              working: {
                supported: true,
                command: "project-pi",
                args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: { supported: true, command: "pi" },
              model: { supported: true },
              thinking: { supported: true, levels: ["low", "medium", "high", "xhigh", "max"] },
            },
          },
        },
        agents: { medium: [{ provider: "pi" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(
          request.outputFile,
          JSON.stringify({ answer: "from config provider" }),
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ answer: "from config provider" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ command: "project-pi", cwd });
  });

  it("uses package-backed output hooks to transform stdout into the step output for working-agent runs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-package-hooks-"));

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-package-hooks-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "package hook parsing" },
      runName: "working-agent-package-hooks-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {},
        providers: {
          "hook-agent": {
            source: {
              type: "local-package",
              packageName: "@example/hook-agent",
              spec: "./providers/hook-agent",
              resolvedVersion: "1.2.3",
            },
            manifest: {
              schemaVersion: 1,
              id: "hook-agent",
              displayName: "Hook Agent",
              working: {
                supported: true,
                command: "hook-agent",
                args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: { supported: false, reason: "Working-agent only." },
              model: { supported: false },
              thinking: { supported: false },
              hooks: {
                extractOutput: { supported: true, source: "package" },
              },
            },
          },
        },
        agents: { medium: [{ provider: "hook-agent" }] },
      }),
      workingAgentProcessRunner: async () => ({
        exitCode: 0,
        stdout: 'FINAL ANSWER: {"answer":"parsed from stdout hook"}',
      }),
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ answer: "parsed from stdout hook" });
  });

  it("runs custom working conditional args without empty model or thinking overrides", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-conditional-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-conditional-args-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do(done)(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "provider defaults" },
      runName: "working-agent-conditional-args-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          worker: {
            binary: "worker-agent",
            args: [
              "--prompt-file",
              "{{promptFile}}",
              "--output-file",
              "{{outputFile}}",
              "{{#model}}",
              "--model",
              "{{model}}",
              "{{/model}}",
              "{{#thinking}}",
              "--thinking",
              "{{thinking}}",
              "{{/thinking}}",
            ],
          },
        },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "provider default" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(requests[0]?.args).toEqual([
      "--prompt-file",
      requests[0]?.promptFile,
      "--output-file",
      requests[0]?.outputFile,
    ]);
    expect(requests[0]?.args).not.toContain("--model");
    expect(requests[0]?.args).not.toContain("");
    expect(requests[0]?.args).not.toContain("--thinking");
  });

  it("does not pass an empty model override to manifest provider invocation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-empty-model-"));
    let receivedRequest: WorkingAgentProcessRequest | undefined;

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-empty-model-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "provider default" },
      runName: "working-agent-empty-model-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {},
        providers: {
          claude: {
            source: { type: "local-manifest", path: "./claude.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "claude",
              displayName: "Claude",
              working: {
                supported: true,
                command: "claude",
                args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: { supported: false },
              model: { supported: true },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "claude", model: "" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        receivedRequest = request;
        await writeFile(request.outputFile, JSON.stringify({ answer: "provider default" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    if (receivedRequest === undefined) {
      throw new Error("Expected manifest provider to receive a working request.");
    }
    expect("model" in receivedRequest).toBe(false);
  });

  it("runs the official Claude provider package manifest through config parsing and stdout-envelope dispatch", async () => {
    const provider = await loadOfficialProviderPackage("claude");
    expect(provider.hooks).toMatchObject({
      repairOutput: { supported: true, source: "package" },
    });

    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-official-claude-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const result = await runOfficialProviderWorkflow({
      cwd,
      provider,
      target: { provider: "claude", model: "sonnet", thinking: "high" },
      runner: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Claude did the work." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "claude ok" }) }),
        };
      },
    });

    expect(result.output).toEqual({ answer: "claude ok" });
    // Two-phase follow-up: work phase + format phase in one pinned session.
    expect(requests).toHaveLength(2);
    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(requests[0]).toMatchObject({ command: "claude", cwd, stdio: "pipe", model: "sonnet" });
    expect(phase1Args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      "sonnet",
      "--effort",
      "high",
      `@${requests[0]?.promptFile}`,
      "--session-id",
      sessionId,
    ]);
    expect(requests[1]?.args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      "sonnet",
      "--effort",
      "high",
      "--resume",
      sessionId,
      `@${requests[1]?.promptFile}`,
    ]);
    expect(requests[1]?.promptFile).toContain("repair-prompt.md");
  });

  it("runs the official Gemini provider package manifest through config parsing and stdout-envelope dispatch", async () => {
    const provider = await loadOfficialProviderPackage("gemini");
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-official-gemini-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const result = await runOfficialProviderWorkflow({
      cwd,
      provider,
      target: { provider: "gemini", model: "gemini-2.5-pro" },
      runner: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Gemini did the work." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ response: JSON.stringify({ answer: "gemini ok" }) }),
        };
      },
    });

    expect(result.output).toEqual({ answer: "gemini ok" });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      command: "gemini",
      cwd,
      stdio: "pipe",
      model: "gemini-2.5-pro",
    });
    // Phase 1 pins the session through --session-id (gemini adopts an unknown
    // id as the new session's id), and Phase 2 resumes that same id.
    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(phase1Args).toEqual([
      "-p",
      `@${requests[0]?.promptFile}`,
      "--output-format",
      "json",
      "-m",
      "gemini-2.5-pro",
      "--session-id",
      sessionId,
    ]);
    expect(requests[1]?.args).toEqual([
      "-p",
      `@${requests[1]?.promptFile}`,
      "--output-format",
      "json",
      "-m",
      "gemini-2.5-pro",
      "--resume",
      sessionId,
    ]);
  });

  it("runs the official Codex provider package manifest in a single phase with exec, -o, model, and thinking flags", async () => {
    const provider = await loadOfficialProviderPackage("codex");
    expect(provider.manifest.thinking.levels).toEqual(["low", "medium", "high", "xhigh"]);
    expect(provider.manifest.thinking.levels).not.toContain("max");
    expect(provider.manifest.working.followUp).toMatchObject({ supported: false });

    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-official-codex-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const result = await runOfficialProviderWorkflow({
      cwd,
      provider,
      target: { provider: "codex", model: "gpt-5", thinking: "xhigh" },
      runner: async (request) => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "codex ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.output).toEqual({ answer: "codex ok" });
    // codex exec cannot pin a new session id, so followUp is unsupported and
    // the legacy single phase owns output.json directly (no resume spawn).
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ command: "codex", cwd, stdio: "inherit", model: "gpt-5" });
    expect(requests[0]?.args).toEqual([
      "exec",
      "-o",
      requests[0]?.outputFile,
      "-m",
      "gpt-5",
      "-c",
      "model_reasoning_effort=xhigh",
      `@${requests[0]?.promptFile}`,
    ]);
    expect(requests[0]?.args).not.toContain("--output-file");
    expect(requests[0]?.args).not.toContain("resume");
    expect(requests[0]?.outputFile).toContain("output.json");
  });

  it("runs the official Pi provider package manifest with -p, JSON mode, and model/thinking overrides", async () => {
    const provider = await loadOfficialProviderPackage("pi");
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-official-pi-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const result = await runOfficialProviderWorkflow({
      cwd,
      provider,
      target: { provider: "pi", model: "google/gemini-2.5-pro", thinking: "max" },
      runner: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: "Pi did the work." };
        }
        return {
          exitCode: 0,
          stdout: [
            JSON.stringify({ type: "agent_start" }),
            JSON.stringify({
              type: "turn_end",
              message: {
                role: "assistant",
                content: [{ type: "text", text: JSON.stringify({ answer: "pi ok" }) }],
              },
            }),
            JSON.stringify({ type: "agent_settled" }),
          ].join("\n"),
        };
      },
    });

    expect(result.output).toEqual({ answer: "pi ok" });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      command: "pi",
      cwd,
      stdio: "pipe",
      model: "google/gemini-2.5-pro",
    });
    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(phase1Args).toEqual([
      "-p",
      "--mode",
      "json",
      "--model",
      "google/gemini-2.5-pro",
      "--thinking",
      "max",
      `@${requests[0]?.promptFile}`,
      "--session-id",
      sessionId,
    ]);
    expect(requests[1]?.args).toEqual([
      "-p",
      "--mode",
      "json",
      "--model",
      "google/gemini-2.5-pro",
      "--thinking",
      "max",
      "--session",
      sessionId,
      `@${requests[1]?.promptFile}`,
    ]);
  });
});

describe("raw-text capture mode", () => {
  describe("buildWorkingAgentPrompt", () => {
    it("swaps in document-writing instructions when captureMode is raw-text", () => {
      const prompt = buildWorkingAgentPrompt({
        prompt: "Write the changelog.",
        outputFile: "/run/steps/0001-doc/output.json",
        outputSchema: { type: "string" },
        captureMode: "raw-text",
      });

      expect(prompt).toContain("write the document content to the output file");
      expect(prompt).toContain("no JSON wrapper");
      expect(prompt).toContain("/run/steps/0001-doc/output.json");
      expect(prompt).toContain("Write the changelog.");
      expect(prompt).not.toContain("JSON object");
      expect(prompt).not.toContain("```json");
    });

    it("includes the normative scratch instruction in raw-text and JSON prompts", () => {
      const tmpDir = "/project/.trailstep/tmp/prompt-run";
      const raw = buildWorkingAgentPrompt({
        prompt: "Write the changelog.",
        outputFile: "/run/steps/0001-doc/output.json",
        outputSchema: { type: "string" },
        captureMode: "raw-text",
        tmpDir,
      });
      const json = buildWorkingAgentPrompt({
        prompt: "Summarize the PR.",
        outputFile: "/run/steps/0001-review/output.json",
        outputSchema: { type: "object" },
        tmpDir,
      });

      expect(raw).toContain(trailstepScratchInstruction(tmpDir));
      expect(json).toContain(trailstepScratchInstruction(tmpDir));
      expect(raw.split(trailstepScratchInstruction(tmpDir))).toHaveLength(2);
    });

    it("keeps the JSON-object instructions completely unchanged when captureMode is absent (regression)", () => {
      const prompt = buildWorkingAgentPrompt({
        prompt: "Summarize the PR.",
        outputFile: "/run/steps/0001-review/output.json",
        outputSchema: { type: "object", properties: { summary: { type: "string" } } },
      });

      expect(prompt).toContain("write exactly one JSON object");
      expect(prompt).toContain('"summary"');
      expect(prompt).toContain("Summarize the PR.");
      expect(prompt).not.toContain("document content");
    });
  });

  describe("readWorkingAgentOutput", () => {
    it("writes a document artifact under the current step's directory and returns an asserted Document, skipping JSON.parse", async () => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-rawtext-"));
      const { runId, runDir } = await createRunDirectory({ cwd, runName: "write-doc-run" });
      const runContext = createRunContext({ runId, runName: "write-doc-run", runDir });
      const stepDir = join(runDir, "steps", "0001-write-doc");
      const outputFile = join(cwd, "output.json");
      await writeFile(outputFile, "# Not JSON\n\nJust markdown prose.", "utf8");

      const doc = await runContextStorage.run(runContext, () =>
        withStepContext("write-doc", stepDir, () =>
          readWorkingAgentOutput({
            stepId: "write-doc",
            outputFile,
            step: {
              id: "write-doc",
              output: Document,
              prompt: "unused",
              requirements: { size: "default" },
            },
          }),
        ),
      );

      expect(doc).toBeInstanceOf(Document);
      expect(doc).toMatchObject({
        content: "# Not JSON\n\nJust markdown prose.",
        path: join(stepDir, "document-1.md"),
      });
      await expect(readFile(join(stepDir, "document-1.md"), "utf8")).resolves.toBe(
        "# Not JSON\n\nJust markdown prose.",
      );
    });

    it("still requires JSON.parse to succeed when captureMode is absent (regression)", async () => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-json-regression-"));
      const outputFile = join(cwd, "output.json");
      await writeFile(outputFile, "this is not JSON", "utf8");

      await expect(
        readWorkingAgentOutput({
          stepId: "summarize",
          outputFile,
          step: {
            id: "summarize",
            output: jsonSchema({
              type: "object",
              properties: { summary: { type: "string" } },
              required: ["summary"],
            }),
            prompt: "unused",
            requirements: { size: "default" },
          },
        }),
      ).rejects.toMatchObject({
        failure: { code: "agent_output_invalid_json" },
      });

      await expect(readdir(cwd)).resolves.not.toContain("documents");
    });
  });

  describe("runWorkingAgentCommand end-to-end", () => {
    it("captures a working agent's raw stdout as a Document under the step's own artifact directory", async () => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-doc-e2e-"));

      const workflow: Workflow<{ topic: string }, { path: string; content: string }> = {
        id: "working-agent-document-workflow",
        inputShape: { topic: "string" },
        outputShape: { path: "string", content: "string" },
        agents: { writer: { size: "medium" } },
        start(input) {
          return step({ id: "write" })
            .prompt(({ input }) => `Write notes about ${input.topic}.`, {
              output: Document,
              agent: "writer",
            })
            .do((doc) => done({ path: doc.path, content: doc.content }))(input);
        },
      };

      const result = await runWorkflow({
        workflow,
        input: { topic: "raw-text capture" },
        runName: "working-agent-document-run",
        cwd,
        trailstepConfig: parseTrailStepConfig({
          version: 1,
          customProviders: { worker: { binary: "worker-agent" } },
          agents: { medium: [{ provider: "worker" }] },
        }),
        workingAgentProcessRunner: async (request) => {
          await writeFile(request.outputFile, "# Notes\n\nSome free-form prose, not JSON.", "utf8");
          return { exitCode: 0 };
        },
      });

      expect(result.status).toBe("success");
      if (result.status !== "success") {
        throw new Error(result.failure.message);
      }

      const documentPath = join(result.runDir, "steps", "0001-write", "document-1.md");
      expect(result.output).toEqual({
        path: documentPath,
        content: "# Notes\n\nSome free-form prose, not JSON.",
      });

      await expect(readFile(documentPath, "utf8")).resolves.toBe(
        "# Notes\n\nSome free-form prose, not JSON.",
      );
    });
  });
});

type OfficialProviderId = "claude" | "codex" | "gemini" | "pi";

interface LoadedOfficialProviderPackage {
  readonly id: OfficialProviderId;
  readonly manifest: TrailStepProviderManifest;
  readonly hooks?: unknown;
}

async function loadOfficialProviderPackage(
  id: OfficialProviderId,
): Promise<LoadedOfficialProviderPackage> {
  const moduleUrl = new URL(`../../../../../../provider-${id}/src/index.ts`, import.meta.url).href;
  const imported = (await import(moduleUrl)) as {
    readonly trailstepProvider?: { readonly manifest?: unknown; readonly hooks?: unknown };
  };

  const diagnostics: string[] = [];
  const manifest = parseTrailStepProviderManifest(
    `@trailstep/provider-${id}.manifest`,
    imported.trailstepProvider?.manifest,
    diagnostics,
  );

  expect(diagnostics).toEqual([]);
  if (manifest === undefined) {
    throw new Error(`Expected @trailstep/provider-${id} to export a valid manifest.`);
  }

  return { id, manifest, hooks: imported.trailstepProvider?.hooks };
}

async function runOfficialProviderWorkflow(options: {
  readonly cwd: string;
  readonly provider: LoadedOfficialProviderPackage;
  readonly target: TrailStepAgentTarget;
  readonly runner: WorkingAgentProcessRunner;
}): Promise<{ readonly output: { readonly answer: string } }> {
  const workflow: Workflow<{ task: string }, { answer: string }> = {
    id: `official-${options.provider.id}-provider-workflow`,
    inputShape: { task: "string" },
    outputShape: { answer: "string" },
    agents: { reviewer: { size: "medium" } },
    start(input) {
      return step({ id: "review" })
        .prompt(({ input }) => `Review ${input.task}.`, {
          output: { answer: "string" },
          agent: "reviewer",
        })
        .do((output) => done(output))(input);
    },
  };

  const result = await runWorkflow({
    workflow,
    input: { task: options.provider.id },
    runName: `official-${options.provider.id}-provider-run`,
    cwd: options.cwd,
    trailstepConfig: parseTrailStepConfig({
      version: 1,
      providers: {
        [options.provider.id]: {
          source: {
            type: "local-package",
            packageName: `@trailstep/provider-${options.provider.id}`,
            spec: ".",
          },
          manifest: options.provider.manifest,
        },
      },
      agents: { medium: [options.target] },
    }),
    workingAgentProcessRunner: options.runner,
  });

  expect(result.status).toBe("success");
  if (result.status !== "success") {
    throw new Error(result.failure.message);
  }

  return result;
}

describe("two-phase follow-up working providers", () => {
  it("invokes the runner once per phase per target and keeps work and final output separate", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-two-phase-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-two-phase-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "two-phase dispatch" },
      runName: "working-agent-two-phase-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          "two-phase-agent": {
            source: { type: "local-manifest", path: "./two-phase-agent.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "two-phase-agent",
              displayName: "Two Phase Agent",
              working: {
                supported: true,
                command: "two-phase-agent",
                args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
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
              },
              interactive: { supported: false, reason: "No interactive mode" },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "two-phase-agent" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          await writeFile(request.outputFile, "work report for two-phase", "utf8");
          return { exitCode: 0 };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "two-phase result" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ answer: "two-phase result" });
    // Two runner invocations for one target: work phase + format phase.
    expect(requests).toHaveLength(2);

    // tmp-vs-final: Phase 1 reports into work.txt, Phase 2 owns output.json.
    expect(requests[0]?.outputFile).toContain(join("steps", "0001-review", "work.txt"));
    expect(requests[1]?.outputFile).toContain(join("steps", "0001-review", "output.json"));

    // Session pinning across both phases of the same target.
    const phase1Args = requests[0]?.args ?? [];
    const sessionId = phase1Args[phase1Args.length - 1];
    expect(requests[0]?.args).toEqual([
      "--prompt-file",
      requests[0]?.promptFile,
      "--output-file",
      requests[0]?.outputFile,
      "--session",
      sessionId,
    ]);
    expect(requests[1]?.args).toEqual([
      "--resume",
      sessionId,
      "--prompt-file",
      requests[1]?.promptFile,
      "--output-file",
      requests[1]?.outputFile,
    ]);
    expect(requests[1]?.promptFile).toContain("repair-prompt.md");

    // Phase 1 runs against the work-only prompt, not the front-loaded one.
    const workPrompt = await readFile(requests[0]?.promptFile ?? "", "utf8");
    expect(workPrompt).toContain("Do the task described below.");
    expect(workPrompt).not.toContain("output schema");
    const repairPrompt = await readFile(requests[1]?.promptFile ?? "", "utf8");
    expect(repairPrompt).toContain("# TrailStep format follow-up");
    const workReport = await readFile(requests[0]?.outputFile ?? "", "utf8");
    expect(workReport).toBe("work report for two-phase");
  });

  it("keeps one runner invocation per target and the front-loaded prompt when followUp is absent", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-legacy-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "working-agent-legacy-single-phase-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { task: "legacy dispatch" },
      runName: "working-agent-legacy-single-phase-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          "legacy-agent": {
            source: { type: "local-manifest", path: "./legacy-agent.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "legacy-agent",
              displayName: "Legacy Agent",
              working: {
                supported: true,
                command: "legacy-agent",
                args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: { supported: false, reason: "No interactive mode" },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "legacy-agent" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "legacy result" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ answer: "legacy result" });
    // Single spawn as before: no format follow-up, no session flags.
    expect(requests).toHaveLength(1);
    expect(requests[0]?.args).toEqual([
      "--prompt-file",
      requests[0]?.promptFile,
      "--output-file",
      requests[0]?.outputFile,
    ]);
    expect(requests[0]?.outputFile).toContain(join("steps", "0001-review", "output.json"));
    const prompt = await readFile(requests[0]?.promptFile ?? "", "utf8");
    expect(prompt).toContain("output schema");
    expect(prompt).not.toContain("Do the task described below.");
  });

  for (const failureMode of ["exit", "spawn"] as const) {
    it(`does not rerun Phase 1 or amplify retries on transient format ${failureMode} failures`, async () => {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-core-format-${failureMode}-`));
      const requests: WorkingAgentProcessRequest[] = [];
      const workflow: Workflow<{ task: string }, { answer: string }> = {
        id: `working-agent-format-${failureMode}-workflow`,
        inputShape: { task: "string" },
        outputShape: { answer: "string" },
        agents: { reviewer: { size: "medium" } },
        start(input) {
          return step({ id: "review" })
            .prompt(({ input }) => `Review ${input.task}.`, {
              output: { answer: "string" },
              agent: "reviewer",
            })
            .do((output) => done(output))(input);
        },
      };

      const result = await runWorkflow({
        workflow,
        input: { task: failureMode },
        runName: `working-agent-format-${failureMode}-run`,
        cwd,
        trailstepConfig: parseTrailStepConfig({
          version: 1,
          providers: {
            "two-phase-agent": {
              source: { type: "local-manifest", path: "./two-phase-agent.json" },
              manifest: {
                schemaVersion: 1,
                id: "two-phase-agent",
                displayName: "Two Phase Agent",
                working: {
                  supported: true,
                  command: "two-phase-agent",
                  args: ["--prompt-file", "{{promptFile}}"],
                  prompt: { kind: "prompt-file" },
                  output: {
                    style: "stdout-json-envelope",
                    parsing: { resultField: "result" },
                  },
                  followUp: {
                    supported: true,
                    sessionIdFlag: "--session",
                    resumeArgs: ["--resume", "{{sessionId}}", "--prompt-file", "{{promptFile}}"],
                  },
                },
                interactive: { supported: false, reason: "No interactive mode" },
                model: { supported: false },
                thinking: { supported: false },
              },
            },
          },
          agents: { medium: [{ provider: "two-phase-agent" }] },
          settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
        }),
        workingAgentProcessRunner: async (request) => {
          requests.push(request);
          if (requests.length === 1) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          if (failureMode === "exit") {
            return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
          }
          const error = new Error("spawn two-phase-agent EAGAIN") as NodeJS.ErrnoException;
          error.code = "EAGAIN";
          throw error;
        },
      });

      expect(result.status).toBe("failure");
      const phases = result.events
        .filter((event) => event.type === "agent.spawned")
        .map((event) => event.payload.phase);
      expect(phases.filter((phase) => phase === "work")).toHaveLength(1);
      expect(phases.filter((phase) => phase === "format")).toHaveLength(3);
      expect(requests.filter((request) => request.outputFile.endsWith("work.txt"))).toHaveLength(1);
      expect(result.events.filter((event) => event.type === "step.attemptFailed")).toHaveLength(0);
    });
  }

  it("stops the target spawn retry loop when the signal aborts during backoff", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-backoff-cancel-"));
    const controller = new AbortController();
    let calls = 0;
    const config = parseTrailStepConfig({
      version: 1,
      customProviders: { worker: { binary: "worker-agent" } },
      agents: { medium: [{ provider: "worker" }] },
      settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 200, factor: 1, maxDelayMs: 200 } },
    });
    const stepConfig = {
      id: "review",
      output: jsonSchema({
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
        additionalProperties: false,
      }),
      prompt: "Review this.",
      requirements: { size: "medium" },
    };

    let caught: unknown;
    try {
      await runWorkingAgentCommand({
        config,
        workflowId: "backoff-cancel-workflow",
        roleName: "reviewer",
        role: { size: "medium" },
        step: stepConfig as never,
        renderedPrompt: "Review this.",
        runDir: cwd,
        cwd,
        runner: async () => {
          calls += 1;
          setTimeout(() => controller.abort(), 10);
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        },
        signal: controller.signal,
        stepIndex: 1,
        emit: async () => undefined,
        runId: "run-cancel",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).not.toBeInstanceOf(TrailStepFailureError);
    expect(isAbortLikeError(caught)).toBe(true);
    expect((caught as Error).name).toBe("AbortError");
    expect(calls).toBe(1);
  });

  function twoPhaseTargetConfig(
    firstResumeArgs: string[] = ["--resume", "{{sessionId}}", "--prompt-file", "{{promptFile}}"],
  ): ReturnType<typeof parseTrailStepConfig> {
    const provider = (id: string, resumeArgs: string[] = firstResumeArgs) => ({
      source: {
        type: "local-manifest" as const,
        path: `./${id}.trailstep-provider.json`,
      },
      manifest: {
        schemaVersion: 1 as const,
        id,
        displayName: id,
        working: {
          supported: true as const,
          command: `${id}-agent`,
          args: ["--prompt-file", "{{promptFile}}"],
          prompt: { kind: "prompt-file" as const },
          output: {
            style: "stdout-json-envelope" as const,
            parsing: { resultField: "result" },
          },
          followUp: {
            supported: true as const,
            sessionIdFlag: "--session",
            resumeArgs,
          },
        },
        interactive: { supported: false as const, reason: "No interactive mode" },
        model: { supported: false as const },
        thinking: { supported: false as const },
      },
    });
    return parseTrailStepConfig({
      version: 1,
      providers: {
        first: provider("first"),
        second: provider("second", [
          "--resume",
          "{{sessionId}}",
          "--prompt-file",
          "{{promptFile}}",
        ]),
      },
      agents: { medium: [{ provider: "first" }, { provider: "second" }] },
      settings: { spawnRetry: { maxAttempts: 2, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
    });
  }

  const rateLimitedTranscript = JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: '429: {"type":"rate_limit_error","message":"Rate limit exceeded."}',
    },
  });

  function reviewWorkflow(id: string): Workflow<{ task: string }, { answer: string }> {
    return {
      id,
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({ id: "review" })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };
  }

  for (const failureMode of [
    "transient-exit",
    "spawn-eagain",
    "rate-limit",
    "validation-exhaustion",
  ] as const) {
    it(`is terminal for the whole target chain on a format-phase ${failureMode} failure`, async () => {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-core-format-terminal-${failureMode}-`));
      const requests: WorkingAgentProcessRequest[] = [];

      const result = await runWorkflow({
        workflow: reviewWorkflow(`format-terminal-${failureMode}-workflow`),
        input: { task: failureMode },
        runName: `format-terminal-${failureMode}-run`,
        cwd,
        trailstepConfig: twoPhaseTargetConfig(),
        workingAgentProcessRunner: async (request) => {
          requests.push(request);
          if (request.outputFile.endsWith("work.txt")) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          if (failureMode === "transient-exit") {
            return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
          }
          if (failureMode === "spawn-eagain") {
            const error = new Error("spawn agent EAGAIN") as NodeJS.ErrnoException;
            error.code = "EAGAIN";
            throw error;
          }
          if (failureMode === "rate-limit") {
            return { exitCode: 0, stdout: rateLimitedTranscript };
          }
          return { exitCode: 0, stdout: "not a valid envelope" };
        },
      });

      expect(result.status).toBe("failure");
      if (result.status !== "failure") {
        throw new Error("Expected format-phase failure to fail the step.");
      }
      expect(result.failure.code).toBe("agent_target_exhausted");
      expect(result.failure.details).toMatchObject({ attempts: [{ target: "first" }] });
      // Phase 1 work ran exactly once on the first target, and the fallback
      // target never restarted Phase 1 after the format failure.
      const workRequests = requests.filter((request) => request.outputFile.endsWith("work.txt"));
      expect(workRequests).toHaveLength(1);
      expect(workRequests[0]?.command).toBe("first-agent");
      expect(requests.some((request) => request.command === "second-agent")).toBe(false);
      // Terminal format failures stop the chain: telemetry must not claim a
      // next target will be dispatched.
      const attemptFailures = result.events.filter((event) => event.type === "agent.attemptFailed");
      expect(attemptFailures.length).toBeGreaterThan(0);
      for (const failure of attemptFailures) {
        expect(failure.payload.decision).not.toBe("nextTarget");
      }
      const attempts = JSON.parse(
        await readFile(join(result.runDir, "steps", "0001-review", "attempts.json"), "utf8"),
      ) as Array<{ readonly phase: string; readonly decision: string }>;
      expect(attempts.length).toBeGreaterThan(0);
      for (const attempt of attempts) {
        expect(attempt.decision).not.toBe("nextTarget");
      }
    });
  }

  it("makes malformed Phase 2 resumeArgs terminal after one Phase 1 work call", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-resume-args-terminal-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: reviewWorkflow("resume-args-terminal-workflow"),
      input: { task: "resume-args" },
      runName: "resume-args-terminal-run",
      cwd,
      trailstepConfig: twoPhaseTargetConfig([
        "--resume",
        "{{sessionId}}",
        "--prompt-file",
        "{{promptFile}}",
        "{{bogus}}",
      ]),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (request.outputFile.endsWith("work.txt")) {
          return { exitCode: 0, stdout: "Raw work report." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "ok" }) }),
        };
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected malformed resumeArgs to fail the step.");
    }
    expect(result.failure.code).toBe("agent_target_exhausted");
    expect(result.failure.details).toMatchObject({
      attempts: [
        {
          target: "first",
          code: "agent_provider_invalid",
          details: { arg: "{{bogus}}", phase: "format" },
        },
      ],
    });
    const workRequests = requests.filter((request) => request.outputFile.endsWith("work.txt"));
    expect(workRequests).toHaveLength(1);
    expect(workRequests[0]?.command).toBe("first-agent");
    expect(requests.some((request) => request.command === "second-agent")).toBe(false);
    const attemptFailures = result.events.filter((event) => event.type === "agent.attemptFailed");
    expect(attemptFailures).toHaveLength(1);
    expect(attemptFailures[0]?.payload).toMatchObject({ phase: "format", decision: "fail" });
  });

  it("makes a post-Phase-1 format setup emit failure terminal without fallback", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-format-emit-failure-"));
    const requests: WorkingAgentProcessRequest[] = [];

    let caught: unknown;
    try {
      await runWorkingAgentCommand({
        config: twoPhaseTargetConfig(),
        workflowId: "format-emit-failure-workflow",
        roleName: "reviewer",
        role: { size: "medium" },
        step: {
          id: "review",
          output: jsonSchema({
            type: "object",
            properties: { answer: { type: "string" } },
            required: ["answer"],
            additionalProperties: false,
          }),
          prompt: "Review this.",
          requirements: { size: "medium" },
        } as never,
        renderedPrompt: "Review this.",
        runDir: cwd,
        cwd,
        runner: async (request) => {
          requests.push(request);
          if (request.outputFile.endsWith("work.txt")) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          return {
            exitCode: 0,
            stdout: JSON.stringify({ result: JSON.stringify({ answer: "ok" }) }),
          };
        },
        stepIndex: 1,
        emit: async (event) => {
          if (event.type === "agent.outputRequested") {
            throw new Error("format setup emit failed");
          }
        },
        runId: "run-format-emit-failure",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TrailStepFailureError);
    const failure = (caught as TrailStepFailureError).failure;
    expect(failure.code).toBe("agent_target_exhausted");
    expect(failure.details).toMatchObject({
      attempts: [
        {
          target: "first",
          code: "agent_target_failed",
          message: "format setup emit failed",
          details: { phase: "format" },
        },
      ],
    });
    const workRequests = requests.filter((request) => request.outputFile.endsWith("work.txt"));
    expect(workRequests).toHaveLength(1);
    expect(workRequests[0]?.command).toBe("first-agent");
    expect(requests.some((request) => request.command === "second-agent")).toBe(false);
  });

  it("preserves outer target fallback for a Phase 1 work failure before formatting", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-work-fallback-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: reviewWorkflow("work-fallback-workflow"),
      input: { task: "work-fallback" },
      runName: "work-fallback-run",
      cwd,
      trailstepConfig: twoPhaseTargetConfig(),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (request.command === "first-agent") {
          return { exitCode: 7 };
        }
        if (request.outputFile.endsWith("work.txt")) {
          return { exitCode: 0, stdout: "Raw work report." };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "fallback ok" }) }),
        };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ answer: "fallback ok" });
    const workRequests = requests.filter((request) => request.outputFile.endsWith("work.txt"));
    expect(workRequests.map((request) => request.command)).toEqual(["first-agent", "second-agent"]);
  });

  it("cancels a workflow during format rate-limit backoff without unexpected-failure noise", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-format-cancel-backoff-"));
    const runName = "format-cancel-backoff-run";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const requests: WorkingAgentProcessRequest[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const config = parseTrailStepConfig({
      version: 1,
      providers: {
        first: {
          source: { type: "local-manifest", path: "./first.trailstep-provider.json" },
          manifest: {
            schemaVersion: 1,
            id: "first",
            displayName: "first",
            working: {
              supported: true,
              command: "first-agent",
              args: ["--prompt-file", "{{promptFile}}"],
              prompt: { kind: "prompt-file" },
              output: {
                style: "stdout-json-envelope",
                parsing: { resultField: "result" },
              },
              followUp: {
                supported: true,
                sessionIdFlag: "--session",
                resumeArgs: ["--resume", "{{sessionId}}", "--prompt-file", "{{promptFile}}"],
              },
            },
            interactive: { supported: false, reason: "No interactive mode" },
            model: { supported: false },
            thinking: { supported: false },
          },
        },
      },
      agents: { medium: [{ provider: "first" }] },
      settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 1000, factor: 1, maxDelayMs: 1000 } },
    });

    let result: Awaited<ReturnType<typeof runWorkflow>>;
    try {
      result = await runWorkflow({
        workflow: reviewWorkflow("format-cancel-backoff-workflow"),
        input: { task: "format-cancel" },
        runName,
        cwd,
        trailstepConfig: config,
        workingAgentProcessRunner: async (request) => {
          requests.push(request);
          if (request.outputFile.endsWith("work.txt")) {
            return { exitCode: 0, stdout: "Raw work report." };
          }
          setTimeout(() => {
            void writeCancellationMarker({ runDir, reason: "cancel during format backoff" });
          }, 10);
          return { exitCode: 0, stdout: rateLimitedTranscript };
        },
      });
    } finally {
      errorSpy.mockRestore();
    }

    expect(result.status).toBe("cancelled");
    expect(requests).toHaveLength(2);
    expect(requests.filter((request) => request.outputFile.endsWith("work.txt"))).toHaveLength(1);
    // Cancellation must not emit a spurious outer attemptFailed classified as
    // work / nextTarget; only the observed format retry failure is recorded.
    const attemptFailures = result.events.filter((event) => event.type === "agent.attemptFailed");
    expect(attemptFailures.length).toBeGreaterThan(0);
    for (const failure of attemptFailures) {
      expect(failure.payload.phase).toBe("format");
      expect(failure.payload.decision).not.toBe("nextTarget");
    }
    expect(errorSpy).not.toHaveBeenCalled();
    expect(result.events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["step.cancelled", "workflow.cancelled"]),
    );
  });
});

describe("runWorkingAgentCommand transient spawn retry", () => {
  function retryWorkflow(): Workflow<{ task: string }, { answer: string }> {
    return {
      id: "working-agent-transient-retry-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { reviewer: { size: "medium" } },
      start(input) {
        return step({
          id: "review",
        })
          .prompt(({ input }) => `Review ${input.task}.`, {
            output: { answer: "string" },
            agent: "reviewer",
          })
          .do((output) => done(output))(input);
      },
    };
  }

  it("retries the same target with backoff before consuming the next target", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-transient-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "transient" },
      runName: "working-agent-transient-retry-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          first: { binary: "first-agent" },
          second: { binary: "second-agent" },
        },
        agents: {
          medium: [
            { provider: "first", model: "first-model" },
            { provider: "second", model: "second-model" },
          ],
        },
        settings: { spawnRetry: { maxAttempts: 2, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (request.model === "first-model") {
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    // First target retried once (transient), then fallback to second target.
    expect(requests.map((request) => request.model)).toEqual([
      "first-model",
      "first-model",
      "second-model",
    ]);
  });

  it("succeeds after transient spawn retries on the same target", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-transient-same-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "transient-same" },
      runName: "working-agent-transient-same-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
        settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (requests.length < 3) {
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    expect(requests).toHaveLength(3);
  });

  it("cancels a workflow during target backoff without unexpected-failure noise", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-cancel-backoff-"));
    const runName = "working-agent-cancel-backoff-run";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    const requests: WorkingAgentProcessRequest[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    let result: Awaited<ReturnType<typeof runWorkflow>>;
    try {
      result = await runWorkflow({
        workflow: retryWorkflow(),
        input: { task: "cancel-during-backoff" },
        runName,
        cwd,
        trailstepConfig: parseTrailStepConfig({
          version: 1,
          customProviders: { worker: { binary: "worker-agent" } },
          agents: { medium: [{ provider: "worker" }] },
          settings: {
            spawnRetry: { maxAttempts: 3, baseDelayMs: 1000, factor: 1, maxDelayMs: 1000 },
          },
        }),
        workingAgentProcessRunner: async (request) => {
          requests.push(request);
          setTimeout(() => {
            void writeCancellationMarker({ runDir, reason: "cancel during backoff" });
          }, 10);
          return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
        },
      });
    } finally {
      errorSpy.mockRestore();
    }

    expect(result.status).toBe("cancelled");
    expect(requests).toHaveLength(1);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(result.events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["step.cancelled", "workflow.cancelled"]),
    );
  });

  it("retries the same target after a provider 429 instead of burning the chain", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-rate-limited-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const rateLimitedEnvelope = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: '429: {"type":"rate_limit_error","message":"Rate limit exceeded."}',
      },
    });

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "rate limited" },
      runName: "working-agent-rate-limited-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          worker: {
            source: { type: "local-manifest", path: "./worker.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "worker",
              displayName: "Worker",
              working: {
                supported: true,
                command: "worker-agent",
                prompt: { kind: "prompt-file" },
                output: { style: "stdout-json-envelope" },
              },
              interactive: { supported: false },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "worker" }] },
        settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: rateLimitedEnvelope };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "recovered" }) }),
        };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    // Same target, one backoff retry: no fallback target was consumed.
    expect(requests).toHaveLength(2);

    const failed = result.events.find((event) => event.type === "agent.attemptFailed");
    expect(failed?.payload).toMatchObject({
      phase: "work",
      failureCode: "agent_provider_failed",
      transient: true,
      rateLimited: true,
      decision: "retry",
    });
    expect(String(failed?.payload.message)).toContain("rate limited by the provider");
    expect(String(failed?.payload.message)).not.toContain("output validation");
  });

  it("step retries a transient provider failure after target exhaustion and completes (AS10-1)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-step-retry-transient-"));
    const requests: WorkingAgentProcessRequest[] = [];
    const rateLimitedEnvelope = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: '429: {"type":"rate_limit_error","message":"Rate limit exceeded."}',
      },
    });

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "step retry transient" },
      runName: "working-agent-step-retry-transient-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          worker: {
            source: { type: "local-manifest", path: "./worker.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "worker",
              displayName: "Worker",
              working: {
                supported: true,
                command: "worker-agent",
                prompt: { kind: "prompt-file" },
                output: { style: "stdout-json-envelope" },
              },
              interactive: { supported: false },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "worker" }] },
        // Isolate the step retry layer: spawnRetry maxAttempts 1 disables the
        // per-target retry loop so the first attempt exhausts the target.
        settings: { spawnRetry: { maxAttempts: 1, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { exitCode: 0, stdout: rateLimitedEnvelope };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: JSON.stringify({ answer: "recovered" }) }),
        };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(requests).toHaveLength(2);
    const stepAttemptFailed = result.events.filter((event) => event.type === "step.attemptFailed");
    expect(stepAttemptFailed).toHaveLength(1);
    expect(stepAttemptFailed[0]?.payload).toMatchObject({
      attempt: 1,
      maxAttempts: 2,
      failure: { code: "agent_target_exhausted", retryable: true },
    });
  });

  it("does not retry a deterministic provider failure at the step layer (AS10-1)", async () => {
    const cwd = await mkdtemp(
      join(tmpdir(), "trailstep-core-working-agent-step-retry-deterministic-"),
    );
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "step retry deterministic" },
      runName: "working-agent-step-retry-deterministic-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        return { exitCode: 7 };
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected deterministic provider failure");
    }
    expect(result.failure.code).toBe("agent_target_exhausted");
    expect(result.failure.retryable).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(result.events.filter((event) => event.type === "step.attemptFailed")).toHaveLength(0);
  });

  it("dispatches a migrated legacy provider registered under providers without a customProviders entry", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-migrated-provider-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "migrated legacy provider" },
      runName: "working-agent-migrated-provider-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        providers: {
          local: {
            source: { type: "legacy-custom-provider" },
            manifest: {
              schemaVersion: 1,
              id: "local",
              displayName: "local",
              working: {
                supported: true,
                command: "local-agent",
                prompt: { kind: "prompt-file" },
                output: { style: "provider-output-file" },
              },
              interactive: { supported: false, reason: "interactiveArgs is not declared" },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: { medium: [{ provider: "local" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "migrated-ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ answer: "migrated-ok" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ command: "local-agent", cwd });
  });

  it("records failed spawn attempts incrementally in attempts.json", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-attempts-"));

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "attempts" },
      runName: "working-agent-attempts-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
        settings: { spawnRetry: { maxAttempts: 2, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async () => {
        return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
      },
    });

    expect(result.status).toBe("failure");
    const attemptsPath = join(result.runDir, "steps", "0001-review", "attempts.json");
    const attempts = JSON.parse(await readFile(attemptsPath, "utf8")) as Array<{
      decision: string;
      transient: boolean;
      exitCode: number;
    }>;
    // Two layers compose without multiplying: spawnRetry maxAttempts 2 runs
    // retry then nextTarget in the first step attempt; the transient aggregate
    // then triggers the default step retry (maxAttempts 2), which dispatches
    // the target once more with no inner spawn retry budget.
    expect(attempts.map((attempt) => attempt.decision)).toEqual([
      "retry",
      "nextTarget",
      "nextTarget",
    ]);
    for (const attempt of attempts) {
      expect(attempt.transient).toBe(true);
      expect(attempt.exitCode).toBe(3221225794);
    }
  });

  it("pins the combined dispatch count for one transient target at the documented bound", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-retry-bound-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "retry bound" },
      runName: "working-agent-retry-bound-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
        // Production defaults: spawnRetry.maxAttempts 4 and step retry
        // maxAttempts 2. Zero backoff keeps the test fast; the documented
        // per-target bound is 4 + (2 - 1) = 5 dispatches.
        settings: { spawnRetry: { baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        return { exitCode: 3221225794, stderr: "STATUS_DLL_INIT_FAILED" };
      },
    });

    expect(result.status).toBe("failure");
    expect(requests).toHaveLength(5);
  });

  it("retries a resource-exhausted EAGAIN spawn error on the same target", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-eagain-"));
    let calls = 0;

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "resource exhausted" },
      runName: "working-agent-eagain-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
        settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async (request) => {
        calls += 1;
        if (calls === 1) {
          const error = new Error("spawn worker EAGAIN") as NodeJS.ErrnoException;
          error.code = "EAGAIN";
          throw error;
        }
        await writeFile(request.outputFile, JSON.stringify({ answer: "recovered" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(calls).toBe(2);
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ answer: "recovered" });
    const attemptFailure = result.events.find((event) => event.type === "agent.attemptFailed");
    expect(attemptFailure?.payload).toMatchObject({
      failureCode: "agent_provider_spawn_error",
      transient: true,
      decision: "retry",
    });
  });

  it("does not retry a deterministic ENOENT spawn error", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-enoent-"));
    let calls = 0;

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "missing binary" },
      runName: "working-agent-enoent-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
        settings: { spawnRetry: { maxAttempts: 3, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
      }),
      workingAgentProcessRunner: async () => {
        calls += 1;
        const error = new Error("spawn worker ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      },
    });

    expect(calls).toBe(1);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected the deterministic spawn error to fail the step");
    }
    expect(result.failure.code).toBe("agent_target_exhausted");
    expect(result.failure.details).toMatchObject({
      attempts: [
        {
          target: "worker",
          code: "agent_provider_spawn_error",
          details: { spawnErrorCode: "ENOENT" },
        },
      ],
    });
  });

  it("applies legacy custom provider env and cwd to working steps", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-legacy-env-"));
    const providerCwd = await mkdtemp(join(tmpdir(), "trailstep-core-working-agent-provider-cwd-"));
    const requests: WorkingAgentProcessRequest[] = [];

    const result = await runWorkflow({
      workflow: retryWorkflow(),
      input: { task: "legacy env" },
      runName: "working-agent-legacy-env-run",
      cwd,
      env: { INHERITED_FLAG: "inherited", OVERRIDE_FLAG: "from-env" },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          worker: {
            binary: "worker-agent",
            cwd: providerCwd,
            env: { WORKER_TOKEN: "secret", OVERRIDE_FLAG: "from-provider" },
          },
        },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        await writeFile(request.outputFile, JSON.stringify({ answer: "env-applied" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]?.cwd).toBe(providerCwd);
    expect(requests[0]?.env).toMatchObject({
      INHERITED_FLAG: "inherited",
      WORKER_TOKEN: "secret",
      OVERRIDE_FLAG: "from-provider",
    });
  });
});
