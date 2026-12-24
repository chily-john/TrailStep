import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WorkflowCancellationError } from "../../../cancellation/cancellation.js";
import { launchInteractiveAgentTarget } from "./launch-interactive-agent-target.js";

describe("launchInteractiveAgentTarget", () => {
  it("launches manifest providers with interactive templating, no shell, and inherited stdio", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-launch-pi-"));
    const promptFile = join(cwd, "launch-prompt.md");
    const calls: unknown[] = [];

    const result = await launchInteractiveAgentTarget({
      cwd,
      prompt: "Managed session prompt",
      promptFile,
      env: { TRAILSTEP_TEST_ENV: "launch" },
      config: {
        version: 1,
        customProviders: {},
        providers: {
          pi: {
            source: { type: "local-manifest", path: "./pi.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "pi",
              displayName: "Pi",
              working: { supported: false },
              interactive: { supported: true, command: "pi" },
              model: { supported: true },
              thinking: { supported: true, levels: ["high"] },
            },
          },
        },
        agents: {},
      },
      target: {
        provider: "pi",
        model: "openai-codex/gpt-5.5",
        thinking: "high",
        args: [
          "--model",
          "{{model}}",
          "--thinking",
          "{{thinking}}",
          "--prompt-file",
          "{{promptFile}}",
        ],
      },
      runner: async (request) => {
        calls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(result).toEqual({ exitCode: 0, promptInjectionMode: "visible-prompt-file" });
    expect(calls).toEqual([
      expect.objectContaining({
        command: "pi",
        args: [
          "--model",
          "openai-codex/gpt-5.5",
          "--thinking",
          "high",
          "--prompt-file",
          promptFile,
        ],
        cwd,
        shell: false,
        stdio: "inherit",
        env: expect.objectContaining({ TRAILSTEP_TEST_ENV: "launch" }),
      }),
    ]);
    await expect(readFile(promptFile, "utf8")).resolves.toBe("Managed session prompt");
  });

  it("applies manifest interactive args and env for non-legacy manifest providers", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-launch-manifest-args-"));
    const promptFile = join(cwd, "launch-prompt.md");
    const calls: unknown[] = [];

    const result = await launchInteractiveAgentTarget({
      cwd,
      prompt: "Managed session prompt",
      promptFile,
      env: { INHERITED_TOKEN: "inherited" },
      config: {
        version: 1,
        customProviders: {},
        providers: {
          local: {
            source: { type: "local-manifest", path: "./local.trailstep-provider.json" },
            manifest: {
              schemaVersion: 1,
              id: "local",
              displayName: "Local",
              working: { supported: false },
              interactive: {
                supported: true,
                command: "local-agent",
                args: ["--prompt-file", "{{promptFile}}"],
              },
              model: { supported: false },
              thinking: { supported: false },
              env: {
                values: {
                  MANIFEST_TOKEN: "from-manifest",
                },
              },
            },
          },
        },
        agents: {},
      },
      target: { provider: "local" },
      runner: async (request) => {
        calls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(result).toEqual({ exitCode: 0, promptInjectionMode: "visible-prompt-file" });
    expect(calls).toEqual([
      expect.objectContaining({
        command: "local-agent",
        args: ["--prompt-file", promptFile],
        cwd,
        shell: false,
        stdio: "inherit",
        env: expect.objectContaining({
          INHERITED_TOKEN: "inherited",
          MANIFEST_TOKEN: "from-manifest",
        }),
      }),
    ]);
    await expect(readFile(promptFile, "utf8")).resolves.toBe("Managed session prompt");
  });

  it("reports a helpful manifest provider message when the CLI is missing", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-launch-missing-"));

    await expect(
      launchInteractiveAgentTarget({
        cwd,
        prompt: "Managed session prompt",
        promptFile: join(cwd, "launch-prompt.md"),
        config: {
          version: 1,
          customProviders: {},
          providers: {
            claude: {
              source: { type: "local-manifest", path: "./claude.trailstep-provider.json" },
              manifest: {
                schemaVersion: 1,
                id: "claude",
                displayName: "Claude",
                working: { supported: false },
                interactive: { supported: true, command: "claude" },
                model: { supported: true },
                thinking: { supported: false },
              },
            },
          },
          agents: {},
        },
        target: { provider: "claude" },
        runner: async () => {
          throw new Error("spawn claude ENOENT");
        },
      }),
    ).rejects.toMatchObject({
      failure: {
        code: "agent_provider_spawn_error",
        message: expect.stringMatching(/claude.*not found on PATH/i),
      },
    });
  });

  it("launches a migrated legacy provider registered under providers without a customProviders entry", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-launch-migrated-legacy-"));
    const promptFile = join(cwd, "launch-prompt.md");
    const calls: unknown[] = [];

    const result = await launchInteractiveAgentTarget({
      cwd,
      prompt: "Migrated legacy prompt",
      promptFile,
      config: {
        version: 1,
        customProviders: {},
        providers: {
          local: {
            source: { type: "legacy-custom-provider" },
            manifest: {
              schemaVersion: 1,
              id: "local",
              displayName: "local",
              working: { supported: false },
              interactive: { supported: true, command: "local-agent", args: ["{{prompt}}"] },
              model: { supported: false },
              thinking: { supported: false },
            },
          },
        },
        agents: {},
      },
      target: { provider: "local" },
      runner: async (request) => {
        calls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(result).toEqual({ exitCode: 0, promptInjectionMode: "visible-inline-prompt" });
    expect(calls).toEqual([
      expect.objectContaining({
        command: "local-agent",
        args: ["Migrated legacy prompt"],
        cwd,
        shell: false,
        stdio: "inherit",
      }),
    ]);
  });

  it("launches custom providers with interactive templating, no shell, and inherited stdio", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-launch-custom-"));
    const promptFile = join(cwd, "launch-prompt.md");
    const calls: unknown[] = [];

    const result = await launchInteractiveAgentTarget({
      cwd,
      prompt: "Managed session prompt",
      promptFile,
      config: {
        version: 1,
        customProviders: {
          local: {
            binary: "local-agent",
            interactiveArgs: [
              "--prompt",
              "{{prompt}}",
              "--prompt-file",
              "{{promptFile}}",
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
        agents: {},
      },
      target: { provider: "local", model: "fast", thinking: "high" },
      runner: async (request) => {
        calls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(result).toEqual({ exitCode: 0, promptInjectionMode: "visible-prompt-file" });
    expect(calls).toEqual([
      expect.objectContaining({
        command: "local-agent",
        args: [
          "--prompt",
          "Managed session prompt",
          "--prompt-file",
          promptFile,
          "--model",
          "fast",
          "--thinking",
          "high",
        ],
        cwd,
        shell: false,
        stdio: "inherit",
      }),
    ]);
    await expect(readFile(promptFile, "utf8")).resolves.toBe("Managed session prompt");
  });

  it("fails clearly when a custom provider has no interactive args", async () => {
    await expect(
      launchInteractiveAgentTarget({
        cwd: ".",
        prompt: "prompt",
        promptFile: "prompt.md",
        config: {
          version: 1,
          customProviders: { local: { binary: "local-agent" } },
          agents: {},
        },
        target: { provider: "local" },
      }),
    ).rejects.toMatchObject({
      failure: {
        code: "agent_provider_interactive_unsupported",
        message: expect.stringMatching(/interactiveArgs/i),
      },
    });
  });
});

describe("launchInteractiveAgentTarget pre-abort", () => {
  it("does not write the prompt or invoke the runner when pre-aborted", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-launch-pre-abort-"));
    const promptFile = join(cwd, "launch-prompt.md");
    const controller = new AbortController();
    const cancellation = new WorkflowCancellationError({
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "branch_failure",
      source: "branch:worker-1",
    });
    controller.abort(cancellation);
    let runnerCalls = 0;

    await expect(
      launchInteractiveAgentTarget({
        cwd,
        prompt: "Should not launch.",
        promptFile,
        config: { version: 1, customProviders: {}, agents: {} },
        target: { provider: "local" },
        signal: controller.signal,
        runner: async () => {
          runnerCalls += 1;
          return { exitCode: 0 };
        },
      }),
    ).rejects.toBe(cancellation);

    expect(runnerCalls).toBe(0);
    await expect(readFile(promptFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
