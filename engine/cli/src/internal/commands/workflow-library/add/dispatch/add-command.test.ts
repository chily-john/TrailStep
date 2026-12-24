import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../../index.js";
import { TEST_CUSTOM_PROVIDERS } from "../../../../../test-support/provider-fixtures.js";
import { resolveWorkflowReference } from "../../../../workflows/resolution/resolution.js";
import { resolveCommand } from "../../../registry/command-registry.js";

const workflowSource = [
  "const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };",
  "export default { id: 'review', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
].join("\n");

const _describedNoInputWorkflowSource = [
  "export default {",
  "  id: 'review',",
  "  description: 'Review the active change set.',",
  "  start: () => ({ kind: 'done', output: {} })",
  "};",
].join("\n");

const reviewerAgentWorkflowSource = [
  "export default {",
  "  id: 'review',",
  "  agents: { reviewer: { size: 'medium', description: 'Review code' } },",
  "  start: () => ({ kind: 'done', output: {} })",
  "};",
].join("\n");

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * Strips the MCP registration offer output (whose manual command embeds
 * machine-specific absolute paths) from exact-output assertions.
 */
function filterMcpOfferLines(lines: readonly string[]): string[] {
  return lines.filter(
    (line) =>
      !line.startsWith("Register the TrailStep MCP server") && !line.startsWith("npx add-mcp"),
  );
}

