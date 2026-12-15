import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { AgentAdapter, AgentAdapterRequest } from "./contracts/agents/agents.types.js";
import * as core from "./index.js";
import {
  absoluteDone,
  absoluteFail,
  defineWorkflow,
  done,
  isAbsoluteDoneNode,
  isAbsoluteFailNode,
  isWorkflowInvocationNode,
  jsonSchema,
  launchInteractiveAgentTarget,
  notify,
  resolveCliCommandForSpawn,
  runWorkflow,
  selectLatestUnresolvedFailure,
  startAgentHeartbeat,
  step,
  subPrompt,
  workflow,
} from "./index.js";

describe("@trailstep/core public API", () => {
  it("exports TrailStep config and failure APIs", () => {
    expect(core.parseTrailStepConfig).toBeTypeOf("function");
    expect(core.TrailStepFailureError).toBeTypeOf("function");
  });

  it("does not export built-in provider registry symbols", async () => {
    expect("providerRegistry" in core).toBe(false);

    const publicEntrypoint = await readFile(
      path.join(path.resolve(import.meta.dirname), "index.ts"),
      "utf8",
    );
    expect(publicEntrypoint).not.toContain("providerRegistry");
    expect(publicEntrypoint).not.toContain("ProviderRegistryKey");
  });

  it("exports runtime APIs and agent adapter contracts from the public entrypoint", () => {
    expect(runWorkflow).toBeTypeOf("function");
    expect(jsonSchema).toBeTypeOf("function");
    expect(notify.progress).toBeTypeOf("function");
    expect(selectLatestUnresolvedFailure).toBeTypeOf("function");
    expect(workflow.input).toBeTypeOf("function");

    type PublicLatestUnresolvedFailure = import("./index.js").LatestUnresolvedFailure;
    const retryTarget = null as unknown as PublicLatestUnresolvedFailure;
    expect(retryTarget).toBeNull();

    type PublicAdapterRequest = import("./index.js").AgentAdapterRequest;
    type PublicAgentAdapter = import("./index.js").AgentAdapter;

    const adapter = null as unknown as AgentAdapter;
    const publicAdapter = adapter satisfies PublicAgentAdapter;
    const request = null as unknown as AgentAdapterRequest;
    const publicRequest = request satisfies PublicAdapterRequest;

    expect(publicAdapter).toBe(adapter);
    expect(publicRequest).toBe(request);
  });

  it("exports named types for exported functions and referenced public contracts", () => {
    type PublicStartAgentHeartbeatOptions = import("./index.js").StartAgentHeartbeatOptions;
    type PublicAgentStepRequestConfig = import("./index.js").AgentStepRequestConfig;
    type PublicFollowUpManifest = import("./index.js").TrailStepProviderFollowUpManifest;
    type PublicPolicyTierBag = import("./index.js").PolicyTierBag<unknown>;
    type PublicStorageConfig = import("./index.js").TrailStepStorageConfig;
    type PublicValidationDiagnostic = import("./index.js").ValidationDiagnostic;

    expectTypeOnly<PublicStartAgentHeartbeatOptions>();
    expectTypeOnly<PublicAgentStepRequestConfig>();
    expectTypeOnly<PublicFollowUpManifest>();
    expectTypeOnly<PublicPolicyTierBag>();
    expectTypeOnly<PublicStorageConfig>();
    expectTypeOnly<PublicValidationDiagnostic>();
  });

  it("exports callable workflow authoring and continuation node APIs", () => {
    expect(defineWorkflow).toBeTypeOf("function");
    expect(absoluteDone).toBeTypeOf("function");
    expect(absoluteFail).toBeTypeOf("function");
    expect(isWorkflowInvocationNode).toBeTypeOf("function");
    expect(isAbsoluteDoneNode).toBeTypeOf("function");
    expect(isAbsoluteFailNode).toBeTypeOf("function");

    type PublicDefinedWorkflow = import("./index.js").DefinedWorkflow<
      { value: number },
      { ok: boolean }
    >;
    type PublicWorkflowInvocationNode = import("./index.js").WorkflowInvocationNode<
      { value: number },
      { ok: boolean }
    >;
    type PublicWorkflowInvocationOptions = import("./index.js").WorkflowInvocationOptions;
    type PublicRunnableContinuationNode = import("./index.js").RunnableContinuationNode;
    type PublicContinuationArray = import("./index.js").ContinuationArray;
    type PublicAbsoluteDoneNode = import("./index.js").AbsoluteDoneNode<{ ok: boolean }>;
    type PublicAbsoluteFailNode = import("./index.js").AbsoluteFailNode;

    expectTypeOnly<PublicDefinedWorkflow>();
    expectTypeOnly<PublicWorkflowInvocationNode>();
    expectTypeOnly<PublicWorkflowInvocationOptions>();
    expectTypeOnly<PublicRunnableContinuationNode>();
    expectTypeOnly<PublicContinuationArray>();
    expectTypeOnly<PublicAbsoluteDoneNode>();
    expectTypeOnly<PublicAbsoluteFailNode>();
  });

  it("exports subPrompt and preserves the intended curried type surface", () => {
    expect(subPrompt).toBeTypeOf("function");

    const assertPublicSubPromptTypes = () => {
      const output = jsonSchema<{ answer: string }>({
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
      });
      const requiredInputSubPrompt = subPrompt<{ path: string }, { answer: string }>(
        ({ input }) => `Read ${input.path}`,
        { output },
      );
      requiredInputSubPrompt({ path: "story.md" });
      // @ts-expect-error required input keys must be provided.
      requiredInputSubPrompt();

      // biome-ignore lint/complexity/noBannedTypes: public subPrompt authoring supports `{}` as the no-required-input type.
      const optionalInputSubPrompt = subPrompt<{}, { answer: string }>("Answer briefly.", {
        output,
      });
      optionalInputSubPrompt();
      optionalInputSubPrompt({});

      const subPromptOptions = {
        output,
        agent: "researcher",
        adapter: async () => undefined,
        maxSubPrompts: 3,
      } satisfies import("./index.js").SubPromptOptions<{ answer: string }>;
      const subPromptOptionsWithMode = {
        // @ts-expect-error subPrompt options intentionally do not support prompt mode selection.
        mode: "working",
      } satisfies import("./index.js").SubPromptOptions<{
        answer: string;
      }>;
      const promptOptions = {
        mode: "interactive",
        maxSubPrompts: 3,
      } satisfies import("./index.js").PromptOptions<{ answer: string }>;
      const waitOptions = {
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      } satisfies import("./index.js").WaitDefinition<{ approved: boolean }>;
      step({ id: "approval" })
        .prompt<{ task: string }, { answer: string }>("Answer.", { output })
        .wait(({ output }) => ({ ...waitOptions, message: `Approve ${output.answer}?` }))
        .do(({ output, waits }, input) =>
          done({ final: `${input.task}:${output.answer}:${waits.approval?.approved}` }),
        );

      return { promptOptions, subPromptOptions, subPromptOptionsWithMode, waitOptions };
    };

    expect(assertPublicSubPromptTypes).toBeTypeOf("function");
  });

  it("keeps shared contracts out of runtime and deleted engine folders", async () => {
    const sourceRoot = path.resolve(import.meta.dirname);
    const oldSharedPath = path.join(sourceRoot, "shared");
    const oldEnginePath = path.join(sourceRoot, "engine");

    expect(existsSync(oldSharedPath)).toBe(false);
    expect(existsSync(oldEnginePath)).toBe(false);

    const files = await listSourceFiles(sourceRoot);
    const contractFiles = files.filter((file) => file.includes(`${path.sep}contracts${path.sep}`));
    expect(contractFiles.length).toBeGreaterThan(0);

    for (const file of contractFiles) {
      const contents = await readFile(file, "utf8");
      expect(contents).not.toMatch(/\.\.\/runtime\//);
      expect(contents).not.toMatch(/\.\.\/agent-execution\//);
      expect(contents).not.toMatch(/\.\.\/engine\//);
    }
  });
});

describe("@trailstep/core ambient environment boundary", () => {
  it("defaults the heartbeat env seam to the ambient environment", async () => {
    vi.useFakeTimers();
    vi.stubEnv("TRAILSTEP_AGENT_HEARTBEAT_INTERVAL_MS", "7");
    try {
      const emit = vi.fn(async () => undefined);
      const heartbeat = startAgentHeartbeat({
        emit,
        runId: "run-boundary",
        workflowId: "workflow-boundary",
        stepId: "review",
        describe: () => "Agent review",
      });

      await vi.advanceTimersByTimeAsync(7);

      expect(emit).toHaveBeenCalledTimes(1);
      heartbeat.stop();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("defaults the interactive launch env seam to the ambient environment", async () => {
    vi.stubEnv("TRAILSTEP_BOUNDARY_MARKER", "inherited");
    let receivedEnv: Readonly<Record<string, string | undefined>> | undefined;
    try {
      const result = await launchInteractiveAgentTarget({
        cwd: ".",
        prompt: "boundary prompt",
        promptFile: path.join(tmpdir(), "trailstep-boundary-prompt.md"),
        config: {
          version: 1,
          customProviders: {
            local: { binary: "local-agent", interactiveArgs: ["{{prompt}}"] },
          },
          agents: {},
        },
        target: { provider: "local" },
        runner: async (request) => {
          receivedEnv = request.env;
          return { exitCode: 0 };
        },
      });

      expect(result.exitCode).toBe(0);
      expect(receivedEnv?.TRAILSTEP_BOUNDARY_MARKER).toBe("inherited");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("defaults the spawn resolver env seam to the ambient PATH on Windows", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "trailstep-core-boundary-"));
    const binDir = path.join(projectDir, "bin");
    const entrypoint = path.join(projectDir, "node_modules/fake/dist/cli.js");
    await mkdir(binDir, { recursive: true });
    await mkdir(path.dirname(entrypoint), { recursive: true });
    await writeFile(entrypoint, "// entrypoint\n", "utf8");
    await writeFile(
      path.join(binDir, "fake.cmd"),
      '"%~dp0\\..\\node_modules\\fake\\dist\\cli.js" %*',
      "utf8",
    );
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    vi.stubEnv("PATH", binDir);
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      await expect(
        resolveCliCommandForSpawn({ command: "fake", args: ["--version"] }),
      ).resolves.toEqual({ command: process.execPath, args: [entrypoint, "--version"] });
    } finally {
      vi.unstubAllEnvs();
      if (platform !== undefined) {
        Object.defineProperty(process, "platform", platform);
      }
    }
  });
});

function expectTypeOnly<T>(): void {
  expect(null as unknown as T).toBeNull();
}

async function listSourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return listSourceFiles(entryPath);
      }
      return entry.name.endsWith(".ts") ? [entryPath] : [];
    }),
  );
  return files.flat();
}
