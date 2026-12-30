import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isRecord } from "@trailstep/core";
import { describe, expect, it } from "vitest";
import { main } from "../../../../../invocation/invocation.js";
import { tmpProject as createTmpDir } from "../../../../../test-support/isolated.js";
import {
  TEST_CUSTOM_PROVIDERS,
  withTestCustomProviders,
} from "../../../../../test-support/provider-fixtures.js";
import type { TrailStepCliPrompts } from "../../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../../command-contract/command-contract.js";
import { resolveCommand } from "../../../registry/command-registry.js";

const TEST_ROOT = createTmpDir("trailstep-agents-command-tests-");

function tmpDir(task: { readonly id: string }): string {
  return join(TEST_ROOT, `${task.id}-${randomUUID()}`);
}

async function readJson(path: string): Promise<unknown> {
  return stripTestCustomProviders(JSON.parse(await readFile(path, "utf8")) as unknown);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  const valueToWrite =
    (path.endsWith(join(".trailstep", "config.json")) ||
      path.endsWith(join(".trailstep", "config-local.json"))) &&
    isRecord(value)
      ? withTestCustomProviders(value)
      : value;
  await writeFile(path, `${JSON.stringify(valueToWrite, null, 2)}\n`, "utf8");
}

function stripTestCustomProviders(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.customProviders)) {
    return value;
  }

  const customProviders = { ...value.customProviders };
  for (const key of Object.keys(TEST_CUSTOM_PROVIDERS)) {
    delete customProviders[key];
  }
  const stripped = { ...value };
  if (Object.keys(customProviders).length === 0) {
    delete stripped.customProviders;
  } else {
    stripped.customProviders = customProviders;
  }
  return stripped;
}

function scriptedPrompts(
  answers: readonly string[],
  history: { readonly prompt: string; readonly choices: readonly string[] }[],
): TrailStepCliPrompts {
  const queue = [...answers];
  return {
    async select(prompt, choices) {
      history.push({ prompt, choices });
      const answer = queue.shift();
      if (answer === undefined) {
        throw new Error(`No scripted answer for ${prompt}`);
      }
      return answer;
    },
    async text(prompt) {
      const answer = queue.shift();
      if (answer === undefined) {
        throw new Error(`No scripted text answer for ${prompt}`);
      }
      return answer;
    },
  };
}

const CUSTOM_PROVIDER_DEFAULT_SETUP = [
  "custom",
  "local-agent",
  "agent-bin",
  "Prompt file path ({{promptFile}})",
  "Output file path ({{outputFile}})",
  "no",
  "no",
  "no",
  "",
] as const;

const CUSTOM_PROVIDER_DEFAULT_CONFIG = {
  binary: "agent-bin",
  args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
  model: { supported: false },
  thinking: { supported: false },
} as const;

