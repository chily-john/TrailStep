import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as clackPrompts from "@clack/prompts";
import { DEFAULT_STORAGE_LIFECYCLE_CONFIG, parseTrailStepConfig } from "@trailstep/core";
import { describe, expect, it, vi } from "vitest";
import { main } from "../../../../invocation/invocation.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import {
  TEST_CUSTOM_PROVIDERS,
  withTestCustomProviders,
} from "../../../../test-support/provider-fixtures.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import { resolveCommand } from "../../registry/command-registry.js";

const TEST_ROOT = tmpProject("trailstep-init-command-tests-");

vi.mock("@clack/prompts", () => ({
  text: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  confirm: vi.fn(),
  isCancel: vi.fn(() => false),
}));

const CLAUDE_PROVIDER_MANIFEST = {
  schemaVersion: 1,
  id: "claude",
  displayName: "Claude",
  working: {
    supported: true,
    command: "claude",
    args: ["-p", "--output-format", "json", "@{{promptFile}}"],
    prompt: { kind: "prompt-file" },
    output: { style: "stdout-json-envelope", parsing: { resultField: "result" } },
  },
  interactive: { supported: false, reason: "Working-agent only." },
  model: { supported: true, flag: "--model" },
  thinking: {
    supported: true,
    flag: "--effort",
    levels: ["low", "medium", "high", "xhigh", "max"],
  },
} as const;

const INIT_REQUIRES_YES_MESSAGE =
  "trailstep init requires --yes when prompts are unavailable. Use --yes for non-interactive setup.";

function stubClaudeProviderPackage(
  packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }>,
): NonNullable<Parameters<typeof main>[0]>["packageCommandRunner"] {
  return async (request) => {
    packageCommands.push(request);
    await writeProviderPackage(
      resolve(request.cwd, "node_modules", "@trailstep", "provider-claude"),
      {
        packageName: "@trailstep/provider-claude",
        version: "1.0.0",
        manifest: CLAUDE_PROVIDER_MANIFEST,
      },
    );
    return { exitCode: 0, stdout: "added @trailstep/provider-claude@1.0.0" };
  };
}

function expectedClaudeProviderConfig(): Record<string, unknown> {
  return {
    claude: {
      source: {
        type: "npm",
        packageName: "@trailstep/provider-claude",
        spec: "@trailstep/provider-claude",
        resolvedVersion: "1.0.0",
      },
      manifest: CLAUDE_PROVIDER_MANIFEST,
    },
  };
}

function throwingPrompts(): {
  text: () => Promise<never>;
  select: () => Promise<never>;
  multiSelect: () => Promise<never>;
  confirm: () => Promise<never>;
} {
  return {
    async text() {
      throw new Error("Unexpected prompt: text");
    },
    async select() {
      throw new Error("Unexpected prompt: select");
    },
    async multiSelect() {
      throw new Error("Unexpected prompt: multiSelect");
    },
    async confirm() {
      throw new Error("Unexpected prompt: confirm");
    },
  };
}

async function readJson(path: string): Promise<unknown> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  if (parsed.customProviders !== undefined) {
    const customProviders = { ...(parsed.customProviders as Record<string, unknown>) };
    for (const key of Object.keys(TEST_CUSTOM_PROVIDERS)) {
      delete customProviders[key];
    }
    if (Object.keys(customProviders).length === 0) {
      delete parsed.customProviders;
    } else {
      parsed.customProviders = customProviders;
    }
  }
  return parsed;
}

async function writeJson(path: string, value: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const valueToWrite =
    path.endsWith(join(".trailstep", "config.json")) ||
    path.endsWith(join(".trailstep", "config-local.json"))
      ? withTestCustomProviders(value)
      : value;
  await writeFile(path, `${JSON.stringify(valueToWrite, null, 2)}\n`, "utf8");
}

