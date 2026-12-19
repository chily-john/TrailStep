import { describe, expect, it } from "vitest";

import { TrailStepFailureError } from "../../../../../contracts/failures/failures.js";
import { buildProviderHygieneArgs } from "../../../../providers/manifests/manifests.js";
import { resolveAgentExecutionConfig } from "../../../policy/agent-execution.js";
import { renderCustomProviderArgs } from "./render-custom-provider-args.js";

describe("renderCustomProviderArgs", () => {
  it("renders interpolated at-prefixed prompt file arguments", () => {
    const args = renderCustomProviderArgs({
      argv: ["--prompt-file", "@{{promptFile}}", "--output-file", "{{outputFile}}"],
      values: { promptFile: "/run/prompt.md", outputFile: "/run/output.json" },
      errorCode: "agent_provider_invalid",
      commandDescription: "custom provider command",
    });

    expect(args).toEqual(["--prompt-file", "@/run/prompt.md", "--output-file", "/run/output.json"]);
  });

  it("keeps conditional model and thinking blocks only when overrides are present", () => {
    const argv = [
      "{{promptFile}}",
      "{{#model}}",
      "--model",
      "{{model}}",
      "{{/model}}",
      "{{#thinking}}",
      "-c",
      "model_reasoning_effort={{thinking}}",
      "{{/thinking}}",
    ];

    expect(
      renderCustomProviderArgs({
        argv,
        values: { promptFile: "/run/prompt.md" },
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      }),
    ).toEqual(["/run/prompt.md"]);

    expect(
      renderCustomProviderArgs({
        argv,
        values: { promptFile: "/run/prompt.md", model: "fast", thinking: "high" },
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      }),
    ).toEqual(["/run/prompt.md", "--model", "fast", "-c", "model_reasoning_effort=high"]);
  });

  it("rejects conditional sessionId blocks as unsupported template tokens", () => {
    expect(() =>
      renderCustomProviderArgs({
        argv: ["{{#sessionId}}", "--resume", "{{sessionId}}", "{{/sessionId}}"],
        values: { sessionId: "session-1" },
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      }),
    ).toThrow(TrailStepFailureError);
  });

  it("rejects unguarded placeholders when the value is unavailable", () => {
    expect(() =>
      renderCustomProviderArgs({
        argv: ["--prompt-file", "{{promptFile}}"],
        values: {},
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      }),
    ).toThrow(TrailStepFailureError);
  });

  it("renders a golden byte-identical argv for a full hygiene template", () => {
    const hygiene = {
      tools: { flag: "--tools" },
      skills: { flag: "--skill", disableFlag: "--no-skills" },
      mcp: { disableFlag: "--no-mcp" },
      extensions: { disableFlag: "--no-extensions" },
      contextFiles: { disableFlag: "--no-context-files" },
    };
    const args = renderCustomProviderArgs({
      argv: [
        "-p",
        "--mode",
        "json",
        "{{#model}}",
        "--model",
        "{{model}}",
        "{{/model}}",
        "{{#thinking}}",
        "--thinking",
        "{{thinking}}",
        "{{/thinking}}",
        "{{tools}}",
        "{{skills}}",
        "{{mcpArgs}}",
        "{{extensionsArgs}}",
        "{{contextFilesArgs}}",
        "@{{promptFile}}",
      ],
      values: {
        promptFile: "/run/prompt.md",
        model: "fast",
        thinking: "high",
        ...buildProviderHygieneArgs({
          execution: resolveAgentExecutionConfig({
            tools: ["Read", "Grep"],
            skills: [],
            mcp: false,
            extensions: [],
            contextFiles: false,
          }),
          hygiene,
        }),
      },
      errorCode: "agent_provider_invalid",
      commandDescription: "custom provider command",
    });

    expect(args).toEqual([
      "-p",
      "--mode",
      "json",
      "--model",
      "fast",
      "--thinking",
      "high",
      "--tools",
      "Read,Grep",
      "--no-skills",
      "--no-mcp",
      "--no-extensions",
      "--no-context-files",
      "@/run/prompt.md",
    ]);
  });

  describe("hygiene list placeholders", () => {
    const argv = [
      "--prompt-file",
      "{{promptFile}}",
      "{{tools}}",
      "{{skills}}",
      "{{mcpArgs}}",
      "{{extensionsArgs}}",
      "{{contextFilesArgs}}",
      "--output-file",
      "{{outputFile}}",
    ];

    it("expands hygiene vars into multiple argv entries in place", () => {
      const args = renderCustomProviderArgs({
        argv,
        values: {
          promptFile: "/run/prompt.md",
          outputFile: "/run/output.json",
          tools: ["--tools", "Read,Grep"],
          skills: ["--skill", "alpha", "--skill", "beta"],
          mcpArgs: ["--no-mcp"],
          extensionsArgs: ["--no-extensions"],
          contextFilesArgs: ["--no-context-files"],
        },
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      });

      expect(args).toEqual([
        "--prompt-file",
        "/run/prompt.md",
        "--tools",
        "Read,Grep",
        "--skill",
        "alpha",
        "--skill",
        "beta",
        "--no-mcp",
        "--no-extensions",
        "--no-context-files",
        "--output-file",
        "/run/output.json",
      ]);
    });

    it("renders hygiene vars to nothing when no execution values are supplied", () => {
      const args = renderCustomProviderArgs({
        argv,
        values: { promptFile: "/run/prompt.md", outputFile: "/run/output.json" },
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      });

      expect(args).toEqual([
        "--prompt-file",
        "/run/prompt.md",
        "--output-file",
        "/run/output.json",
      ]);
    });

    it("renders hygiene vars to nothing for empty expansions", () => {
      const args = renderCustomProviderArgs({
        argv,
        values: {
          promptFile: "/run/prompt.md",
          outputFile: "/run/output.json",
          skills: [],
          mcpArgs: [],
        },
        errorCode: "agent_provider_invalid",
        commandDescription: "custom provider command",
      });

      expect(args).toEqual([
        "--prompt-file",
        "/run/prompt.md",
        "--output-file",
        "/run/output.json",
      ]);
    });

    it("rejects hygiene placeholders inside interpolated arguments", () => {
      expect(() =>
        renderCustomProviderArgs({
          argv: ["--skills={{skills}}"],
          values: { skills: ["--no-skills"] },
          errorCode: "agent_provider_invalid",
          commandDescription: "custom provider command",
        }),
      ).toThrow(TrailStepFailureError);
    });

    it("rejects conditional blocks around hygiene placeholders", () => {
      expect(() =>
        renderCustomProviderArgs({
          argv: ["{{#tools}}", "--tools", "Read", "{{/tools}}"],
          values: { tools: ["--tools", "Read"] },
          errorCode: "agent_provider_invalid",
          commandDescription: "custom provider command",
        }),
      ).toThrow(TrailStepFailureError);
    });
  });
});