describe("addCommand", () => {
  it("rejects the removed --project-skill and --user-skill flags as unknown options", () => {
    expect(() =>
      resolveCommand([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
        "--project-skill",
      ]).parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
        "--project-skill",
      ]),
    ).toThrow("Unknown option for trailstep add: --project-skill");

    expect(() =>
      resolveCommand(["add", "./workflows/review.mjs", "--user-skill"]).parseArgs([
        "add",
        "./workflows/review.mjs",
        "--user-skill",
      ]),
    ).toThrow("Unknown option for trailstep add: --user-skill");
  });

  it("plans a fresh package add dry-run without installing or writing files", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["add", "@acme/workflows@latest", "--scope", "project", "--dry-run"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => {
        throw new Error("package command runner should not be called during dry-run");
      },
    });

    expect(exitCode).toBe(0);
    const output = [...lines, ...errors].join("\n");
    expect(output).toContain("Dry run");
    expect(output).toContain("@acme/workflows@latest");
    expect(output).toContain("project");
    expect(output).toContain(cwd);
    await expect(stat(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(resolve(cwd, ".trailstep", "skills"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(resolve(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(resolve(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(resolve(cwd, "pnpm-lock.yaml"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(resolve(cwd, "node_modules", "@acme", "workflows"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(resolve(homeDir, ".trailstep", "packages"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reports blocking conflicts in package dry-run yes mode without mutation", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(configPath, {
      workflows: { project: { review: "./existing.mjs" } },
    });
    const beforeConfig = await readFile(configPath, "utf8");
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          release: "./index.mjs#releaseWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
        "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["add", "@acme/workflows@latest", "--yes", "--dry-run"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => {
        throw new Error("package command runner should not be called during dry-run");
      },
    });

    expect(exitCode).not.toBe(0);
    expect([...lines, ...errors].join("\n")).toMatch(/conflict|already exists/i);
    await expect(readFile(configPath, "utf8")).resolves.toBe(beforeConfig);
    await expect(readJson(join(packageDir, "package.json"))).resolves.toMatchObject({
      name: "@acme/workflows",
      version: "1.2.3",
    });
  });

  it("rejects direct workflow dry-run without writing config", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["add", "./workflows/review.mjs", "--scope", "project", "--dry-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).not.toBe(0);
    expect([...lines, ...errors].join("\n")).toMatch(/package-backed only/i);
    await expect(stat(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("prompts for scope only in a zero-flag add, deriving namespace and name", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const selectPrompts: string[] = [];
    const command = resolveCommand(["add", "./workflows/review.mjs"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "./workflows/review.mjs"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) selectPrompts.push(prompt);
            if (prompt.startsWith("Where should this workflow be registered?")) {
              expect(choices).toEqual(["local", "project", "global"]);
              return "project";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(selectPrompts).toEqual([
      "Where should this workflow be registered? (local = just you on this repo [default], project = shared with your team, global = across all your projects)",
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { review: resolve(cwd, "workflows/review.mjs") } },
    });
  });

  it("derives the name from workflow.id and skips namespace/name prompts for project scope", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand(["add", "./workflows/review.mjs", "--scope", "local"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "./workflows/review.mjs", "--scope", "local"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config-local.json"))).toEqual({
      workflows: { project: { review: resolve(cwd, "workflows/review.mjs") } },
    });
  });

  it("locks the printed manual MCP registration command to the resolved add scope", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const lines: string[] = [];
    const command = resolveCommand(["add", "./workflows/review.mjs", "--scope", "local"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "./workflows/review.mjs", "--scope", "local"]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      },
    );

    expect(exitCode).toBe(0);
    const manualCommand = lines.find((line) => line.startsWith("npx add-mcp"));
    expect(manualCommand).toBeDefined();
    expect(manualCommand?.endsWith("--gitignore")).toBe(true);
    expect(manualCommand).not.toContain("--global");
  });

  it("supports an explicit --name override without deriving from workflow.id", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "project",
      "--name",
      "custom-name",
    ]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--name",
        "custom-name",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { "custom-name": resolve(cwd, "workflows/review.mjs") } },
    });
  });

  it("rejects a workflow id containing a reserved character when no --name is given", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(
      join(cwd, "workflows", "review.mjs"),
      "export default { id: 'team/review', start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows/review.mjs", "--scope", "project"]);
    await expect(
      command.run(
        command.parseArgs(["add", "./workflows/review.mjs", "--scope", "project"]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
        },
      ),
    ).rejects.toThrow(/reserved character/);
  });

  it("registers a direct workflow path#export without duplicating the export suffix", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(
      join(cwd, "workflows", "multi.mjs"),
      [
        "const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };",
        "export const one = { id: 'one', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
        "export const two = { id: 'two', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
      ].join("\n"),
      "utf8",
    );

    const exitCode = await main({
      argv: ["add", "./workflows/multi.mjs#one", "--scope", "project", "--yes"],
      cwd,
      homeDir: join(cwd, "home"),
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toMatchObject({
      workflows: { project: { one: `${resolve(cwd, "workflows/multi.mjs")}#one` } },
    });
  });

  it("rejects an explicit --name or --namespace with reserved ref characters", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const errors: string[] = [];
    const exitCode = await main({
      argv: [
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "bad:ns",
        "--name",
        "review",
        "--yes",
      ],
      cwd,
      homeDir: join(cwd, "home"),
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain("reserved character");
  });

  it("rejects --namespace project combined with --scope global", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "global",
      "--namespace",
      "project",
      "--name",
      "review",
    ]);
    await expect(
      command.run(
        command.parseArgs([
          "add",
          "./workflows/review.mjs",
          "--scope",
          "global",
          "--namespace",
          "project",
          "--name",
          "review",
        ]) as never,
        {
          cwd,
          homeDir: cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
        },
      ),
    ).rejects.toThrow(/Namespace "project" is reserved/);
  });

  it("warns for a duplicate registration across project and local scope", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./workflows/existing.mjs" } },
    });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "local",
      "--name",
      "review",
    ]);
    const errors: string[] = [];
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "local",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      },
    );

    expect(exitCode).toBe(0);
    expect(errors).toContain(
      "Warning: skipped project/review because it already exists in project config. Use --force to replace it.",
    );
  });

  it("skips optional skill prompts in non-interactive add without skill flags", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "project",
      "--namespace",
      "acme",
      "--name",
      "review",
    ]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { review: resolve(cwd, "workflows/review.mjs") } },
    });
    await expect(stat(resolve(cwd, ".trailstep", "skills"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("does not prompt for optional skill choices in interactive add", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const prompts: string[] = [];
    const command = resolveCommand(["add", "./workflows/review.mjs"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "./workflows/review.mjs"]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) prompts.push(prompt);
            if (prompt.startsWith("Where should this workflow be registered?")) {
              expect(choices).toEqual(["local", "project", "global"]);
              return "project";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected prompt: ${prompt}`);
          },
          text: async (prompt) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(prompts).toEqual([
      "Where should this workflow be registered? (local = just you on this repo [default], project = shared with your team, global = across all your projects)",
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { review: resolve(cwd, "workflows/review.mjs") } },
    });
  });

  it("does not prompt for optional skill choices when registration details are provided", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const prompts: string[] = [];
    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "project",
      "--namespace",
      "acme",
      "--name",
      "review",
    ]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, _choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) prompts.push(prompt);
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected prompt: ${prompt}`);
          },
          text: async (prompt) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(prompts).toEqual([]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { review: resolve(cwd, "workflows/review.mjs") } },
    });
  });

  it("prompts for uncovered workflow roles after direct workflow registration", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
    });
    await writeFile(join(cwd, "workflows", "review.mjs"), reviewerAgentWorkflowSource, "utf8");

    const homeDir = join(cwd, "home");
    const prompts: string[] = [];
    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "project",
      "--namespace",
      "acme",
      "--name",
      "review",
    ]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) prompts.push(prompt);
            if (prompt.startsWith("Configure workflow role reviewer")) {
              expect(choices).toEqual(["Use named agent", "Create new agent", "Skip"]);
              return "Use named agent";
            }
            if (prompt === "Named agent for workflow role reviewer") {
              expect(choices).toContain("reviewerAgent");
              return "reviewerAgent";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(prompts[0]?.startsWith("Configure workflow role reviewer")).toBe(true);
    expect(prompts[1]).toBe("Named agent for workflow role reviewer");
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
      workflows: {
        acme: { review: resolve(cwd, "workflows/review.mjs") },
        review: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
      },
    });
  });

  it("prompts once for shared uncovered bulk role names and fans out the mapping", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
    });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', agents: { reviewer: { size: 'medium', description: 'Review code' } }, start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', agents: { reviewer: { size: 'medium', description: 'Review code' } }, start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const homeDir = join(cwd, "home");
    const prompts: string[] = [];
    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "*",
      ]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) prompts.push(prompt);
            if (prompt === "Configure workflow role reviewer (medium) — Review code") {
              expect(choices).toEqual(["Use named agent", "Create new agent", "Skip"]);
              return "Use named agent";
            }
            if (prompt === "Named agent for workflow role reviewer") {
              expect(choices).toContain("reviewerAgent");
              return "reviewerAgent";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(prompts).toEqual([
      "Configure workflow role reviewer (medium) — Review code",
      "Named agent for workflow role reviewer",
    ]);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
      workflows: {
        acme: {
          alpha: `${resolve(cwd, "workflows")}#alpha`,
          beta: `${resolve(cwd, "workflows")}#beta`,
        },
        alpha: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
        beta: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
      },
    });
  });

  it("does not prompt for skipped-conflict workflow roles", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
      workflows: { acme: { alpha: "./workflows/existing.mjs" } },
    });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', agents: { reviewer: { size: 'medium', description: 'Review code' } }, start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', agents: { reviewer: { size: 'medium', description: 'Review code' } }, start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const homeDir = join(cwd, "home");
    const prompts: string[] = [];
    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "*",
      ]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (
              prompt === "acme/alpha already exists in project config. What should TrailStep do?"
            ) {
              expect(choices).toEqual([
                "Replace existing registration",
                "Skip this workflow",
                "Cancel add",
              ]);
              return "Skip this workflow";
            }
            if (!prompt.startsWith("Register the TrailStep MCP server")) prompts.push(prompt);
            if (prompt === "Configure workflow role reviewer (medium) — Review code") {
              expect(choices).toEqual(["Use named agent", "Create new agent", "Skip"]);
              return "Use named agent";
            }
            if (prompt === "Named agent for workflow role reviewer") {
              return "reviewerAgent";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(prompts).toEqual([
      "Configure workflow role reviewer (medium) — Review code",
      "Named agent for workflow role reviewer",
    ]);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
      workflows: {
        acme: { alpha: "./workflows/existing.mjs", beta: `${resolve(cwd, "workflows")}#beta` },
        beta: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
      },
    });
  });

  it("dedupes role prompts by role name regardless of size", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
    });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', agents: { reviewer: { size: 'small', description: 'Review code' } }, start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', agents: { reviewer: { size: 'large', description: 'Review code' } }, start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const homeDir = join(cwd, "home");
    const prompts: string[] = [];
    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "*",
      ]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) prompts.push(prompt);
            if (prompt === "Configure workflow role reviewer (small) — Review code") {
              expect(choices).toEqual(["Use named agent", "Create new agent", "Skip"]);
              return "Use named agent";
            }
            if (prompt === "Named agent for workflow role reviewer") {
              return "reviewerAgent";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(prompts).toEqual([
      "Configure workflow role reviewer (small) — Review code",
      "Named agent for workflow role reviewer",
    ]);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: {
        reviewerAgent: [{ provider: "claude", model: "sonnet" }],
      },
      workflows: {
        acme: {
          alpha: `${resolve(cwd, "workflows")}#alpha`,
          beta: `${resolve(cwd, "workflows")}#beta`,
        },
        alpha: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
        beta: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
      },
    });
  });

  it("does not prompt for workflow roles covered by default fallback", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
    });
    await writeFile(join(cwd, "workflows", "review.mjs"), reviewerAgentWorkflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "project",
      "--namespace",
      "acme",
      "--name",
      "review",
    ]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: { default: [{ provider: "claude", model: "sonnet" }] },
      workflows: { acme: { review: resolve(cwd, "workflows/review.mjs") } },
    });
  });

  it("adds a direct workflow file to project config and preserves agent config", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      customProviders: {
        reviewer: { binary: "reviewer" },
      },
      agents: {
        reviewer: [{ provider: "reviewer" }],
      },
    });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "project",
      "--namespace",
      "acme",
      "--name",
      "review",
    ]);
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      version: 1,
      customProviders: {
        reviewer: { binary: "reviewer" },
      },
      agents: {
        reviewer: [{ provider: "reviewer" }],
      },
      workflows: { acme: { review: resolve(cwd, "workflows/review.mjs") } },
    });
    expect(filterMcpOfferLines(lines)).toEqual([
      `Registered acme/review -> ${resolve(cwd, "workflows/review.mjs")} in project config.`,
    ]);
    expect(errors).toEqual([]);
    // Retired per-workflow tool JSON generation writes no artifact on add.
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_review.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("registers a selected workflow from a direct source barrel", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "daily-note.ts"),
      [
        "const schema = { validate: () => true, diagnostics: () => [], assert: (value: unknown) => value, jsonSchema: { type: 'object' } };",
        "export const dailyNote = { id: 'dailyNote', inputShape: schema, start: (input: unknown) => ({ kind: 'done', output: input }) };",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(cwd, "workflows", "release.ts"),
      "export const release = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
      "utf8",
    );
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export { release } from './release.js';",
        "export { dailyNote } from './daily-note.js';",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand([
      "add",
      "./workflows",
      "--workflow",
      "dailyNote",
      "--scope",
      "project",
      "--namespace",
      "acme",
    ]);
    const lines: string[] = [];

    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--workflow",
        "dailyNote",
        "--scope",
        "project",
        "--namespace",
        "acme",
      ]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { dailyNote: `${resolve(cwd, "workflows")}#dailyNote` } },
    });
    expect(filterMcpOfferLines(lines)).toEqual([
      `Registered acme/dailyNote -> ${resolve(cwd, "workflows")}#dailyNote in project config.`,
    ]);
  });

  it("lists direct barrel workflow choices in alphabetical order", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const zebra = { id: 'zebra', start: () => ({ kind: 'done', output: {} }) };",
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, _choices) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Workflow");
            expect(choices).toEqual(["Select all", "alpha", "zebra"]);
            return ["zebra"];
          },
          text: async () => {
            throw new Error("Unexpected text prompt");
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { zebra: `${resolve(cwd, "workflows")}#zebra` } },
    });
  });

  it("adds a direct workflow file to local config without touching project config", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      customProviders: {
        reviewer: { binary: "reviewer" },
      },
      agents: {
        reviewer: [{ provider: "reviewer" }],
      },
    });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand([
      "add",
      "./workflows/review.mjs",
      "--scope",
      "local",
      "--namespace",
      "acme",
      "--name",
      "review",
    ]);
    const lines: string[] = [];

    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "local",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config-local.json"))).toEqual({
      workflows: { acme: { review: resolve(cwd, "workflows/review.mjs") } },
    });
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      version: 1,
      customProviders: {
        reviewer: { binary: "reviewer" },
      },
      agents: {
        reviewer: [{ provider: "reviewer" }],
      },
    });
    expect(filterMcpOfferLines(lines)).toEqual([
      `Registered acme/review -> ${resolve(cwd, "workflows/review.mjs")} in local config.`,
    ]);
  });

  it("defaults headless --yes adds without --scope to the local config", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const exitCode = await main({
      argv: ["add", "./workflows/review.mjs", "--yes"],
      cwd,
      homeDir: join(cwd, "home"),
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config-local.json"))).toEqual({
      workflows: { project: { review: resolve(cwd, "workflows/review.mjs") } },
    });
    // The shared config must stay untouched: a headless/agent run may not commit for the team.
    await expect(stat(join(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("writes the project config for headless --yes adds that pass --scope project", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const exitCode = await main({
      argv: ["add", "./workflows/review.mjs", "--scope", "project", "--yes"],
      cwd,
      homeDir: join(cwd, "home"),
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { review: resolve(cwd, "workflows/review.mjs") } },
    });
    await expect(stat(join(cwd, ".trailstep", "config-local.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("preserves existing workflow config objects while adding string registrations", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      version: 1,
      workflows: {
        release: { workingAgent: "builder", interactiveAgent: "reviewer", limits: { retries: 1 } },
        acme: { existing: "./workflows/existing.mjs" },
      },
    });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const command = resolveCommand(["add", "./workflows/review.mjs"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      version: 1,
      workflows: {
        release: { workingAgent: "builder", interactiveAgent: "reviewer", limits: { retries: 1 } },
        acme: {
          existing: "./workflows/existing.mjs",
          review: resolve(cwd, "workflows/review.mjs"),
        },
      },
    });
  });

  it("adds only the selected workflow from a bundle manifest", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-workflow-package");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          cleanup: "./index.mjs#cleanupWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };",
        "export const reviewWorkflow = { id: 'review', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
        "export const cleanupWorkflow = { id: 'cleanup', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./local-workflow-package"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./local-workflow-package",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
        "--workflow",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { review: `${resolve(cwd, "local-workflow-package")}#review` } },
    });
  });

  it("preserves bundle manifest order when listing add candidates", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-workflow-package");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          cleanup: "./index.mjs#cleanupWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
        "export const cleanupWorkflow = { id: 'cleanup', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./local-workflow-package"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./local-workflow-package",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "cleanup",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "cleanup"]);
            return ["cleanup"];
          },
          text: async () => {
            throw new Error("Unexpected text prompt");
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { cleanup: `${resolve(cwd, "local-workflow-package")}#cleanup` } },
    });
  });

  it("prompts for which workflow to register from a bundle manifest", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-workflow-package");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          cleanup: "./index.mjs#cleanupWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
        "export const cleanupWorkflow = { id: 'cleanup', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./local-workflow-package"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./local-workflow-package",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "cleanup",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, _choices) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "cleanup"]);
            return ["cleanup"];
          },
          text: async () => {
            throw new Error("Unexpected text prompt");
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { cleanup: `${resolve(cwd, "local-workflow-package")}#cleanup` } },
    });
  });

  it("prompts with Select all and registers all selected workflows", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-workflow-package");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          cleanup: "./index.mjs#cleanupWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
        "export const cleanupWorkflow = { id: 'cleanup', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./local-workflow-package"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./local-workflow-package",
        "--scope",
        "project",
        "--namespace",
        "acme",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, _choices) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "cleanup"]);
            return ["review", "cleanup"];
          },
          text: async () => {
            throw new Error("Unexpected text prompt");
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: {
        acme: {
          review: `${resolve(cwd, "local-workflow-package")}#review`,
          cleanup: `${resolve(cwd, "local-workflow-package")}#cleanup`,
        },
      },
    });
  });

  it("treats Select all as a submit-time override", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt) => {
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Workflow");
            expect(choices).toEqual(["Select all", "alpha", "beta"]);
            return ["Select all", "alpha"];
          },
          text: async () => {
            throw new Error("Unexpected text prompt");
          },
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: {
        acme: {
          alpha: `${resolve(cwd, "workflows")}#alpha`,
          beta: `${resolve(cwd, "workflows")}#beta`,
        },
      },
    });
  });

  it("registers all bundle workflows for --workflow '*'", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-workflow-package");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          cleanup: "./index.mjs#cleanupWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
        "export const cleanupWorkflow = { id: 'cleanup', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./local-workflow-package"]);
    const lines: string[] = [];
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./local-workflow-package",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "*",
      ]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: {
        acme: {
          review: `${resolve(cwd, "local-workflow-package")}#review`,
          cleanup: `${resolve(cwd, "local-workflow-package")}#cleanup`,
        },
      },
    });
    expect(lines).toContain("Summary: registered 2, skipped conflicts 0.");
  });

  it("registers a comma-separated direct barrel subset in source order", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', start: () => ({ kind: 'done', output: {} }) };",
        "export const gamma = { id: 'gamma', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "gamma,alpha",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: {
        acme: {
          alpha: `${resolve(cwd, "workflows")}#alpha`,
          gamma: `${resolve(cwd, "workflows")}#gamma`,
        },
      },
    });
  });

  it("allows --name for exactly one selected workflow", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "alpha",
        "--name",
        "custom",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { custom: `${resolve(cwd, "workflows")}#alpha` } },
    });
  });

  it("rejects --name for multiple selected workflows", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    await expect(
      command.run(
        command.parseArgs([
          "add",
          "./workflows",
          "--scope",
          "project",
          "--namespace",
          "acme",
          "--workflow",
          "alpha,beta",
          "--name",
          "custom",
        ]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
        },
      ),
    ).rejects.toThrow(/--name can only be used when registering one workflow/);
  });

  it("skips only conflicting workflows without --force", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { acme: { alpha: "./workflows/existing.mjs", settings: { agents: {} } } },
    });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const errors: string[] = [];
    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "*",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: {
        acme: {
          alpha: "./workflows/existing.mjs",
          beta: `${resolve(cwd, "workflows")}#beta`,
          settings: { agents: {} },
        },
      },
    });
    expect(errors).toContain(
      "Warning: skipped acme/alpha because it already exists in project config. Use --force to replace it.",
    );
  });

  it("prints a bulk registration summary", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { acme: { alpha: "./workflows/existing.mjs" } },
    });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const beta = { id: 'beta', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const lines: string[] = [];
    const command = resolveCommand(["add", "./workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--workflow",
        "*",
      ]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(lines).toContain("Summary: registered 1, skipped conflicts 1.");
  });

  it("rolls back a fresh package install when package discovery fails", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const lines: string[] = [];
    const errors: string[] = [];
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const exitCode = await main({
      argv: ["add", "@acme/workflows@latest", "--scope", "project"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        installRequests.push(request);
        await writeJson(join(cwd, "package.json"), {
          devDependencies: { "@acme/workflows": "latest" },
        });
        await writeFile(join(cwd, "package-lock.json"), "lockfile\n", "utf8");
        await mkdir(packageDir, { recursive: true });
        await writeJson(join(packageDir, "package.json"), {
          name: "@acme/workflows",
          version: "1.2.3",
          type: "module",
          exports: { "./package.json": "./package.json" },
        });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(1);
    expect(installRequests).toEqual([
      { command: "npm", args: expect.arrayContaining(["@acme/workflows@latest"]), cwd },
    ]);
    expect(errors.join("\n")).toMatch(
      /Missing trailstep\.workflows manifest metadata in bundle package: @acme\/workflows/,
    );
    expect([...lines, ...errors].join("\n")).toMatch(
      /Cleanup: rolled back package install for @acme\/workflows in project scope\./,
    );
    await expect(stat(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rolls back a fresh package install when the registry write fails", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(resolve(cwd, ".trailstep"), { recursive: true });
    const brokenConfig = "{ this is not json\n";
    await writeFile(configPath, brokenConfig, "utf8");
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["add", "@acme/workflows@latest", "--scope", "project"],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => {
        await writeJson(join(cwd, "package.json"), {
          devDependencies: { "@acme/workflows": "latest" },
        });
        await writeFile(join(cwd, "package-lock.json"), "lockfile\n", "utf8");
        await mkdir(packageDir, { recursive: true });
        await writeJson(join(packageDir, "package.json"), {
          name: "@acme/workflows",
          version: "1.2.3",
          type: "module",
          exports: { "./package.json": "./package.json" },
          trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
        });
        await writeFile(
          join(packageDir, "index.mjs"),
          "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain(`Cannot update project config at ${configPath}`);
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(configPath, "utf8")).resolves.toBe(brokenConfig);
    expect(errors.join("\n")).toMatch(
      /Cleanup: rolled back package install for @acme\/workflows in project scope\./,
    );
  });

  it("rolls back a fresh anonymous github workflow package install when the registry write fails (PS-C5 B1)", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(resolve(cwd, ".trailstep"), { recursive: true });
    const brokenConfig = "{ this is not json\n";
    await writeFile(configPath, brokenConfig, "utf8");
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["add", "github:user/repo", "--scope", "project"],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => {
        await writeJson(join(cwd, "package.json"), {
          devDependencies: { "@acme/workflows": "github:user/repo" },
        });
        await writeFile(join(cwd, "package-lock.json"), "lockfile\n", "utf8");
        await mkdir(packageDir, { recursive: true });
        await writeJson(join(packageDir, "package.json"), {
          name: "@acme/workflows",
          version: "1.2.3",
          type: "module",
          exports: { "./package.json": "./package.json" },
          trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
        });
        await writeFile(
          join(packageDir, "index.mjs"),
          "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain(`Cannot update project config at ${configPath}`);
    expect(errors.join("\n")).toMatch(
      /Cleanup: rolled back package install for @acme\/workflows in project scope\./,
    );
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(configPath, "utf8")).resolves.toBe(brokenConfig);
  });

  it("preserves a reused package when discovery fails", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
    });
    const lines: string[] = [];
    const errors: string[] = [];
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const exitCode = await main({
      argv: ["add", "@acme/workflows@latest", "--scope", "project"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      prompts: {
        select: async (prompt, choices) => {
          if (
            prompt ===
            "Package @acme/workflows is already installed in project scope. What should TrailStep do?"
          ) {
            expect(choices).toEqual(["Reuse installed package", "Reinstall/upgrade", "Cancel"]);
            return "Reuse installed package";
          }
          if (prompt.startsWith("Register the TrailStep MCP server")) {
            return "no";
          }
          throw new Error(`Unexpected select prompt: ${prompt}`);
        },
        text: async (prompt) => {
          throw new Error(`Unexpected text prompt: ${prompt}`);
        },
      },
      packageCommandRunner: async (request) => {
        installRequests.push(request);
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(1);
    expect(installRequests).toEqual([]);
    expect(errors.join("\n")).toMatch(
      /Missing trailstep\.workflows manifest metadata in bundle package: @acme\/workflows/,
    );
    expect([...lines, ...errors].join("\n")).toMatch(
      /Cleanup: preserved existing package @acme\/workflows in project scope; no package install rollback was run\./,
    );
    await expect(readJson(join(packageDir, "package.json"))).resolves.toMatchObject({
      name: "@acme/workflows",
      version: "1.2.3",
    });
    await expect(stat(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("applies package recommended config additively when registering a package", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: { existing: [{ provider: "claude" }] },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: {
        workflows: { review: "./index.mjs#reviewWorkflow" },
        recommendedConfig: {
          agents: {
            reviewerAgent: [{ provider: "pi", model: "fast" }],
          },
          workflows: {
            review: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
          },
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );

    const lines: string[] = [];
    const errors: string[] = [];
    const command = resolveCommand(["add", "@acme/workflows"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows", "--scope", "project", "--yes"]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      },
    );

    expect(exitCode).toBe(0);
    expect(lines).toContain(
      "Applied recommended config from @acme/workflows: added 1 agent(s), 1 workflow role mapping(s).",
    );
    expect(errors).toEqual([]);
    const config = (await readJson(join(cwd, ".trailstep", "config.json"))) as {
      agents?: Record<string, unknown>;
      workflows?: Record<string, Record<string, unknown>>;
    };
    expect(config.agents?.existing).toEqual([{ provider: "claude" }]);
    expect(config.agents?.reviewerAgent).toEqual([{ provider: "pi", model: "fast" }]);
    expect(config.workflows?.project?.review).toBe("@acme/workflows#review");
    expect(config.workflows?.review?.agents).toEqual({ reviewer: [{ ref: "reviewerAgent" }] });
  });

  it("applies package recommended config when registering a local directory package", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-pkg");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      customProviders: TEST_CUSTOM_PROVIDERS,
      agents: { existing: [{ provider: "claude" }] },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/local-pkg",
      version: "0.0.1",
      type: "module",
      trailstep: {
        workflows: { review: "./index.mjs#reviewWorkflow" },
        recommendedConfig: {
          agents: {
            reviewerAgent: [{ provider: "pi", model: "fast" }],
          },
          workflows: {
            review: { agents: { reviewer: [{ ref: "reviewerAgent" }] } },
          },
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', agents: { reviewer: { size: 'medium' } }, start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );

    const lines: string[] = [];
    const errors: string[] = [];
    const command = resolveCommand(["add", "./local-pkg"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "./local-pkg",
        "--scope",
        "project",
        "--workflow",
        "review",
        "--yes",
      ]) as never,
      {
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      },
    );

    expect(exitCode).toBe(0);
    expect(lines).toContain(
      "Applied recommended config from @acme/local-pkg: added 1 agent(s), 1 workflow role mapping(s).",
    );
    expect(errors).toEqual([]);
    const config = (await readJson(join(cwd, ".trailstep", "config.json"))) as {
      agents?: Record<string, unknown>;
      workflows?: Record<string, Record<string, unknown>>;
    };
    expect(config.agents?.existing).toEqual([{ provider: "claude" }]);
    expect(config.agents?.reviewerAgent).toEqual([{ provider: "pi", model: "fast" }]);
    expect(config.workflows?.project?.review).toBe(`${resolve(cwd, "local-pkg")}#review`);
    expect(config.workflows?.review?.agents).toEqual({ reviewer: [{ ref: "reviewerAgent" }] });
  });

  it("headless package add defaults to local and registers all discovered workflows", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const promptCalls: string[] = [];
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--yes"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt) => {
            promptCalls.push(`select:${prompt}`);
            return "project";
          },
          multiSelect: async (prompt) => {
            promptCalls.push(`multiSelect:${prompt}`);
            return ["review", "release"];
          },
          text: async (prompt) => {
            promptCalls.push(`text:${prompt}`);
            return "";
          },
        },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: {
              workflows: {
                review: "./index.mjs#reviewWorkflow",
                release: "./index.mjs#releaseWorkflow",
              },
            },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            [
              "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
              "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
            ].join("\n"),
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([
      { command: "npm", args: expect.arrayContaining(["@acme/workflows@latest"]), cwd },
    ]);
    const config = (await readJson(resolve(cwd, ".trailstep", "config-local.json"))) as {
      workflows?: Record<string, Record<string, unknown>>;
      workflowMetadata?: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(config.workflows?.project ?? {})).toEqual(["review", "release"]);
    expect(config.workflows?.project).toMatchObject({
      review: "@acme/workflows#review",
      release: "@acme/workflows#release",
    });
    expect(config.workflowMetadata?.project?.review).toMatchObject({
      kind: "package",
      packageName: "@acme/workflows",
      requestedSpec: "@acme/workflows@latest",
      requestedRange: "latest",
      installScope: "local",
      targetRef: "@acme/workflows#review",
      workflowName: "review",
      exportName: "reviewWorkflow",
    });
    expect(config.workflowMetadata?.project?.release).toMatchObject({
      kind: "package",
      packageName: "@acme/workflows",
      requestedSpec: "@acme/workflows@latest",
      requestedRange: "latest",
      installScope: "local",
      targetRef: "@acme/workflows#release",
      workflowName: "release",
      exportName: "releaseWorkflow",
    });
    await expect(stat(resolve(cwd, ".trailstep", "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(promptCalls).toEqual([]);
  });

  it("headless package add fails on registration conflicts", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./existing.mjs" } },
    });

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    await expect(
      command.run(command.parseArgs(["add", "@acme/workflows@latest", "--yes"]) as never, {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async () => "project",
          multiSelect: async () => ["review", "release"],
          text: async () => "",
        },
        packageCommandRunner: async () => {
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: {
              workflows: {
                review: "./index.mjs#reviewWorkflow",
                release: "./index.mjs#releaseWorkflow",
              },
            },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            [
              "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
              "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
            ].join("\n"),
            "utf8",
          );
          return { exitCode: 0 };
        },
      }),
    ).rejects.toThrow(/conflict|already exists/i);

    const config = (await readJson(resolve(cwd, ".trailstep", "config.json"))) as {
      workflows?: Record<string, Record<string, unknown>>;
    };
    expect(config.workflows?.project?.review).toBe("./existing.mjs");
    expect(config.workflows?.project?.release).toBeUndefined();
  });

  it("prompts to skip or replace selected package workflow conflicts interactively", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: {
        project: {
          review: "./existing-review.mjs",
          release: "./existing-release.mjs",
        },
      },
    });

    const conflictPrompts: Array<{
      readonly prompt: string;
      readonly choices: readonly string[];
    }> = [];
    const lines: string[] = [];
    const errors: string[] = [];
    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
        prompts: {
          select: async (prompt, choices) => {
            if (
              prompt ===
              "project/review already exists in project config. What should TrailStep do?"
            ) {
              conflictPrompts.push({ prompt, choices });
              expect(choices).toEqual([
                "Replace existing registration",
                "Skip this workflow",
                "Cancel add",
              ]);
              return "Skip this workflow";
            }
            if (
              prompt ===
              "project/release already exists in project config. What should TrailStep do?"
            ) {
              conflictPrompts.push({ prompt, choices });
              expect(choices).toEqual([
                "Replace existing registration",
                "Skip this workflow",
                "Cancel add",
              ]);
              return "Replace existing registration";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "release"]);
            return ["review", "release"];
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async () => {
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: {
              workflows: {
                review: "./index.mjs#reviewWorkflow",
                release: "./index.mjs#releaseWorkflow",
              },
            },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            [
              "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
              "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
            ].join("\n"),
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(conflictPrompts.map((entry) => entry.prompt)).toEqual([
      "project/review already exists in project config. What should TrailStep do?",
      "project/release already exists in project config. What should TrailStep do?",
    ]);
    const config = (await readJson(resolve(cwd, ".trailstep", "config.json"))) as {
      workflows?: Record<string, Record<string, unknown>>;
      workflowMetadata?: Record<string, Record<string, unknown>>;
    };
    expect(config.workflows?.project).toMatchObject({
      review: "./existing-review.mjs",
      release: "@acme/workflows#release",
    });
    expect(config.workflowMetadata?.project?.release).toMatchObject({
      kind: "package",
      packageName: "@acme/workflows",
      requestedSpec: "@acme/workflows@latest",
      requestedRange: "latest",
      installScope: "project",
      targetRef: "@acme/workflows#release",
      workflowName: "release",
      exportName: "releaseWorkflow",
    });
    expect(errors).toContain(
      "Warning: skipped project/review because it already exists in project config. Use --force to replace it.",
    );
    expect(lines).toContain("Summary: registered 1, skipped conflicts 1.");
  });

  it("cleans up a fresh package install when conflict resolution cancels add", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(configPath, {
      workflows: { project: { review: "./existing.mjs" } },
    });
    const beforeConfig = await readFile(configPath, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
        prompts: {
          select: async (prompt, choices) => {
            if (
              prompt ===
              "project/review already exists in project config. What should TrailStep do?"
            ) {
              expect(choices).toEqual([
                "Replace existing registration",
                "Skip this workflow",
                "Cancel add",
              ]);
              return "Cancel add";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "release"]);
            return ["review", "release"];
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async () => {
          await writeJson(join(cwd, "package.json"), {
            devDependencies: { "@acme/workflows": "latest" },
          });
          await writeFile(join(cwd, "package-lock.json"), "lockfile\n", "utf8");
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: {
              workflows: {
                review: "./index.mjs#reviewWorkflow",
                release: "./index.mjs#releaseWorkflow",
              },
            },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            [
              "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
              "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
            ].join("\n"),
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    await expect(readFile(configPath, "utf8")).resolves.toBe(beforeConfig);
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect([...lines, ...errors].join("\n")).toMatch(
      /Cleanup: rolled back package install for @acme\/workflows in project scope\./,
    );
  });

  it("cleans up a fresh package install when every selected package workflow is skipped", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeJson(configPath, {
      workflows: {
        project: {
          review: "./existing-review.mjs",
          release: "./existing-release.mjs",
        },
      },
    });
    const beforeConfig = await readFile(configPath, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
        prompts: {
          select: async (prompt, choices) => {
            if (
              prompt ===
                "project/review already exists in project config. What should TrailStep do?" ||
              prompt ===
                "project/release already exists in project config. What should TrailStep do?"
            ) {
              expect(choices).toEqual([
                "Replace existing registration",
                "Skip this workflow",
                "Cancel add",
              ]);
              return "Skip this workflow";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "release"]);
            return ["review", "release"];
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async () => {
          await writeJson(join(cwd, "package.json"), {
            devDependencies: { "@acme/workflows": "latest" },
          });
          await writeFile(join(cwd, "package-lock.json"), "lockfile\n", "utf8");
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: {
              workflows: {
                review: "./index.mjs#reviewWorkflow",
                release: "./index.mjs#releaseWorkflow",
              },
            },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            [
              "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
              "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
            ].join("\n"),
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    await expect(readFile(configPath, "utf8")).resolves.toBe(beforeConfig);
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        "Warning: skipped project/review because it already exists in project config. Use --force to replace it.",
        "Warning: skipped project/release because it already exists in project config. Use --force to replace it.",
      ]),
    );
    expect(lines).toContain("Summary: registered 0, skipped conflicts 2.");
    expect([...lines, ...errors].join("\n")).toMatch(
      /Cleanup: rolled back package install for @acme\/workflows in project scope\./,
    );
  });

  it("preserves a reused package when selection is cancelled", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: {
        workflows: {
          review: "./index.mjs#reviewWorkflow",
          release: "./index.mjs#releaseWorkflow",
        },
      },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      [
        "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };",
        "export const releaseWorkflow = { id: 'release', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
        prompts: {
          select: async (prompt, choices) => {
            if (
              prompt ===
              "Package @acme/workflows is already installed in project scope. What should TrailStep do?"
            ) {
              expect(choices).toEqual(["Reuse installed package", "Reinstall/upgrade", "Cancel"]);
              return "Reuse installed package";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          multiSelect: async (prompt, choices) => {
            expect(prompt).toBe("Bundle workflow");
            expect(choices).toEqual(["Select all", "review", "release"]);
            return [];
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([]);
    await expect(readJson(join(packageDir, "package.json"))).resolves.toMatchObject({
      name: "@acme/workflows",
      version: "1.2.3",
    });
    await expect(readJson(configPath)).rejects.toThrow();
    expect([...lines, ...errors].join("\n")).toMatch(
      /Cleanup: preserved existing package @acme\/workflows in project scope; no package install rollback was run\./,
    );
  });

  it("installs an npm package into project scope before discovering and registering workflows", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          await expect(readJson(join(cwd, "package.json"))).resolves.toMatchObject({});
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([
      { command: "npm", args: expect.arrayContaining(["@acme/workflows@latest"]), cwd },
    ]);
    const config = (await readJson(resolve(cwd, ".trailstep", "config.json"))) as {
      workflows?: Record<string, Record<string, unknown>>;
      workflowMetadata?: Record<string, Record<string, unknown>>;
    };
    expect(config.workflows?.project?.review).toBe("@acme/workflows#review");
    expect(config.workflowMetadata?.project?.review).toMatchObject({
      kind: "package",
      sourceType: "npm",
      packageName: "@acme/workflows",
      requestedSpec: "@acme/workflows@latest",
      requestedRange: "latest",
      installScope: "project",
      installOwnership: "trailstep-installed",
    });
    await expect(
      resolveWorkflowReference("project/review", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({ id: "project/review" });
  });

  it("uses the detected package manager when installing package-backed workflows", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    await writeFile(join(cwd, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n", "utf8");

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([
      {
        command: "pnpm",
        args: ["add", "--save-dev", "--workspace-root", "@acme/workflows@latest"],
        cwd,
      },
    ]);
  });

  it("reports existing package version and records reused ownership metadata", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );
    const lines: string[] = [];
    const selectPrompts: string[] = [];
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (!prompt.startsWith("Register the TrailStep MCP server")) selectPrompts.push(prompt);
            if (
              prompt ===
              "Package @acme/workflows is already installed in project scope. What should TrailStep do?"
            ) {
              expect(choices).toEqual(["Reuse installed package", "Reinstall/upgrade", "Cancel"]);
              return "Reuse installed package";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(lines).toContain("Package @acme/workflows@1.2.3 is already installed in project scope.");
    expect(lines).toContain("Source type: npm");
    expect(lines).toContain("Requested spec: @acme/workflows@latest");
    expect(lines).toContain(`Install root: ${cwd}`);
    expect(selectPrompts).toContain(
      "Package @acme/workflows is already installed in project scope. What should TrailStep do?",
    );
    expect(installRequests).toEqual([]);
    const config = (await readJson(resolve(cwd, ".trailstep", "config.json"))) as {
      workflows?: Record<string, Record<string, unknown>>;
      workflowMetadata?: Record<string, Record<string, unknown>>;
    };
    expect(config.workflows?.project?.review).toBe("@acme/workflows#review");
    expect(config.workflowMetadata?.project?.review).toMatchObject({
      installOwnership: "reused-existing",
    });
  });

  it("reinstalling an already installed package records TrailStep-installed ownership", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt, choices) => {
            if (
              prompt ===
              "Package @acme/workflows is already installed in project scope. What should TrailStep do?"
            ) {
              expect(choices).toEqual(["Reuse installed package", "Reinstall/upgrade", "Cancel"]);
              return "Reinstall/upgrade";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "2.0.0",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
          });
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([
      { command: "npm", args: expect.arrayContaining(["@acme/workflows@latest"]), cwd },
    ]);
    const config = (await readJson(resolve(cwd, ".trailstep", "config.json"))) as {
      workflowMetadata?: Record<string, Record<string, unknown>>;
    };
    expect(config.workflowMetadata?.project?.review).toMatchObject({
      installOwnership: "trailstep-installed",
      resolvedVersion: "2.0.0",
    });
  });

  it("cancels without registration when existing package prompt selects cancel", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const configPath = resolve(cwd, ".trailstep", "config.json");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        prompts: {
          select: async (prompt) => {
            if (
              prompt ===
              "Package @acme/workflows is already installed in project scope. What should TrailStep do?"
            ) {
              return "Cancel";
            }
            if (prompt.startsWith("Register the TrailStep MCP server")) {
              return "no";
            }
            throw new Error(`Unexpected select prompt: ${prompt}`);
          },
          text: async (prompt) => {
            throw new Error(`Unexpected text prompt: ${prompt}`);
          },
        },
        packageCommandRunner: async () => ({ exitCode: 0 }),
      },
    );

    expect(exitCode).toBe(0);
    await expect(readJson(configPath)).rejects.toThrow();
  });

  it("installs explicit github package refs and records github metadata", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(cwd, "home");
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];

    const command = resolveCommand(["add", "github:user/repo"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "github:user/repo", "--scope", "project"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests[0]).toMatchObject({ command: "npm", cwd });
    expect(installRequests[0]?.args).toContain("github:user/repo");
    const config = (await readJson(resolve(cwd, ".trailstep", "config.json"))) as {
      workflows?: Record<string, Record<string, unknown>>;
      workflowMetadata?: Record<string, Record<string, unknown>>;
    };
    expect(config.workflows?.project?.review).toBe("@acme/workflows#review");
    expect(config.workflowMetadata?.project?.review).toMatchObject({
      kind: "package",
      sourceType: "github",
      packageName: "@acme/workflows",
      requestedSpec: "github:user/repo",
      githubRef: "user/repo",
      installScope: "project",
      targetRef: "@acme/workflows#review",
      workflowName: "review",
      exportName: "reviewWorkflow",
    });
    await expect(
      resolveWorkflowReference("project/review", { cwd, projectRoot: cwd, homeDir }),
    ).resolves.toMatchObject({ id: "project/review" });
  });

  it("rejects implicit github shorthand as unsupported", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const command = resolveCommand(["add", "user/repo"]);

    await expect(
      command.run(command.parseArgs(["add", "user/repo", "--scope", "project"]) as never, {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).rejects.toThrow(/github:user\/repo|unsupported GitHub shorthand/i);
  });

  it("installs global packages into the user TrailStep package store outside a Node project", async ({
    task,
  }) => {
    const root = join(
      "node_modules",
      ".tmp-trailstep-add-command-tests",
      `${task.id}-${randomUUID()}`,
    );
    const cwd = join(root, "outside-node-project");
    const homeDir = join(root, "home");
    const packageStore = join(homeDir, ".trailstep", "packages");
    const packageDir = join(packageStore, "node_modules", "@acme", "workflows");
    const installRequests: Array<{
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }> = [];
    await mkdir(cwd, { recursive: true });

    const command = resolveCommand(["add", "@acme/workflows@latest"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows@latest", "--scope", "global"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: async (request) => {
          installRequests.push(request);
          await expect(readJson(join(packageStore, "package.json"))).resolves.toMatchObject({});
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.2.3",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([
      {
        command: "npm",
        args: expect.arrayContaining(["@acme/workflows@latest"]),
        cwd: packageStore,
      },
    ]);
    expect(installRequests[0]?.args).toContain("--save");
    expect(installRequests[0]?.args).not.toContain("--save-dev");
    await expect(stat(join(cwd, "package.json"))).rejects.toThrow();
    expect(await readJson(join(homeDir, ".trailstep", "config.json"))).toMatchObject({
      workflows: { global: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        global: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "global",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "reviewWorkflow",
          },
        },
      },
    });
  });

  it("reuses an installed global package from a custom homeDir without installing (PS-C5 A1)", async ({
    task,
  }) => {
    const root = join(
      "node_modules",
      ".tmp-trailstep-add-command-tests",
      `${task.id}-${randomUUID()}`,
    );
    const cwd = join(root, "outside-node-project");
    const homeDir = join(root, "home");
    const packageStore = join(homeDir, ".trailstep", "packages");
    const packageDir = join(packageStore, "node_modules", "@acme", "workflows");
    await mkdir(cwd, { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );

    const command = resolveCommand(["add", "@acme/workflows"]);
    const exitCode = await command.run(
      command.parseArgs(["add", "@acme/workflows", "--scope", "global", "--yes"]) as never,
      {
        cwd,
        homeDir,
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: async () => {
          throw new Error("package command runner should not be called for an installed package");
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(homeDir, ".trailstep", "config.json"))).toMatchObject({
      workflows: { global: { review: "@acme/workflows#review" } },
    });
  });

  it("rolls back a global install in a custom homeDir when the global config write fails (PS-C5 A1)", async ({
    task,
  }) => {
    const root = join(
      "node_modules",
      ".tmp-trailstep-add-command-tests",
      `${task.id}-${randomUUID()}`,
    );
    const cwd = join(root, "outside-node-project");
    const homeDir = join(root, "home");
    const packageStore = join(homeDir, ".trailstep", "packages");
    const packageDir = join(packageStore, "node_modules", "@acme", "workflows");
    const configPath = join(homeDir, ".trailstep", "config.json");
    const brokenConfig = "{ this is not json\n";
    await mkdir(cwd, { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeFile(configPath, brokenConfig, "utf8");
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["add", "@acme/workflows@latest", "--scope", "global", "--yes"],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => {
        await writeJson(join(packageStore, "package.json"), {
          dependencies: { "@acme/workflows": "latest" },
        });
        await writeFile(join(packageStore, "package-lock.json"), "lockfile\n", "utf8");
        await mkdir(packageDir, { recursive: true });
        await writeJson(join(packageDir, "package.json"), {
          name: "@acme/workflows",
          version: "1.2.3",
          type: "module",
          exports: { "./package.json": "./package.json" },
          trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
        });
        await writeFile(
          join(packageDir, "index.mjs"),
          "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain(`Cannot update global config at ${configPath}`);
    expect(errors.join("\n")).toMatch(
      /Cleanup: rolled back package install for @acme\/workflows in global scope\./,
    );
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(packageStore, "package.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(packageStore, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(configPath, "utf8")).resolves.toBe(brokenConfig);
  });

  it("adds a selected installed package bundle workflow by package ref", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      type: "module",
      exports: { "./package.json": "./package.json" },
      trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
    });
    await writeFile(
      join(packageDir, "index.mjs"),
      "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
      "utf8",
    );

    const command = resolveCommand(["add", "@acme/workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "@acme/workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
        "--workflow",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { review: "@acme/workflows#review" } },
    });
  });

  it("errors with available choices for an invalid --workflow", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      [
        "export const alpha = { id: 'alpha', start: () => ({ kind: 'done', output: {} }) };",
        "export const zebra = { id: 'zebra', start: () => ({ kind: 'done', output: {} }) };",
      ].join("\n"),
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    await expect(
      command.run(
        command.parseArgs([
          "add",
          "./workflows",
          "--workflow",
          "missing",
          "--scope",
          "project",
          "--namespace",
          "acme",
        ]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
        },
      ),
    ).rejects.toThrow(/Workflow not found: missing\. Available workflows: alpha, zebra\./);
  });

  it("fails clearly when an installed bundle package cannot be resolved", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });

    const command = resolveCommand(["add", "@acme/workflows#review"]);
    await expect(
      command.run(
        command.parseArgs([
          "add",
          "@acme/workflows#review",
          "--scope",
          "project",
          "--namespace",
          "acme",
          "--name",
          "review",
          "--workflow",
          "review",
        ]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
        },
      ),
    ).rejects.toThrow(/Bundle package not found: @acme\/workflows/);
  });

  it("installs @latest when a bare package spec is not already installed", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const installRequests: Array<{ command: string; args: readonly string[] }> = [];

    const command = resolveCommand(["add", "@acme/workflows"]);
    const exitCode = await command.run(
      command.parseArgs([
        "add",
        "@acme/workflows",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
        "--workflow",
        "review",
      ]) as never,
      {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
        packageCommandRunner: async (request) => {
          installRequests.push({ command: request.command, args: request.args });
          await mkdir(packageDir, { recursive: true });
          await writeJson(join(packageDir, "package.json"), {
            name: "@acme/workflows",
            version: "1.0.0",
            type: "module",
            exports: { "./package.json": "./package.json" },
            trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
          });
          await writeFile(
            join(packageDir, "index.mjs"),
            "export const reviewWorkflow = { id: 'review', start: () => ({ kind: 'done', output: {} }) };\n",
            "utf8",
          );
          return { exitCode: 0 };
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([
      { command: "npm", args: expect.arrayContaining(["@acme/workflows@latest"]) },
    ]);
    expect(await readJson(resolve(cwd, ".trailstep", "config.json"))).toMatchObject({
      workflows: { acme: { review: "@acme/workflows#review" } },
    });
  });

  it("throws before prompting when a bundle manifest declares zero workflows", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "local-workflow-package");
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageDir, "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: { workflows: {} },
    });

    const command = resolveCommand(["add", "./local-workflow-package"]);
    let multiSelectCalled = false;
    await expect(
      command.run(
        command.parseArgs([
          "add",
          "./local-workflow-package",
          "--scope",
          "project",
          "--namespace",
          "acme",
        ]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
          prompts: {
            select: async (prompt) => {
              if (prompt.startsWith("Register the TrailStep MCP server")) {
                return "no";
              }
              throw new Error(`Unexpected select prompt: ${prompt}`);
            },
            multiSelect: async () => {
              multiSelectCalled = true;
              return [];
            },
            text: async () => {
              throw new Error("Unexpected text prompt");
            },
          },
        },
      ),
    ).rejects.toThrow(`No workflows found in ${resolve(cwd, "local-workflow-package")}.`);
    expect(multiSelectCalled).toBe(false);
  });

  it("throws before prompting when a direct barrel file has zero workflow exports", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await writeJson(join(cwd, "package.json"), { type: "module" });
    await writeFile(
      join(cwd, "workflows", "index.ts"),
      "export const notAWorkflow = { id: 'not-a-workflow' };",
      "utf8",
    );

    const command = resolveCommand(["add", "./workflows"]);
    let multiSelectCalled = false;
    await expect(
      command.run(
        command.parseArgs([
          "add",
          "./workflows",
          "--scope",
          "project",
          "--namespace",
          "acme",
        ]) as never,
        {
          cwd,
          io: { writeLine: () => undefined, writeError: () => undefined },
          prompts: {
            select: async (prompt) => {
              if (prompt.startsWith("Register the TrailStep MCP server")) {
                return "no";
              }
              throw new Error(`Unexpected select prompt: ${prompt}`);
            },
            multiSelect: async () => {
              multiSelectCalled = true;
              return [];
            },
            text: async () => {
              throw new Error("Unexpected text prompt");
            },
          },
        },
      ),
    ).rejects.toThrow(`No workflows found in ${resolve(cwd, "workflows")}.`);
    expect(multiSelectCalled).toBe(false);
  });

  it("stores an absolute targetRef for a nested-cwd project add and resolves it from another cwd", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "packages", "sub");
    const homeDir = join(base, "home");
    const otherCwd = join(base, "other-project");
    await mkdir(join(projectRoot, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await mkdir(otherCwd, { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const exitCode = await main({
      argv: [
        "add",
        "./workflows/review.mjs",
        "--scope",
        "project",
        "--namespace",
        "acme",
        "--name",
        "review",
        "--yes",
      ],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    const absoluteTarget = resolve(cwd, "workflows", "review.mjs");
    expect(await readJson(join(projectRoot, ".trailstep", "config.json"))).toEqual({
      workflows: { acme: { review: absoluteTarget } },
    });
    await expect(
      resolveWorkflowReference("acme/review", { cwd: otherCwd, projectRoot, homeDir }),
    ).resolves.toMatchObject({
      id: "acme/review",
      workflow: { id: "review" },
    });
  });

  it("stores an absolute targetRef for a global-scope nested-cwd direct file add", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    const otherProjectRoot = join(base, "other-project");
    await mkdir(join(projectRoot, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await mkdir(join(otherProjectRoot, ".git"), { recursive: true });
    await writeFile(join(cwd, "workflows", "review.mjs"), workflowSource, "utf8");

    const exitCode = await main({
      argv: ["add", "./workflows/review.mjs", "--scope", "global", "--yes"],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    const absoluteTarget = resolve(cwd, "workflows", "review.mjs");
    expect(await readJson(join(homeDir, ".trailstep", "config.json"))).toEqual({
      workflows: { global: { review: absoluteTarget } },
    });
    await expect(
      resolveWorkflowReference("global/review", {
        cwd: otherProjectRoot,
        projectRoot: otherProjectRoot,
        homeDir,
      }),
    ).resolves.toMatchObject({
      id: "global/review",
      workflow: { id: "review" },
    });
  });

  it("stores an absolute targetRef for a global-scope nested-cwd local bundle add", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-add-command-tests", `${task.id}-${randomUUID()}`),
    );
    const projectRoot = join(base, "project");
    const cwd = join(projectRoot, "nested");
    const homeDir = join(base, "home");
    const otherProjectRoot = join(base, "other-project");
    await mkdir(join(projectRoot, ".git"), { recursive: true });
    await mkdir(join(cwd, "local-workflow-package"), { recursive: true });
    await mkdir(join(otherProjectRoot, ".git"), { recursive: true });
    await writeJson(join(cwd, "local-workflow-package", "package.json"), {
      name: "local-workflow-package",
      type: "module",
      trailstep: {
        workflows: { review: "./index.mjs#reviewWorkflow" },
      },
    });
    await writeFile(
      join(cwd, "local-workflow-package", "index.mjs"),
      [
        "const schema = { validate: () => true, diagnostics: () => [], assert: (value) => value, jsonSchema: { type: 'object' } };",
        "export const reviewWorkflow = { id: 'review', inputShape: schema, start: (input) => ({ kind: 'done', output: input }) };",
      ].join("\n"),
      "utf8",
    );

    const exitCode = await main({
      argv: [
        "add",
        "./local-workflow-package",
        "--scope",
        "global",
        "--workflow",
        "review",
        "--yes",
      ],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    const absoluteTarget = `${resolve(cwd, "local-workflow-package")}#review`;
    expect(await readJson(join(homeDir, ".trailstep", "config.json"))).toEqual({
      workflows: { global: { review: absoluteTarget } },
    });
    await expect(
      resolveWorkflowReference("global/review", {
        cwd: otherProjectRoot,
        projectRoot: otherProjectRoot,
        homeDir,
      }),
    ).resolves.toMatchObject({
      id: "global/review",
      workflow: { id: "review" },
    });
  });
});