describe("agentsCommand", () => {
  it("exits non-zero and leaves the file unchanged when the target scope config is unreadable", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, ".trailstep"), { recursive: true });
    const configPath = resolve(cwd, ".trailstep", "config.json");
    const brokenRaw = "{ this is not json\n";
    await writeFile(configPath, brokenRaw, "utf8");
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["agents", "set", "foo", "--provider", "pi", "--scope", "project"],
      cwd,
      homeDir: join(cwd, "home"),
      env: {},
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain(configPath);
    await expect(readFile(configPath, "utf8")).resolves.toBe(brokenRaw);
  });

  it("routes agents set and replaces the selected project agent with one literal target", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const command = resolveCommand([
      "agents",
      "set",
      "reviewer",
      "--provider",
      "claude",
      "--model",
      "sonnet",
      "--scope",
      "project",
    ]);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {});

    const exitCode = await command.run(
      command.parseArgs([
        "agents",
        "set",
        "reviewer",
        "--provider",
        "claude",
        "--model",
        "sonnet",
        "--scope",
        "project",
      ]) as never,
      { cwd, io: { writeLine: () => undefined, writeError: () => undefined } },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("routes agents set without --model and writes a provider-default target", async ({ task }) => {
    const cwd = tmpDir(task);
    const command = resolveCommand([
      "agents",
      "set",
      "reviewer",
      "--provider",
      "claude",
      "--scope",
      "project",
    ]);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {});

    const exitCode = await command.run(
      command.parseArgs([
        "agents",
        "set",
        "reviewer",
        "--provider",
        "claude",
        "--scope",
        "project",
      ]) as never,
      { cwd, io: { writeLine: () => undefined, writeError: () => undefined } },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { reviewer: [{ provider: "claude" }] },
    });
  });

  it("omits blank set model overrides and provider-default thinking", async ({ task }) => {
    const cwd = tmpDir(task);
    const command = resolveCommand([
      "agents",
      "set",
      "reviewer",
      "--provider",
      "claude",
      "--model",
      "   ",
      "--thinking",
      "none",
      "--scope",
      "project",
    ]);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {});

    const exitCode = await command.run(
      command.parseArgs([
        "agents",
        "set",
        "reviewer",
        "--provider",
        "claude",
        "--model",
        "   ",
        "--thinking",
        "none",
        "--scope",
        "project",
      ]) as never,
      { cwd, io: { writeLine: () => undefined, writeError: () => undefined } },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { reviewer: [{ provider: "claude" }] },
    });
  });

  it("rejects set when required flags or thinking values are invalid", async ({ task }) => {
    const cwd = tmpDir(task);
    const command = resolveCommand(["agents"]);

    expect(() => command.parseArgs(["agents", "set", "reviewer", "--scope", "project"])).toThrow(
      CliUsageError,
    );
    expect(() =>
      command.parseArgs([
        "agents",
        "set",
        "reviewer",
        "--provider",
        "claude",
        "--model",
        "sonnet",
        "--thinking",
        "huge",
        "--scope",
        "project",
      ]),
    ).toThrow(CliUsageError);

    await expect(readJson(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("starts first-agent setup wizard when the selected scope has no configured agents", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {});

    const exitCode = await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        ["project", "claude", "Use provider default", "Use provider default"],
        selections,
      ),
    });

    expect(exitCode).toBe(0);
    expect(selections.map((entry) => entry.prompt)).toEqual([
      "Scope",
      "Provider",
      "Model override",
      "Reasoning/thinking override",
    ]);
    expect(selections.some((entry) => entry.choices.includes("+ Create new agent"))).toBe(false);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { default: [{ provider: "claude" }] },
    });
  });

  it("first-agent setup wizard writes custom provider config from agents command", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {});

    const exitCode = await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "custom",
          "local-agent",
          "agent-bin",
          "Prompt file path ({{promptFile}})",
          "Output file path ({{outputFile}})",
          "no",
          "no",
          "no",
          "",
        ],
        selections,
      ),
    });

    expect(exitCode).toBe(0);
    expect(selections.map((entry) => entry.prompt)).toEqual([
      "Scope",
      "Provider",
      "Prompt input style",
      "Output style",
      "Custom provider supports interactive steps?",
      "Custom provider supports model overrides?",
      "Custom provider supports thinking overrides?",
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: {
        "local-agent": {
          binary: "agent-bin",
          args: ["--prompt-file", "{{promptFile}}", "--output-file", "{{outputFile}}"],
          model: { supported: false },
          thinking: { supported: false },
        },
      },
      agents: { default: [{ provider: "local-agent" }] },
    });
  });

  it("shows project raw medium as dash even when user scope defines medium", async ({ task }) => {
    const cwd = tmpDir(task);
    const homeDir = join(cwd, "home");
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
    await writeJson(resolve(homeDir, ".trailstep", "config.json"), {
      agents: { medium: [{ provider: "claude", model: "sonnet" }] },
    });
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);

    const exitCode = await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(["project", "Done"], selections),
    });

    expect(exitCode).toBe(0);
    expect(selections[0]?.choices).toEqual(["local", "project", "global"]);
    expect(selections[1]?.choices).toContain("medium — ----");
  });

  it("creates a project-scope workflow one-off for a declared workflow role dash row", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      workflows: { project: { release: "./workflows/release.mjs" } },
    });
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);

    const exitCode = await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ----",
          "Create inline one-off",
          "claude",
          "Type manually",
          "sonnet",
          "Use provider default",
          "Save as one-off",
        ],
        selections,
      ),
    });

    expect(exitCode).toBe(0);
    expect(selections[1]?.choices).toContain("workflow release reviewer — ----");
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ provider: "claude", model: "sonnet" }] } },
      },
    });
  });

  it("creates a named agent from a workflow role dash row and points the role at it", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      workflows: { project: { release: "./workflows/release.mjs" } },
    });
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);

    const exitCode = await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ----",
          "Use named agent",
          "+ Create new agent",
          "release-reviewer",
          "claude",
          "Type manually",
          "sonnet",
          "Use provider default",
          "Save as new permanent agent",
        ],
        selections,
      ),
    });

    expect(exitCode).toBe(0);
    expect(selections.find((entry) => entry.prompt === "Named agent")?.choices[0]).toBe(
      "+ Create new agent",
    );
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: {
        default: [{ provider: "claude", model: "sonnet" }],
        "release-reviewer": [{ provider: "claude", model: "sonnet" }],
      },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ ref: "release-reviewer" }] } },
      },
    });
  });

  it("blocks delete when any raw scope file refers to the agent and leaves the entry unchanged", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const homeDir = join(cwd, "home");
    const projectConfigPath = resolve(cwd, ".trailstep", "config.json");
    await writeJson(projectConfigPath, {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
    await writeJson(resolve(homeDir, ".trailstep", "config.json"), {
      workflows: { release: { reviewer: [{ ref: "reviewer" }] } },
    });

    const command = resolveCommand(["agents", "delete", "reviewer", "--scope", "project"]);

    await expect(
      command.run(
        command.parseArgs(["agents", "delete", "reviewer", "--scope", "project"]) as never,
        { cwd, homeDir, io: { writeLine: () => undefined, writeError: () => undefined } },
      ),
    ).rejects.toThrow("global: workflows.release.reviewer[0]");
    expect(await readJson(projectConfigPath)).toEqual({
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
  });

  it("edits, renames, and deletes named-agent rows from the interactive project scope", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "reviewer — one-off claude/sonnet",
          "Edit",
          "Edit item 1 — one-off claude/sonnet",
          "codex",
          "Type manually",
          "gpt-5",
          "Use provider default",
          "Done",
          "Save to original",
        ],
        [],
      ),
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { reviewer: [{ provider: "codex", model: "gpt-5" }] },
    });

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        ["project", "reviewer — one-off codex/gpt-5", "Rename", "auditor", "Save to original"],
        [],
      ),
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { auditor: [{ provider: "codex", model: "gpt-5" }] },
    });

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        ["project", "auditor — one-off codex/gpt-5", "Delete", "Save to original"],
        [],
      ),
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({ agents: {} });
  });

  it("persists custom provider config when editing a named-agent item to custom", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "reviewer — one-off claude/sonnet",
          "Edit",
          "Edit item 1 — one-off claude/sonnet",
          ...CUSTOM_PROVIDER_DEFAULT_SETUP,
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: { "local-agent": CUSTOM_PROVIDER_DEFAULT_CONFIG },
      agents: { reviewer: [{ provider: "local-agent" }] },
    });
  });

  it("blocks interactive named-agent delete when a workflow role still refers to it", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
      workflows: { release: { agents: { reviewer: [{ ref: "reviewer" }] } } },
    });
    const command = resolveCommand(["agents"]);

    await expect(
      command.run(command.parseArgs(["agents"]) as never, {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: scriptedPrompts(["project", "reviewer — one-off claude/sonnet", "Delete"], []),
      }),
    ).rejects.toThrow("Cannot delete agent reviewer");
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
      workflows: { release: { agents: { reviewer: [{ ref: "reviewer" }] } } },
    });
  });

  it("creates a named agent from the interactive create row only when save is confirmed", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "+ Create new agent",
          "draft",
          "claude",
          "Type manually",
          "sonnet",
          "Use provider default",
          "Discard",
        ],
        [],
      ),
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "+ Create new agent",
          "reviewer",
          "claude",
          "Type manually",
          "opus",
          "high",
          "Save as new permanent agent",
        ],
        [],
      ),
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      agents: {
        default: [{ provider: "claude", model: "sonnet" }],
        reviewer: [{ provider: "claude", model: "opus", thinking: "high" }],
      },
    });
  });

  it("updates workflow role ref rows by editing the referenced agent, removing, and replacing the override", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        reviewer: [{ provider: "claude", model: "sonnet" }],
        auditor: [{ provider: "gemini", model: "pro" }],
      },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ ref: "reviewer" }] } },
      },
    });
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ref reviewer",
          "Edit referenced shared agent",
          "Edit item 1 — one-off claude/sonnet",
          "codex",
          "Type manually",
          "gpt-5",
          "Use provider default",
          "Done",
          "Save to original (shared, affects every other referrer)",
        ],
        [],
      ),
    });
    let config = await readJson(resolve(cwd, ".trailstep", "config.json"));
    expect(config).toMatchObject({
      agents: { reviewer: [{ provider: "codex", model: "gpt-5" }] },
    });

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ref reviewer",
          "Remove override",
          "Save to original (shared, affects every other referrer)",
        ],
        [],
      ),
    });
    config = await readJson(resolve(cwd, ".trailstep", "config.json"));
    expect(config).toMatchObject({ workflows: { release: { agents: {} } } });

    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      ...(config as Record<string, unknown>),
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ ref: "reviewer" }] } },
      },
    });
    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ref reviewer",
          "Replace override",
          "Use named agent",
          "auditor",
          "Save to original (shared, affects every other referrer)",
        ],
        selections,
      ),
    });
    expect(selections.map((entry) => entry.choices)).toContainEqual([
      "Save to original (shared, affects every other referrer)",
      "Create new agent (fork — only this role repoints)",
      "Save as just a workflow agent (detach to one-off)",
      "Discard",
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      workflows: { release: { agents: { reviewer: [{ ref: "auditor" }] } } },
    });
  });

  it("updates workflow inline one-off rows by editing, removing, and replacing the override", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ provider: "claude", model: "haiku" }] } },
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — one-off claude/haiku",
          "Edit inline one-off",
          "Edit item 1 — one-off claude/haiku",
          "gemini",
          "Type manually",
          "pro",
          "Done",
          "Save to original (update one-off in place)",
        ],
        [],
      ),
    });
    let config = await readJson(resolve(cwd, ".trailstep", "config.json"));
    expect(config).toMatchObject({
      workflows: {
        release: { agents: { reviewer: [{ provider: "gemini", model: "pro" }] } },
      },
    });

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — one-off gemini/pro",
          "Replace override",
          "Use named agent",
          "reviewer",
          "Save as one-off",
        ],
        [],
      ),
    });
    config = await readJson(resolve(cwd, ".trailstep", "config.json"));
    expect(config).toMatchObject({
      workflows: { release: { agents: { reviewer: [{ ref: "reviewer" }] } } },
    });

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ref reviewer",
          "Remove override",
          "Save to original (shared, affects every other referrer)",
        ],
        [],
      ),
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      workflows: { release: { agents: {} } },
    });
  });

  it("persists custom provider config when editing an inline workflow role item to custom", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ provider: "claude", model: "haiku" }] } },
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — one-off claude/haiku",
          "Edit inline one-off",
          "Edit item 1 — one-off claude/haiku",
          ...CUSTOM_PROVIDER_DEFAULT_SETUP,
          "Done",
          "Save to original (update one-off in place)",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: { "local-agent": CUSTOM_PROVIDER_DEFAULT_CONFIG },
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ provider: "local-agent" }] } },
      },
    });
  });

  it("adds a fallback ref item to an inline workflow role one-off via the items-list flow", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { fallback: [{ provider: "gemini", model: "pro" }] },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ provider: "claude", model: "haiku" }] } },
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — one-off claude/haiku",
          "Edit inline one-off",
          "Add item",
          "Pick existing agent",
          "fallback",
          "Done",
          "Save to original (update one-off in place)",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      workflows: {
        release: {
          agents: {
            reviewer: [{ provider: "claude", model: "haiku" }, { ref: "fallback" }],
          },
        },
      },
    });
  });

  it("forks a workflow ref edit into a new named agent and repoints only that role", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { shared: [{ provider: "claude", model: "sonnet" }] },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ ref: "shared" }] } },
      },
    });
    const selections: { readonly prompt: string; readonly choices: readonly string[] }[] = [];
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "workflow release reviewer — ref shared",
          "Edit referenced shared agent",
          "Edit item 1 — one-off claude/sonnet",
          "codex",
          "Type manually",
          "gpt-5",
          "Use provider default",
          "Done",
          "Create new agent (fork — only this role repoints)",
          "release-reviewer",
        ],
        selections,
      ),
    });

    expect(selections.map((entry) => entry.choices)).toContainEqual([
      "Save to original (shared, affects every other referrer)",
      "Create new agent (fork — only this role repoints)",
      "Save as just a workflow agent (detach to one-off)",
      "Discard",
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      agents: {
        shared: [{ provider: "claude", model: "sonnet" }],
        "release-reviewer": [{ provider: "codex", model: "gpt-5" }],
      },
      workflows: { release: { agents: { reviewer: [{ ref: "release-reviewer" }] } } },
    });
  });

  it("edits one item in a multi-item named-agent entry without replacing the whole list", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        chain: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
        base: [{ provider: "gemini", model: "pro" }],
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "chain — one-off claude/sonnet",
          "Edit",
          "Edit item 1 — one-off claude/sonnet",
          "codex",
          "Type manually",
          "gpt-5",
          "Use provider default",
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      agents: {
        chain: [{ provider: "codex", model: "gpt-5" }, { ref: "base" }],
      },
    });
  });

  it("renames the selected entry and refs across local, project, and global without changing literal providers", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const homeDir = join(cwd, "home");
    await writeJson(resolve(cwd, ".trailstep", "config-local.json"), {
      agents: { local: [{ ref: "reviewer" }] },
    });
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      customProviders: { reviewer: { binary: "reviewer" } },
      agents: {
        reviewer: [{ provider: "claude", model: "sonnet" }],
        providerNamedReviewer: [{ provider: "reviewer", model: "local" }],
      },
    });
    await writeJson(resolve(homeDir, ".trailstep", "config.json"), {
      workflows: { release: { reviewer: [{ ref: "reviewer" }] } },
    });

    const command = resolveCommand([
      "agents",
      "rename",
      "reviewer",
      "auditor",
      "--scope",
      "project",
    ]);
    const exitCode = await command.run(
      command.parseArgs(["agents", "rename", "reviewer", "auditor", "--scope", "project"]) as never,
      { cwd, homeDir, io: { writeLine: () => undefined, writeError: () => undefined } },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config-local.json"))).toEqual({
      agents: { local: [{ ref: "auditor" }] },
    });
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: { reviewer: { binary: "reviewer" } },
      agents: {
        providerNamedReviewer: [{ provider: "reviewer", model: "local" }],
        auditor: [{ provider: "claude", model: "sonnet" }],
      },
    });
    expect(await readJson(resolve(homeDir, ".trailstep", "config.json"))).toEqual({
      workflows: { release: { reviewer: [{ ref: "auditor" }] } },
    });
  });

  it("adds a second fallback item to a single-item named-agent entry, picking an existing agent as a ref", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        reviewer: [{ provider: "claude", model: "sonnet" }],
        base: [{ provider: "gemini", model: "pro" }],
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "reviewer — one-off claude/sonnet",
          "Edit",
          "Add item",
          "Pick existing agent",
          "base",
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      agents: {
        reviewer: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
      },
    });
  });

  it("persists custom provider config when adding a custom item to a named-agent entry", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "reviewer — one-off claude/sonnet",
          "Edit",
          "Add item",
          "Create new",
          ...CUSTOM_PROVIDER_DEFAULT_SETUP,
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: { "local-agent": CUSTOM_PROVIDER_DEFAULT_CONFIG },
      agents: {
        reviewer: [{ provider: "claude", model: "sonnet" }, { provider: "local-agent" }],
      },
    });
  });

  it("reorders items in a multi-item named-agent entry", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        chain: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
        base: [{ provider: "gemini", model: "pro" }],
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "chain — one-off claude/sonnet",
          "Edit",
          "Move item 1 down",
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      agents: {
        chain: [{ ref: "base" }, { provider: "claude", model: "sonnet" }],
      },
    });
  });

  it("persists custom provider config when drilling into and editing a ref item", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        chain: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
        base: [{ provider: "gemini", model: "pro" }],
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "chain — one-off claude/sonnet",
          "Edit",
          "Edit item 2 — ref base",
          "Edit item 1 — one-off gemini/pro",
          ...CUSTOM_PROVIDER_DEFAULT_SETUP,
          "Done",
          "Save to original",
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: { "local-agent": CUSTOM_PROVIDER_DEFAULT_CONFIG },
      agents: {
        chain: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
        base: [{ provider: "local-agent" }],
      },
    });
  });

  it("drills into a ref item inside a chain and edits the referenced agent directly", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        chain: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
        base: [{ provider: "gemini", model: "pro" }],
      },
    });
    const command = resolveCommand(["agents"]);

    await command.run(command.parseArgs(["agents"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: scriptedPrompts(
        [
          "project",
          "chain — one-off claude/sonnet",
          "Edit",
          "Edit item 2 — ref base",
          "Edit item 1 — one-off gemini/pro",
          "codex",
          "Type manually",
          "gpt-5",
          "Use provider default",
          "Done",
          "Save to original",
          "Done",
          "Save to original",
        ],
        [],
      ),
    });

    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      agents: {
        chain: [{ provider: "claude", model: "sonnet" }, { ref: "base" }],
        base: [{ provider: "codex", model: "gpt-5" }],
      },
    });
  });

  it("explains a single agent entry with resolved ref chains and referrers", async ({ task }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        reviewer: [{ ref: "base" }],
        base: [{ provider: "claude", model: "sonnet" }],
      },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ ref: "reviewer" }] } },
      },
    });
    const lines: string[] = [];
    const command = resolveCommand(["agents", "explain", "reviewer", "--scope", "project"]);

    const exitCode = await command.run(
      command.parseArgs(["agents", "explain", "reviewer", "--scope", "project"]) as never,
      {
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: () => undefined,
        },
      },
    );

    expect(exitCode).toBe(0);
    const output = lines.join("\n");
    expect(output).toContain("Agent reviewer (project)");
    expect(output).toContain("ref base -> provider claude, model sonnet");
    expect(output).toContain("Used by:");
    expect(output).toContain("workflows.release.agents.reviewer");
  });

  it("explains the merged effective agent config without requiring --scope", async ({ task }) => {
    const cwd = tmpDir(task);
    const homeDir = join(cwd, "home");
    await writeJson(resolve(homeDir, ".trailstep", "config.json"), {
      agents: { reviewer: [{ provider: "claude", model: "opus" }] },
    });
    await writeJson(resolve(cwd, ".trailstep", "config-local.json"), {
      agents: { reviewer: [{ provider: "claude", model: "sonnet" }] },
    });
    const lines: string[] = [];
    const command = resolveCommand(["agents", "explain", "reviewer"]);

    const exitCode = await command.run(
      command.parseArgs(["agents", "explain", "reviewer"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    const output = lines.join("\n");
    expect(output).toContain("Agent reviewer (merged: global, local)");
    // Local wins the merge, so the explained entry is the effective one the runtime resolves.
    expect(output).toContain('Entry: [{"provider":"claude","model":"sonnet"}]');
  });

  it("explains workflow routing with configured targets/refs and final resolved targets", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' }, planner: { size: 'large' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      agents: {
        "release-reviewer": [{ provider: "claude", model: "sonnet" }],
        default: [{ provider: "gemini" }],
      },
      workflows: {
        project: { release: "./workflows/release.mjs" },
        release: { agents: { reviewer: [{ ref: "release-reviewer" }] } },
      },
    });
    const lines: string[] = [];
    const command = resolveCommand(["agents", "explain", "project/release"]);

    const exitCode = await command.run(
      command.parseArgs(["agents", "explain", "project/release"]) as never,
      {
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: () => undefined,
        },
      },
    );

    expect(exitCode).toBe(0);
    const output = lines.join("\n");
    expect(output).toContain("Workflow project/release");
    expect(output).toContain("Workflow id: release");
    expect(output).toContain("planner (size large)");
    expect(output).toContain("reviewer (size medium)");
    expect(output).toContain(
      "workflows.release.agents.reviewer: ref release-reviewer -> provider claude, model sonnet",
    );
    expect(output).toContain("agents.default: provider gemini");

    const reviewerSection = output.slice(output.indexOf("reviewer (size medium)"));
    const finalSection = reviewerSection.slice(reviewerSection.indexOf("Final targets:"));
    expect(finalSection).toContain("1. provider claude, model sonnet");
    expect(finalSection).toContain("2. provider gemini");
  });

  it("reports unavailable final targets for uncovered workflow roles and rejects unknown workflow refs", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await mkdir(resolve(cwd, "workflows"), { recursive: true });
    await writeFile(
      resolve(cwd, "workflows", "release.mjs"),
      "export default { id: 'release', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeJson(resolve(cwd, ".trailstep", "config.json"), {
      workflows: { project: { release: "./workflows/release.mjs" } },
    });
    const lines: string[] = [];
    const command = resolveCommand(["agents", "explain", "project/release"]);

    const exitCode = await command.run(
      command.parseArgs(["agents", "explain", "project/release"]) as never,
      {
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: () => undefined,
        },
      },
    );

    expect(exitCode).toBe(0);
    const output = lines.join("\n");
    expect(output).toContain("Configured targets/refs:");
    expect(output).toContain("none");
    expect(output).toContain("unavailable (no agent targets resolve for this role)");

    const unknownCommand = resolveCommand(["agents", "explain", "project/missing"]);
    await expect(
      unknownCommand.run(
        unknownCommand.parseArgs(["agents", "explain", "project/missing"]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
        },
      ),
    ).rejects.toThrow(CliUsageError);
  });
});
