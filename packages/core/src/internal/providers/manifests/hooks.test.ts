import { describe, expect, it } from "vitest";

import { parseTrailStepConfig } from "../targeting/parse-trailstep-config/parse-trailstep-config.js";

describe("package-backed provider hook metadata", () => {
  it("preserves serializable hook metadata on package provider registrations", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      providers: {
        "hook-agent": {
          source: {
            type: "npm",
            packageName: "@example/hook-agent",
            spec: "@example/hook-agent",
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
              repairOutput: { supported: true, source: "package" },
            },
          },
        },
      },
      agents: {
        default: [{ provider: "hook-agent" }],
      },
    });

    const provider = parsed.providers["hook-agent"];
    expect(provider).toBeDefined();
    if (provider === undefined) {
      throw new Error("Expected hook-agent provider to be present.");
    }
    expect((provider.manifest as { hooks?: unknown }).hooks).toEqual({
      extractOutput: { supported: true, source: "package" },
      repairOutput: { supported: true, source: "package" },
    });
  });

  it("reports diagnostics for non-object hook metadata and non-object hook entries", () => {
    const base = {
      schemaVersion: 1,
      id: "hook-agent",
      displayName: "Hook Agent",
      working: {
        supported: true,
        command: "hook-agent",
        prompt: { kind: "prompt-file" },
        output: { style: "provider-output-file" },
      },
      interactive: { supported: false, reason: "Working-agent only." },
      model: { supported: false },
      thinking: { supported: false },
    };
    const parseHooks = (hooks: unknown): readonly string[] => {
      try {
        parseTrailStepConfig({
          version: 1,
          customProviders: {},
          providers: {
            "hook-agent": {
              source: { type: "npm", packageName: "@example/hook-agent", spec: "1.0.0" },
              manifest: { ...base, hooks },
            },
          },
          agents: { default: [{ provider: "hook-agent" }] },
        });
      } catch (error) {
        const details = (error as { failure?: { details?: { diagnostics?: readonly string[] } } })
          .failure?.details;
        if (details?.diagnostics === undefined) {
          throw error;
        }
        return details.diagnostics;
      }
      throw new Error("Expected parseTrailStepConfig to reject invalid hook metadata.");
    };

    expect(parseHooks(["extractOutput"])).toEqual([
      "providers.hook-agent.manifest.hooks must be an object when present.",
    ]);
    expect(parseHooks({ extractOutput: { source: "package" } })).toEqual([
      "providers.hook-agent.manifest.hooks.extractOutput must be an object with a boolean supported field when present.",
    ]);
  });

  it("drops unknown hook names while keeping known typed metadata", () => {
    const parsed = parseTrailStepConfig({
      version: 1,
      customProviders: {},
      providers: {
        "hook-agent": {
          source: { type: "npm", packageName: "@example/hook-agent", spec: "1.0.0" },
          manifest: {
            schemaVersion: 1,
            id: "hook-agent",
            displayName: "Hook Agent",
            working: {
              supported: true,
              command: "hook-agent",
              prompt: { kind: "prompt-file" },
              output: { style: "provider-output-file" },
            },
            interactive: { supported: false, reason: "Working-agent only." },
            model: { supported: false },
            thinking: { supported: false },
            hooks: {
              extractOutput: { supported: false },
              futureHook: { supported: true },
            },
          },
        },
      },
      agents: { default: [{ provider: "hook-agent" }] },
    });

    expect(parsed.providers["hook-agent"]?.manifest.hooks).toEqual({
      extractOutput: { supported: false },
    });
  });
});