async function seedTestProviderConfig(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(withTestCustomProviders({}), null, 2)}\n`, "utf8");
}

async function writeProviderPackage(
  packageRoot: string,
  options: {
    readonly packageName: string;
    readonly version: string;
    readonly manifest: unknown;
  },
): Promise<void> {
  await writeJson(resolve(packageRoot, "package.json"), {
    name: options.packageName,
    version: options.version,
    type: "module",
    exports: "./index.mjs",
  });
  await writeFile(
    resolve(packageRoot, "index.mjs"),
    `export const trailstepProvider = { manifest: ${JSON.stringify(options.manifest)} };\n`,
    "utf8",
  );
}

async function packagedSkillMarker(target: "project" | "user"): Promise<Record<string, string>> {
  const skillMarkdown = await readFile(resolve("trailstep-skill/SKILL.md"));
  const hash = createHash("sha256");
  hash.update("SKILL.md");
  hash.update("\0");
  hash.update(skillMarkdown);
  hash.update("\0");
  return {
    source: "@trailstep/cli/trailstep-skill",
    target,
    contentHash: `sha256:${hash.digest("hex")}`,
  };
}

async function packagedAuthoringSkillMarker(
  target: "project" | "user",
): Promise<Record<string, string>> {
  const skillMarkdown = await readFile(resolve("trailstep-authoring-skill/SKILL.md"));
  const hash = createHash("sha256");
  hash.update("SKILL.md");
  hash.update("\0");
  hash.update(skillMarkdown);
  hash.update("\0");
  return {
    source: "@trailstep/cli/trailstep-authoring-skill",
    target,
    contentHash: `sha256:${hash.digest("hex")}`,
  };
}

const WORKING_ARGS_PROMPT =
  "Working/print-mode args JSON array (blank for TrailStep defaults; placeholders: {{promptFile}}, {{outputFile}}, {{#model}}...{{/model}}, {{#thinking}}...{{/thinking}})";
const INTERACTIVE_ARGS_PROMPT =
  "Interactive args JSON array (blank for TrailStep defaults; placeholders: {{promptFile}}, {{prompt}}, {{#model}}...{{/model}}, {{#thinking}}...{{/thinking}})";

describe("initCommand", () => {
  it("offers official provider packages with add guidance and registers the selected provider", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    const command = resolveCommand(["init", "--scope", "project"]);
    const lines: string[] = [];
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const piManifest = {
      schemaVersion: 1,
      id: "pi",
      displayName: "Pi",
      working: {
        supported: true,
        command: "pi",
        args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
        prompt: { kind: "prompt-file" },
        output: { style: "provider-output-file" },
      },
      interactive: { supported: false, reason: "Working-agent only." },
      model: {
        supported: true,
        discovery: {
          command: "pi",
          args: ["--list-models"],
          outputParser: "pi-list-models-table",
        },
      },
      thinking: { supported: true, levels: ["low", "medium", "high", "xhigh", "max"] },
    };

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      prompts: {
        async text(prompt) {
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt, choices) {
          if (prompt === "Provider") {
            expect(choices).toContain("@trailstep/provider-pi");
            expect(choices).toContain("@trailstep/provider-claude");
            expect(choices).toContain("@trailstep/provider-codex");
            expect(choices).toContain("@trailstep/provider-gemini");
            expect(choices).not.toContain("claude");
            expect(choices).not.toContain("codex");
            expect(choices).not.toContain("gemini");
            expect(choices).not.toContain("pi");
            expect(choices.join("\n")).not.toMatch(/detected|not detected/i);
            return "@trailstep/provider-pi";
          }
          if (prompt === "Model override") {
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      packageCommandRunner: async (request) => {
        packageCommands.push(request);
        await writeProviderPackage(
          resolve(request.cwd, "node_modules", "@trailstep", "provider-pi"),
          {
            packageName: "@trailstep/provider-pi",
            version: "1.0.0",
            manifest: piManifest,
          },
        );
        return { exitCode: 0, stdout: "added @trailstep/provider-pi@1.0.0" };
      },
    });

    expect(exitCode).toBe(0);
    expect(packageCommands).toHaveLength(1);
    expect(packageCommands[0]?.args).toContain("@trailstep/provider-pi");
    expect(lines.join("\n")).toContain(
      "Don't see your provider? Add any TrailStep-compatible provider manifest/package with trailstep providers add <path-or-package>.",
    );
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      providers: {
        pi: {
          source: {
            type: "npm",
            packageName: "@trailstep/provider-pi",
            spec: "@trailstep/provider-pi",
            resolvedVersion: "1.0.0",
          },
          manifest: piManifest,
        },
      },
      agents: { default: [{ provider: "pi" }] },
    });
  });

  it("rolls back an official provider install when the config write fails (PS-C5 A2)", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(resolve(cwd, ".trailstep"), { recursive: true });
    const brokenConfig = "{ this is not valid json\n";
    await writeFile(configPath, brokenConfig, "utf8");
    const errors: string[] = [];
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const piManifest = {
      schemaVersion: 1,
      id: "pi",
      displayName: "Pi",
      working: {
        supported: true,
        command: "pi",
        args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
        prompt: { kind: "prompt-file" },
        output: { style: "provider-output-file" },
      },
      interactive: { supported: false, reason: "Working-agent only." },
      model: {
        supported: true,
        discovery: {
          command: "pi",
          args: ["--list-models"],
          outputParser: "pi-list-models-table",
        },
      },
      thinking: { supported: true, levels: ["low", "medium", "high", "xhigh", "max"] },
    };
    const command = resolveCommand(["init", "--scope", "project"]);

    await expect(
      command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
        prompts: {
          async text(prompt) {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "@trailstep/provider-pi";
            }
            if (prompt === "Model override") {
              return "Use provider default";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt === "Install the TrailStep usage and authoring skills?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async (request) => {
          packageCommands.push(request);
          await writeFile(resolve(request.cwd, "package-lock.json"), "lockfile\n", "utf8");
          await writeProviderPackage(
            resolve(request.cwd, "node_modules", "@trailstep", "provider-pi"),
            {
              packageName: "@trailstep/provider-pi",
              version: "1.0.0",
              manifest: piManifest,
            },
          );
          return { exitCode: 0, stdout: "added @trailstep/provider-pi@1.0.0" };
        },
      }),
    ).rejects.toThrow(/Cannot update project config/);

    expect(packageCommands).toHaveLength(1);
    expect(errors.join("\n")).toMatch(
      /Cleanup: rolled back package install for @trailstep\/provider-pi in project scope\./,
    );
    await expect(
      stat(resolve(cwd, "node_modules", "@trailstep", "provider-pi")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(resolve(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(resolve(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(configPath, "utf8")).resolves.toBe(brokenConfig);
  });

  it("uses the shared provider-default-first agent setup flow", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project"]);
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt, choices) {
          selections.push({ prompt, choices });
          if (prompt === "Provider") {
            expect(choices).toContain("@trailstep/provider-claude");
            return "claude";
          }
          if (prompt === "Model override") {
            expect(choices[0]).toBe("Use provider default");
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            expect(choices[0]).toBe("Use provider default");
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(selections.map((entry) => entry.prompt)).toEqual([
      "Provider",
      "Model override",
      "Reasoning/thinking override",
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude" }] },
    });
  });

  it("init uses provider-aware thinking choices from shared setup", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project"]);

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt, choices) {
          if (prompt === "Provider") {
            expect(choices).toContain("@trailstep/provider-codex");
            return "codex";
          }
          if (prompt === "Model override") {
            expect(choices).toEqual(["Use provider default", "Type manually"]);
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            expect(choices).toEqual(["Use provider default", "low", "medium", "high", "xhigh"]);
            expect(choices).not.toContain("max");
            return "xhigh";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "codex", thinking: "xhigh" }] },
    });
  });

  it("init writes improved custom provider config from shared setup", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project"]);

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          if (prompt === "Custom provider name") {
            return "local-agent";
          }
          if (prompt === "Custom provider binary") {
            return "agent-bin";
          }
          if (prompt === WORKING_ARGS_PROMPT) {
            return "";
          }
          if (prompt === INTERACTIVE_ARGS_PROMPT) {
            return "";
          }
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt, choices) {
          if (prompt === "Provider") {
            expect(choices).toContain("custom");
            return "custom";
          }
          if (prompt === "Prompt input style") {
            expect(choices).toEqual(["Prompt file path ({{promptFile}})"]);
            return "Prompt file path ({{promptFile}})";
          }
          if (prompt === "Output style") {
            expect(choices).toEqual(["Output file path ({{outputFile}})"]);
            return "Output file path ({{outputFile}})";
          }
          if (prompt === "Model override") {
            expect(choices).toEqual(["Use provider default", "Type manually"]);
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            expect(choices).toEqual(["Use provider default", "low", "high"]);
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async multiSelect(prompt, choices) {
          if (prompt === "Supported thinking levels") {
            expect(choices).toEqual(["low", "medium", "high", "xhigh", "max"]);
            return ["low", "high"];
          }
          throw new Error(`Unexpected multiSelect prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Custom provider supports interactive steps?") {
            return true;
          }
          if (prompt === "Custom provider supports model overrides?") {
            return true;
          }
          if (prompt === "Custom provider supports thinking overrides?") {
            return true;
          }
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      customProviders: {
        "local-agent": {
          binary: "agent-bin",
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
          interactiveArgs: [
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
          model: { supported: true },
          thinking: { supported: true, levels: ["low", "high"] },
        },
      },
      agents: { default: [{ provider: "local-agent" }] },
    });
  });

  it("routes init and writes a default literal target to the selected project config", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project"]);

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          if (prompt === "Model") {
            return "sonnet";
          }
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt, choices) {
          if (prompt === "Provider") {
            expect(choices).toContain("@trailstep/provider-claude");
            return "claude";
          }
          if (prompt === "Model override") {
            expect(choices).toEqual(["Use provider default", "Type manually"]);
            return "Type manually";
          }
          if (prompt === "Reasoning/thinking override") {
            expect(choices).toEqual([
              "Use provider default",
              "low",
              "medium",
              "high",
              "xhigh",
              "max",
            ]);
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("prompts for scope and configures additional named agents in the same scope", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init"]);
    const textAnswers = ["opus", "reviewer", "local-agent", "agent-bin", ""];
    const providerAnswers = ["claude", "custom"];
    const modelOverrideAnswers = ["Type manually"];
    const configureAnotherAnswers = [true, false];
    let currentProvider = "";

    const exitCode = await command.run(command.parseArgs(["init"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          expect([
            "Model",
            "Agent name",
            "Custom provider name",
            "Custom provider binary",
            WORKING_ARGS_PROMPT,
          ]).toContain(prompt);
          return textAnswers.shift() ?? "";
        },
        async select(prompt, choices) {
          if (prompt === "Where should agent config be written?") {
            expect(choices).toEqual(["local", "project", "global"]);
            return "local";
          }
          if (prompt === "Provider" && choices.includes("custom")) {
            currentProvider = providerAnswers.shift() ?? "claude";
            return currentProvider;
          }
          if (prompt === "Prompt input style") {
            expect(choices).toEqual(["Prompt file path ({{promptFile}})"]);
            return "Prompt file path ({{promptFile}})";
          }
          if (prompt === "Output style") {
            expect(choices).toEqual(["Output file path ({{outputFile}})"]);
            return "Output file path ({{outputFile}})";
          }
          if (prompt === "Model override") {
            expect(currentProvider).not.toBe("custom");
            expect(choices).toEqual(["Use provider default", "Type manually"]);
            return modelOverrideAnswers.shift() ?? "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            expect(currentProvider).not.toBe("custom");
            expect(choices[0]).toBe("Use provider default");
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return configureAnotherAnswers.shift() ?? false;
          }
          if (prompt === "Custom provider supports interactive steps?") {
            return false;
          }
          if (prompt === "Custom provider supports model overrides?") {
            return false;
          }
          if (prompt === "Custom provider supports thinking overrides?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config-local.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      customProviders: {
        "local-agent": {
          binary: "agent-bin",
          args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
          model: { supported: false },
          thinking: { supported: false },
        },
      },
      agents: {
        default: [{ provider: "claude", model: "opus" }],
        reviewer: [{ provider: "local-agent" }],
      },
    });
  });

  it("prompts interactively to install the TrailStep usage and authoring skills when no skill flag is passed", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    await mkdir(resolve(cwd, ".claude"), { recursive: true });
    const command = resolveCommand(["init", "--scope", "project"]);
    const confirmPrompts: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          if (prompt === "Model") {
            return "sonnet";
          }
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt) {
          if (prompt === "Provider") {
            return "claude";
          }
          if (prompt === "Model override") {
            return "Type manually";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          confirmPrompts.push(prompt);
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return true;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
      skillsCliProcessRunner: async (commandName, args) => {
        skillsCalls.push({ command: commandName, args });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(confirmPrompts).toContain("Install the TrailStep usage and authoring skills?");
    expect(skillsCalls).toHaveLength(2);
    expect(skillsCalls[0]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
    expect(skillsCalls[1]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
  });

  it("skips project skill installation when the global config already tracks the current skill", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`, "project");
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const homeDir = join(TEST_ROOT, `${task.id}-${randomUUID()}`, "home");
    await seedTestProviderConfig(resolve(homeDir, ".trailstep", "config.json"));
    await writeJson(resolve(homeDir, ".trailstep", "config.json"), {
      skillInstallations: {
        trailstep: await packagedSkillMarker("user"),
        "trailstep-authoring": await packagedAuthoringSkillMarker("user"),
      },
    });

    const command = resolveCommand(["init", "--scope", "project"]);
    const confirmPrompts: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          if (prompt === "Model") {
            return "sonnet";
          }
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt) {
          if (prompt === "Provider") {
            return "claude";
          }
          if (prompt === "Model override") {
            return "Type manually";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          confirmPrompts.push(prompt);
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
      skillsCliProcessRunner: async (commandName, args) => {
        skillsCalls.push({ command: commandName, args });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(confirmPrompts).not.toContain("Install the TrailStep usage and authoring skills?");
    expect(skillsCalls).toHaveLength(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("skips skill installation without prompting when --no-install-skill is passed", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project", "--no-install-skill"]);
    const confirmPrompts: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "project", "--no-install-skill"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            confirmPrompts.push(prompt);
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args) => {
          skillsCalls.push({ command: commandName, args });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(confirmPrompts).not.toContain("Install the TrailStep usage and authoring skills?");
    expect(skillsCalls).toHaveLength(0);
  });

  it("locks the printed manual MCP registration command to the resolved init scope", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "local", "--no-install-skill"]);
    const lines: string[] = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "local", "--no-install-skill"]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async () => ({ exitCode: 0 }),
      },
    );

    expect(exitCode).toBe(0);
    const manualCommand = lines.find((line) => line.startsWith("npx add-mcp"));
    expect(manualCommand).toBeDefined();
    expect(manualCommand?.endsWith("--gitignore")).toBe(true);
    expect(manualCommand).not.toContain("--global");
  });

  it("rejects conflicting --install-skill and --no-install-skill flags", () => {
    const command = resolveCommand(["init", "--install-skill", "--no-install-skill"]);

    expect(() => command.parseArgs(["init", "--install-skill", "--no-install-skill"])).toThrow(
      CliUsageError,
    );
  });

  it("does not ask a skill prompt when prompts are unavailable", async () => {
    const command = resolveCommand(["init", "--scope", "project"]);
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    await expect(
      command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
        cwd: ".",
        io: { writeLine: () => undefined, writeError: () => undefined },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args) => {
          skillsCalls.push({ command: commandName, args });
          return { exitCode: 0 };
        },
      }),
    ).rejects.toThrow(INIT_REQUIRES_YES_MESSAGE);
    expect(skillsCalls).toHaveLength(0);
  });

  it("installs the packaged TrailStep usage and authoring skills when --install-skill is passed", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    await mkdir(resolve(cwd, ".claude"), { recursive: true });
    const command = resolveCommand(["init", "--scope", "project", "--install-skill"]);
    const lines: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    expect(() =>
      command.parseArgs(["init", "--scope", "project", "--install-skill"]),
    ).not.toThrow();

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "project", "--install-skill"]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt, choices) {
            if (prompt === "Provider") {
              expect(choices).toContain("@trailstep/provider-claude");
              return "claude";
            }
            if (prompt === "Model override") {
              expect(choices).toEqual(["Use provider default", "Type manually"]);
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              expect(choices).toEqual([
                "Use provider default",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
              ]);
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args) => {
          skillsCalls.push({ command: commandName, args });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(skillsCalls).toHaveLength(2);
    expect(skillsCalls[0]?.command).toBe(process.execPath);
    expect(skillsCalls[0]?.args.slice(0, 3)).toEqual([
      "/repo/node_modules/skills/dist/index.js",
      "add",
      expect.stringContaining("trailstep-skill"),
    ]);
    expect(skillsCalls[1]?.args.slice(0, 3)).toEqual([
      "/repo/node_modules/skills/dist/index.js",
      "add",
      expect.stringContaining("trailstep-authoring-skill"),
    ]);
    expect(skillsCalls[0]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
    expect(skillsCalls[1]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
    expect(lines).toContain("Installed TrailStep usage and authoring skills.");
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      skillInstallations: {
        trailstep: await packagedSkillMarker("project"),
        "trailstep-authoring": await packagedAuthoringSkillMarker("project"),
      },
    });
  });

  it("installs the packaged TrailStep usage and authoring skills globally for --scope global", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`, "project");
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const homeDir = join(TEST_ROOT, `${task.id}-${randomUUID()}`, "home");
    await seedTestProviderConfig(resolve(homeDir, ".trailstep", "config.json"));
    await writeFile(resolve(homeDir, ".claude.json"), "{}", "utf8");
    const command = resolveCommand(["init", "--scope", "global", "--install-skill"]);
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "global", "--install-skill"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args) => {
          skillsCalls.push({ command: commandName, args });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(skillsCalls).toHaveLength(2);
    expect(skillsCalls[0]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y", "-g"]);
    expect(skillsCalls[1]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y", "-g"]);
    expect(await readJson(resolve(homeDir, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      skillInstallations: {
        trailstep: await packagedSkillMarker("user"),
        "trailstep-authoring": await packagedAuthoringSkillMarker("user"),
      },
    });
  });

  it("warns and skips skill installation without prompting when requested but only unsupported agents are detected", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    await mkdir(resolve(cwd, ".vscode"), { recursive: true });
    await writeFile(resolve(cwd, ".vscode", "mcp.json"), "{}", "utf8");
    await mkdir(resolve(cwd, ".mastracode"), { recursive: true });
    const command = resolveCommand(["init", "--scope", "project", "--install-skill"]);
    const confirmPrompts: string[] = [];
    const errors: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "project", "--install-skill"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            confirmPrompts.push(prompt);
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args) => {
          skillsCalls.push({ command: commandName, args });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(confirmPrompts).not.toContain("Install the TrailStep usage and authoring skills?");
    expect(errors.join("\n")).toContain("no supported coding agents detected");
    expect(skillsCalls).toHaveLength(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("does not warn about missing supported skill agents when the user declines skill installation", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    await mkdir(resolve(cwd, ".vscode"), { recursive: true });
    await writeFile(resolve(cwd, ".vscode", "mcp.json"), "{}", "utf8");
    await mkdir(resolve(cwd, ".mastracode"), { recursive: true });
    const command = resolveCommand(["init", "--scope", "project"]);
    const confirmPrompts: string[] = [];
    const errors: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      prompts: {
        async text(prompt) {
          if (prompt === "Model") {
            return "sonnet";
          }
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt) {
          if (prompt === "Provider") {
            return "claude";
          }
          if (prompt === "Model override") {
            return "Type manually";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          confirmPrompts.push(prompt);
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
      skillsCliProcessRunner: async (commandName, args) => {
        skillsCalls.push({ command: commandName, args });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(confirmPrompts).toContain("Install the TrailStep usage and authoring skills?");
    expect(errors).toEqual([]);
    expect(skillsCalls).toHaveLength(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("reports skill installation failures after writing agent config", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    await mkdir(resolve(cwd, ".claude"), { recursive: true });
    const command = resolveCommand(["init", "--scope", "project", "--install-skill"]);

    await expect(
      command.run(command.parseArgs(["init", "--scope", "project", "--install-skill"]) as never, {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async () => ({ exitCode: 2 }),
      }),
    ).rejects.toThrow(
      "Failed to install TrailStep usage and authoring skills after writing TrailStep agent config: skills CLI exited with code 2.",
    );

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("anchors project-scope init config, provider install and MCP registration at the project root from a nested directory", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, `${task.id}-${randomUUID()}`));
    const cwd = join(root, "packages", "sub");
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const command = resolveCommand(["init", "--scope", "project"]);
    const lines: string[] = [];
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const piManifest = {
      schemaVersion: 1,
      id: "pi",
      displayName: "Pi",
      working: {
        supported: true,
        command: "pi",
        args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
        prompt: { kind: "prompt-file" },
        output: { style: "provider-output-file" },
      },
      interactive: { supported: false, reason: "Working-agent only." },
      model: {
        supported: true,
        discovery: {
          command: "pi",
          args: ["--list-models"],
          outputParser: "pi-list-models-table",
        },
      },
      thinking: { supported: true, levels: ["low", "medium", "high", "xhigh", "max"] },
    };

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "project"]) as never, {
      cwd,
      homeDir: join(root, "home"),
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      prompts: {
        async text(prompt) {
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt) {
          if (prompt === "Provider") {
            return "@trailstep/provider-pi";
          }
          if (prompt === "Model override") {
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      packageCommandRunner: async (request) => {
        packageCommands.push(request);
        await writeProviderPackage(
          resolve(request.cwd, "node_modules", "@trailstep", "provider-pi"),
          {
            packageName: "@trailstep/provider-pi",
            version: "1.0.0",
            manifest: piManifest,
          },
        );
        return { exitCode: 0, stdout: "added @trailstep/provider-pi@1.0.0" };
      },
    });

    expect(exitCode).toBe(0);
    expect(packageCommands).toHaveLength(1);
    expect(resolve(packageCommands[0]?.cwd ?? "")).toBe(root);
    expect(await readJson(resolve(root, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      providers: {
        pi: {
          source: {
            type: "npm",
            packageName: "@trailstep/provider-pi",
            spec: "@trailstep/provider-pi",
            resolvedVersion: "1.0.0",
          },
          manifest: piManifest,
        },
      },
      agents: { default: [{ provider: "pi" }] },
    });
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(lines.join("\n")).toContain(`--args=${root}`);
    expect(lines.join("\n")).not.toContain(`--args=${cwd}`);
  });

  it("runs packaged skill installation in the project root when init --install-skill runs from a nested directory", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, `${task.id}-${randomUUID()}-skill`));
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await seedTestProviderConfig(resolve(root, ".trailstep", "config.json"));
    await seedTestProviderConfig(resolve(root, ".trailstep", "config-local.json"));
    await mkdir(resolve(root, ".claude"), { recursive: true });
    const command = resolveCommand(["init", "--scope", "project", "--install-skill"]);
    const skillsCalls: Array<{
      command: string;
      args: readonly string[];
      options: { cwd: string } | undefined;
    }> = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "project", "--install-skill"]) as never,
      {
        cwd,
        homeDir: join(root, "home"),
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          async text(prompt) {
            if (prompt === "Model") {
              return "sonnet";
            }
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Type manually";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args, options) => {
          skillsCalls.push({ command: commandName, args, options });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(skillsCalls).toHaveLength(2);
    expect(skillsCalls.every((call) => resolve(call.options?.cwd ?? "") === root)).toBe(true);
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readJson(resolve(root, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      skillInstallations: {
        trailstep: await packagedSkillMarker("project"),
        "trailstep-authoring": await packagedAuthoringSkillMarker("project"),
      },
    });
  });

  it("installs the official provider package in the global package store for global-scope init from a nested directory", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, `${task.id}-${randomUUID()}`));
    const cwd = join(root, "packages", "sub");
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const homeDir = join(root, "home");
    const packageStore = join(homeDir, ".trailstep", "packages");
    const command = resolveCommand(["init", "--scope", "global"]);
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const piManifest = {
      schemaVersion: 1,
      id: "pi",
      displayName: "Pi",
      working: {
        supported: true,
        command: "pi",
        args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
        prompt: { kind: "prompt-file" },
        output: { style: "provider-output-file" },
      },
      interactive: { supported: false, reason: "Working-agent only." },
      model: {
        supported: true,
        discovery: {
          command: "pi",
          args: ["--list-models"],
          outputParser: "pi-list-models-table",
        },
      },
      thinking: { supported: true, levels: ["low", "medium", "high", "xhigh", "max"] },
    };

    const exitCode = await command.run(command.parseArgs(["init", "--scope", "global"]) as never, {
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: {
        async text(prompt) {
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt) {
          if (prompt === "Provider") {
            return "@trailstep/provider-pi";
          }
          if (prompt === "Model override") {
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          if (prompt === "Configure another agent?") {
            return false;
          }
          if (prompt === "Install the TrailStep usage and authoring skills?") {
            return false;
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      packageCommandRunner: async (request) => {
        packageCommands.push(request);
        await writeProviderPackage(
          resolve(request.cwd, "node_modules", "@trailstep", "provider-pi"),
          {
            packageName: "@trailstep/provider-pi",
            version: "1.0.0",
            manifest: piManifest,
          },
        );
        return { exitCode: 0, stdout: "added @trailstep/provider-pi@1.0.0" };
      },
    });

    expect(exitCode).toBe(0);
    expect(packageCommands).toHaveLength(1);
    expect(resolve(packageCommands[0]?.cwd ?? "")).toBe(packageStore);
    expect(await readJson(resolve(homeDir, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      providers: {
        pi: {
          source: {
            type: "npm",
            packageName: "@trailstep/provider-pi",
            spec: "@trailstep/provider-pi",
            resolvedVersion: "1.0.0",
          },
          manifest: piManifest,
        },
      },
      agents: { default: [{ provider: "pi" }] },
    });
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(root, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(root, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fills missing storage lifecycle defaults while preserving existing lifecycle values", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await seedTestProviderConfig(configPath);
    await writeJson(configPath, {
      storage: {
        lifecycle: {
          enabled: false,
          archiveAfter: "14d",
          tmp: { deleteAfter: "5d" },
          workflows: {
            review: { archiveAfter: "2d", deleteAfter: false },
          },
        },
      },
    });
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project", "--no-install-skill"]);

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "project", "--no-install-skill"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          async text(prompt) {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Use provider default";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(configPath)).toEqual({
      storage: {
        lifecycle: {
          enabled: false,
          archiveAfter: "14d",
          deleteAfter: "30d",
          tmp: { deleteAfter: "5d", archiveAfter: "1d" },
          runOn: ["run", "open", "runs"],
          throttle: "1h",
          workflows: {
            review: { archiveAfter: "2d", deleteAfter: false },
          },
        },
      },
      agents: { default: [{ provider: "claude" }] },
    });
  });

  it("drops legacy compressAfter keys during init default fill so the rewritten config parses", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    const configPath = resolve(cwd, ".trailstep", "config.json");
    const errors: string[] = [];
    await seedTestProviderConfig(configPath);
    await writeJson(configPath, {
      storage: {
        lifecycle: {
          enabled: false,
          compressAfter: "14d",
          tmp: { compressAfter: "5d", deleteAfter: "5d" },
          throttle: false,
          workflows: {
            review: { compressAfter: "2d", deleteAfter: false },
            release: { archiveAfter: "4d", compressAfter: "9d" },
          },
        },
      },
    });
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config-local.json"));
    const command = resolveCommand(["init", "--scope", "project", "--no-install-skill"]);

    const exitCode = await command.run(
      command.parseArgs(["init", "--scope", "project", "--no-install-skill"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
        prompts: {
          async text(prompt) {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
          async select(prompt) {
            if (prompt === "Provider") {
              return "claude";
            }
            if (prompt === "Model override") {
              return "Use provider default";
            }
            if (prompt === "Reasoning/thinking override") {
              return "Use provider default";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          async confirm(prompt) {
            if (prompt === "Configure another agent?") {
              return false;
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return false;
            }
            throw new Error(`Unexpected confirm prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    const raw = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    expect(JSON.stringify(raw)).not.toContain("compressAfter");
    expect(await readJson(configPath)).toEqual({
      storage: {
        lifecycle: {
          enabled: false,
          archiveAfter: "7d",
          deleteAfter: "30d",
          tmp: { archiveAfter: "1d", deleteAfter: "5d" },
          runOn: ["run", "open", "runs"],
          throttle: false,
          workflows: {
            review: { deleteAfter: false },
            release: { archiveAfter: "4d" },
          },
        },
      },
      agents: { default: [{ provider: "claude" }] },
    });
    const parsed = parseTrailStepConfig({ version: 1, ...raw });
    expect(parsed.storage?.lifecycle).toMatchObject({
      enabled: false,
      archiveAfter: "7d",
      deleteAfter: "30d",
      tmp: { archiveAfter: "1d", deleteAfter: "5d" },
      throttle: false,
      workflows: {
        review: { deleteAfter: false },
        release: { archiveAfter: "4d" },
      },
    });
  });

  it("rejects omitted scope when prompts are unavailable", async () => {
    const command = resolveCommand(["init"]);

    expect(() => command.parseArgs(["init"])).not.toThrow();
    await expect(
      command.run(command.parseArgs(["init"]) as never, {
        cwd: ".",
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).rejects.toThrow(INIT_REQUIRES_YES_MESSAGE);
  });

  it("init --yes writes local config without prompts and registers the official claude provider", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    const command = resolveCommand(["init", "--yes"]);
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const lines: string[] = [];
    const errors: string[] = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(command.parseArgs(["init", "--yes"]) as never, {
      cwd,
      homeDir: join(cwd, "home"),
      io: {
        writeLine: (line) => lines.push(line),
        writeError: (line) => errors.push(line),
      },
      packageCommandRunner: stubClaudeProviderPackage(packageCommands),
      skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
      skillsCliProcessRunner: async (commandName, args) => {
        skillsCalls.push({ command: commandName, args });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(skillsCalls).toHaveLength(0);
    expect(packageCommands).toHaveLength(1);
    expect(packageCommands[0]?.args).toContain("@trailstep/provider-claude");
    expect(await readJson(resolve(cwd, ".trailstep", "config-local.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      providers: expectedClaudeProviderConfig(),
      agents: { default: [{ provider: "claude" }] },
    });
    await expect(stat(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(lines).toContain(
      "Register the TrailStep MCP server manually by running this command in a terminal:",
    );
    expect(lines.some((line) => line.startsWith("npx add-mcp"))).toBe(true);
  });

  it("init --yes --scope project writes project config and succeeds with a throwing prompts stub", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    const command = resolveCommand(["init", "--yes", "--scope", "project"]);
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const lines: string[] = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--yes", "--scope", "project"]) as never,
      {
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        prompts: throwingPrompts(),
        packageCommandRunner: stubClaudeProviderPackage(packageCommands),
      },
    );

    expect(exitCode).toBe(0);
    expect(packageCommands).toHaveLength(1);
    expect(packageCommands[0]?.args).toContain("@trailstep/provider-claude");
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      providers: expectedClaudeProviderConfig(),
      agents: { default: [{ provider: "claude" }] },
    });
    await expect(stat(resolve(cwd, ".trailstep", "config-local.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(lines).toContain(
      "Register the TrailStep MCP server manually by running this command in a terminal:",
    );
    expect(lines.some((line) => line.startsWith("npx add-mcp"))).toBe(true);
    expect(lines.some((line) => line.includes("--global") || line.includes(" -g"))).toBe(false);
  });

  it("preserves existing storage.lifecycle.cleaners and omits them when absent", async ({
    task,
  }) => {
    const cleaners = [
      { ref: "./fixtures/cleaner.mjs#clean", options: { keep: true }, timeoutMs: 5000 },
    ];
    const preservedCwd = join(TEST_ROOT, `${task.id}-cleaners-preserved-${randomUUID()}`);
    await mkdir(preservedCwd, { recursive: true });
    await markProjectRoot(preservedCwd);
    await mkdir(resolve(preservedCwd, ".trailstep"), { recursive: true });
    await writeFile(
      resolve(preservedCwd, ".trailstep", "config.json"),
      `${JSON.stringify({ storage: { lifecycle: { cleaners } } }, null, 2)}\n`,
      "utf8",
    );
    const preservedCommand = resolveCommand(["init", "--yes", "--scope", "project"]);
    const preservedCode = await preservedCommand.run(
      preservedCommand.parseArgs(["init", "--yes", "--scope", "project"]) as never,
      {
        cwd: preservedCwd,
        homeDir: join(preservedCwd, "home"),
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: stubClaudeProviderPackage([]),
      },
    );
    expect(preservedCode).toBe(0);
    expect(await readJson(resolve(preservedCwd, ".trailstep", "config.json"))).toMatchObject({
      storage: { lifecycle: { cleaners } },
    });

    const omittedCwd = join(TEST_ROOT, `${task.id}-cleaners-omitted-${randomUUID()}`);
    await mkdir(omittedCwd, { recursive: true });
    await markProjectRoot(omittedCwd);
    const omittedCommand = resolveCommand(["init", "--yes", "--scope", "project"]);
    const omittedCode = await omittedCommand.run(
      omittedCommand.parseArgs(["init", "--yes", "--scope", "project"]) as never,
      {
        cwd: omittedCwd,
        homeDir: join(omittedCwd, "home"),
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: stubClaudeProviderPackage([]),
      },
    );
    expect(omittedCode).toBe(0);
    const omitted = (await readJson(resolve(omittedCwd, ".trailstep", "config.json"))) as {
      readonly storage?: { readonly lifecycle?: Record<string, unknown> };
    };
    expect(omitted.storage?.lifecycle).toEqual(DEFAULT_STORAGE_LIFECYCLE_CONFIG);
    expect(omitted.storage?.lifecycle).not.toHaveProperty("cleaners");
  });

  it("init --yes installs skills only with --install-skill", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    await mkdir(resolve(cwd, ".claude"), { recursive: true });
    const command = resolveCommand(["init", "--yes", "--scope", "project", "--install-skill"]);
    const packageCommands: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const skillsCalls: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await command.run(
      command.parseArgs(["init", "--yes", "--scope", "project", "--install-skill"]) as never,
      {
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: throwingPrompts(),
        packageCommandRunner: stubClaudeProviderPackage(packageCommands),
        skillsCliResolver: async () => "/repo/node_modules/skills/dist/index.js",
        skillsCliProcessRunner: async (commandName, args) => {
          skillsCalls.push({ command: commandName, args });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(skillsCalls).toHaveLength(2);
    expect(
      skillsCalls.every(
        (call) => call.args.includes("--agent") && call.args.includes("claude-code"),
      ),
    ).toBe(true);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      skillInstallations: {
        trailstep: await packagedSkillMarker("project"),
        "trailstep-authoring": await packagedAuthoringSkillMarker("project"),
      },
    });
  });

  it("main rejects init without --yes on a non-TTY before any prompts or writes", async ({
    task,
  }) => {
    for (const argv of [["init"], ["init", "--scope", "project"]]) {
      const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
      await mkdir(cwd, { recursive: true });
      await markProjectRoot(cwd);
      const lines: string[] = [];
      const errors: string[] = [];
      vi.mocked(clackPrompts.select).mockClear();
      vi.mocked(clackPrompts.confirm).mockClear();

      const exitCode = await main({
        argv,
        stdin: { isTTY: false },
        cwd,
        homeDir: join(cwd, "home"),
        env: {},
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      });

      expect(exitCode).toBe(1);
      expect(errors.join("\n")).toContain(INIT_REQUIRES_YES_MESSAGE);
      expect(lines).toEqual([]);
      await expect(stat(resolve(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(clackPrompts.select).not.toHaveBeenCalled();
      expect(clackPrompts.confirm).not.toHaveBeenCalled();
    }
  });

  it("main uses terminal prompts only when stdin is a TTY", async ({ task }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    await seedTestProviderConfig(resolve(cwd, ".trailstep", "config.json"));
    vi.mocked(clackPrompts.select).mockReset();
    vi.mocked(clackPrompts.confirm).mockReset();
    vi.mocked(clackPrompts.select).mockImplementation(async (request) => {
      switch (request.message) {
        case "Provider":
          return "claude";
        case "Model override":
          return "Use provider default";
        case "Reasoning/thinking override":
          return "Use provider default";
        default:
          if (request.message.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${request.message}`);
      }
    });
    vi.mocked(clackPrompts.confirm).mockImplementation(async (request) => {
      switch (request.message) {
        case "Configure another agent?":
          return false;
        case "Install the TrailStep usage and authoring skills?":
          return false;
        default:
          if (request.message.startsWith("Register the TrailStep MCP server")) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${request.message}`);
      }
    });
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["init", "--scope", "project"],
      stdin: { isTTY: true },
      cwd,
      homeDir: join(cwd, "home"),
      env: {},
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(clackPrompts.select).toHaveBeenCalled();
    expect(clackPrompts.confirm).toHaveBeenCalled();
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude" }] },
    });
  });

  it("main non-TTY ignores clack prompts and explicit prompts injection still drives interactive init", async ({
    task,
  }) => {
    const nonTtyCwd = join(TEST_ROOT, `${task.id}-${randomUUID()}-non-tty`);
    await mkdir(nonTtyCwd, { recursive: true });
    await markProjectRoot(nonTtyCwd);
    vi.mocked(clackPrompts.select).mockReset();
    vi.mocked(clackPrompts.confirm).mockReset();
    const errors: string[] = [];

    const headlessExit = await main({
      argv: ["init", "--yes", "--scope", "project"],
      stdin: { isTTY: false },
      cwd: nonTtyCwd,
      homeDir: join(nonTtyCwd, "home"),
      env: {},
      prompts: undefined,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: stubClaudeProviderPackage([]),
    });

    expect(headlessExit).toBe(0);
    expect(errors).toEqual([]);
    expect(clackPrompts.select).not.toHaveBeenCalled();
    expect(clackPrompts.confirm).not.toHaveBeenCalled();

    const injectedCwd = join(TEST_ROOT, `${task.id}-${randomUUID()}-injected`);
    await mkdir(injectedCwd, { recursive: true });
    await markProjectRoot(injectedCwd);
    await seedTestProviderConfig(resolve(injectedCwd, ".trailstep", "config.json"));
    const promptCalls: string[] = [];
    const injectedExit = await main({
      argv: ["init", "--scope", "project"],
      stdin: { isTTY: false },
      cwd: injectedCwd,
      homeDir: join(injectedCwd, "home"),
      env: {},
      prompts: {
        async text(prompt) {
          promptCalls.push(`text:${prompt}`);
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
        async select(prompt) {
          promptCalls.push(`select:${prompt}`);
          if (prompt === "Provider") {
            return "claude";
          }
          if (prompt === "Model override") {
            return "Use provider default";
          }
          if (prompt === "Reasoning/thinking override") {
            return "Use provider default";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        async confirm(prompt) {
          promptCalls.push(`confirm:${prompt}`);
          if (
            prompt === "Configure another agent?" ||
            prompt === "Install the TrailStep usage and authoring skills?" ||
            prompt.startsWith("Register the TrailStep MCP server")
          ) {
            return false;
          }
          throw new Error(`Unexpected confirm prompt: ${prompt}`);
        },
      },
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(injectedExit).toBe(0);
    expect(promptCalls).toContain("select:Provider");
    expect(await readJson(resolve(injectedCwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      agents: { default: [{ provider: "claude" }] },
    });
  });

  it("main end-to-end init --yes --scope project on non-TTY writes config and exits 0", async ({
    task,
  }) => {
    const cwd = join(TEST_ROOT, `${task.id}-${randomUUID()}`);
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(cwd);
    const files: string[] = [];
    const errors: string[] = [];
    vi.mocked(clackPrompts.select).mockClear();
    vi.mocked(clackPrompts.confirm).mockClear();

    const exitCode = await main({
      argv: ["init", "--yes", "--scope", "project"],
      stdin: { isTTY: false },
      cwd,
      homeDir: join(cwd, "home"),
      env: {},
      io: {
        writeLine: (line) => files.push(line),
        writeError: (line) => errors.push(line),
      },
      packageCommandRunner: stubClaudeProviderPackage([]),
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(files).toContain(
      "Register the TrailStep MCP server manually by running this command in a terminal:",
    );
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      storage: { lifecycle: DEFAULT_STORAGE_LIFECYCLE_CONFIG },
      providers: expectedClaudeProviderConfig(),
      agents: { default: [{ provider: "claude" }] },
    });
    expect(clackPrompts.select).not.toHaveBeenCalled();
    expect(clackPrompts.confirm).not.toHaveBeenCalled();
  });
});
