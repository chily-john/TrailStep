import { readFile, writeFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { authoring, runWorkflow } from "../src/index.js";
import { tmpDir } from "./fixtures/isolated.test-support.js";

const { defineWorkflow, done, step } = authoring;

const baseProviderManifest = {
  schemaVersion: 1,
  id: "hygiene-worker",
  displayName: "Hygiene Worker",
  hygiene: {
    tools: { flag: "--tools" },
    skills: { flag: "--skill", disableFlag: "--no-skills" },
    mcp: { disableFlag: "--no-mcp" },
    extensions: { disableFlag: "--no-extensions" },
    contextFiles: { disableFlag: "--no-context-files" },
  },
  working: {
    supported: true,
    command: "hygiene-worker",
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
    prompt: { kind: "prompt-file" },
    output: { style: "provider-output-file" },
  },
  interactive: { supported: false },
  model: { supported: false },
  thinking: { supported: false },
} as const;

function configWith(settings?: Record<string, unknown>) {
  return {
    version: 1,
    customProviders: {},
    providers: {
      worker: {
        source: { type: "local-manifest", path: "worker.trailstep-provider.json" },
        manifest: baseProviderManifest,
      },
    },
    ...(settings === undefined ? {} : { settings }),
    agents: { medium: [{ provider: "worker" }] },
  } as const;
}

async function runPromptWorkflow(options: {
  readonly execution: unknown;
  readonly settings?: Record<string, unknown>;
  readonly roleExecution?: Record<string, unknown>;
}): Promise<{
  readonly status: string;
  readonly args: readonly string[];
  readonly failure?: unknown;
}> {
  const cwd = tmpDir("trailstep-prompt-execution-");
  const capturedArgs: (readonly string[] | undefined)[] = [];

  const workflow = defineWorkflow({
    id: "prompt-execution-workflow",
    inputShape: { profile: "string" },
    outputShape: { answer: "string" },
    agents: {
      worker: {
        size: "medium",
        ...(options.roleExecution === undefined ? {} : { execution: options.roleExecution }),
      },
    },
    start(input: { readonly profile: string } & Record<string, unknown>) {
      return step({ id: "work" })
        .prompt<{ readonly profile: string }, { readonly answer: string }>("Do the work.", {
          agent: "worker",
          output: { answer: "string" },
          execution: options.execution as never,
        })
        .do((output) =>
          done({
            answer: output.answer,
          }),
        )(input);
    },
  });

  const result = await runWorkflow({
    workflow,
    input: { profile: "validator" },
    runName: "prompt-execution-run",
    cwd,
    trailstepConfig: configWith(options.settings),
    workingAgentProcessRunner: async (request) => {
      capturedArgs.push(request.args);
      const prompt = await readFile(request.promptFile, "utf8");
      expect(prompt.length).toBeGreaterThan(0);
      await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
      return { exitCode: 0 };
    },
  });

  if (result.status === "failure") {
    return {
      status: result.status,
      args: capturedArgs[0] ?? [],
      failure: result.failure,
    };
  }
  expect(result.status).toBe("success");
  return { status: result.status, args: capturedArgs[0] ?? [] };
}

describe("PromptOptions.execution role-tier override", () => {
  it("resolves a callback with the step input and applies it to provider hygiene args", async () => {
    const seen: unknown[] = [];
    const result = await runPromptWorkflow({
      roleExecution: { mcp: false, contextFiles: false },
      execution: (input: { readonly profile: string }) => {
        seen.push(input.profile);
        return { mcp: true, contextFiles: false };
      },
    });

    expect(seen).toEqual(["validator"]);
    expect(result.status).toBe("success");
    expect(result.args).not.toContain("--no-mcp");
    expect(result.args).toContain("--no-skills");
    expect(result.args).toContain("--no-extensions");
    // Resolver replaces the role execution block; it does not merge with it.
    expect(result.args).toContain("--no-context-files");
  });

  it("lets global project execution config override the resolver field by field", async () => {
    const result = await runPromptWorkflow({
      settings: { execution: { mcp: false } },
      execution: () => ({ mcp: true, contextFiles: false }),
    });

    expect(result.status).toBe("success");
    expect(result.args).toContain("--no-mcp");
    expect(result.args).toContain("--no-context-files");
  });

  it("fails closed with agent_execution_invalid when the resolver returns invalid config", async () => {
    const result = await runPromptWorkflow({
      execution: () => ({ mcp: "yes" }) as unknown as Record<string, unknown>,
    });

    expect(result.status).toBe("failure");
    expect(JSON.stringify(result.failure)).toContain("agent_execution_invalid");
    expect(JSON.stringify(result.failure)).toContain("execution.mcp");
    expect(result.args).toEqual([]);
  });

  it.each([
    ["null", () => null],
    ["array", () => []],
    ["string", () => "not-an-execution-config"],
    ["number", () => 42],
  ])(
    "rejects a %s resolver result with agent_execution_invalid before spawning",
    async (_label, resolver) => {
      const result = await runPromptWorkflow({
        execution: resolver as unknown as () => Record<string, unknown>,
      });

      expect(result.status).toBe("failure");
      expect(result.failure).toMatchObject({ code: "agent_execution_invalid" });
      expect(JSON.stringify(result.failure)).toContain("plain object");
      expect(result.args).toEqual([]);
    },
  );

  it("renders nothing for provider dimensions the manifest does not declare", async () => {
    const cwd = tmpDir("trailstep-prompt-execution-unsupported-");
    const capturedArgs: (readonly string[] | undefined)[] = [];
    const workflow = defineWorkflow({
      id: "prompt-execution-unsupported-dimension",
      inputShape: {},
      outputShape: { answer: "string" },
      agents: { worker: { size: "medium" } },
      start() {
        return step({ id: "work" })
          .prompt("Do the work.", {
            agent: "worker",
            output: { answer: "string" },
            execution: { mcp: true, contextFiles: false, skills: [], extensions: [] },
          })
          .do((output) => done({ answer: output.answer }))();
      },
    });
    const providerConfig = {
      ...configWith(),
      providers: {
        worker: {
          source: { type: "local-manifest" as const, path: "worker.json" },
          manifest: { ...baseProviderManifest, hygiene: undefined },
        },
      },
    };
    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "prompt-execution-unsupported-run",
      cwd,
      trailstepConfig: providerConfig as never,
      workingAgentProcessRunner: async (request) => {
        capturedArgs.push(request.args);
        await writeFile(request.outputFile, JSON.stringify({ answer: "ok" }), "utf8");
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    expect(capturedArgs[0] ?? []).not.toContain("--no-mcp");
    expect(capturedArgs[0] ?? []).not.toContain("--no-skills");
  });
});
