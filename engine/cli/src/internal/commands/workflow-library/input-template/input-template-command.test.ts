import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../../../../index.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

const TEST_ROOT = tmpProject("trailstep-input-template-tests-");

async function writeTemplateWorkflow(cwd: string): Promise<void> {
  const workflowDir = join(cwd, "workflows");
  await mkdir(workflowDir, { recursive: true });
  await writeFile(
    join(workflowDir, "delegate.mjs"),
    `import { authoring } from '@trailstep/core';
    const { done, jsonSchema } = authoring;
    export default {
      id: 'delegate',
      input: jsonSchema({
        type: 'object',
        properties: {
          task: { type: 'string' },
          context: { type: 'string' },
          mode: { type: 'string', default: 'general' },
          summarize: { type: 'boolean', default: true },
        },
        required: ['task', 'context', 'mode', 'summarize'],
        additionalProperties: false,
      }),
      start: () => done({ ok: true }),
    };`,
    "utf8",
  );
}

describe("input-template command", () => {
  it("generates expected JSON for a simple input schema", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeTemplateWorkflow(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["input-template", "./workflows/delegate.mjs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(JSON.parse(lines.join("\n"))).toEqual({
      task: "",
      context: "",
      mode: "general",
      summarize: true,
    });
  });

  it("omits optional properties at every level, including schema-defaulted ones", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-input-template-tests", `${task.id}-optional`);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const workflowDir = join(cwd, "workflows");
    await mkdir(workflowDir, { recursive: true });
    await writeFile(
      join(workflowDir, "optional.mjs"),
      `import { authoring } from '@trailstep/core';
      const { done, jsonSchema } = authoring;
      export default {
        id: 'optional',
        input: jsonSchema({
          type: 'object',
          properties: {
            task: { type: 'string' },
            mode: { type: 'string', default: 'explore' },
            summarize: { type: 'boolean', default: true },
            worktree: {
              type: 'object',
              properties: { enabled: { type: 'boolean' } },
              additionalProperties: false,
            },
          },
          required: ['task'],
          additionalProperties: false,
        }),
        start: () => done({ ok: true }),
      };`,
      "utf8",
    );
    const lines: string[] = [];

    await expect(
      main({
        argv: ["input-template", "./workflows/optional.mjs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(JSON.parse(lines.join("\n"))).toEqual({ task: "" });
  });

  it("resolves project registrations from a nested directory against the project root", async ({
    task,
  }) => {
    const root = join(TEST_ROOT, `${task.id}-nested-cwd`);
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(join(root, "workflows"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await writeFile(
      join(root, "workflows", "delegate.mjs"),
      `import { authoring } from '@trailstep/core';
      const { done, jsonSchema } = authoring;
      export default {
        id: 'delegate',
        input: jsonSchema({
          type: 'object',
          properties: { task: { type: 'string' } },
          required: ['task'],
          additionalProperties: false,
        }),
        start: () => done({ ok: true }),
      };`,
      "utf8",
    );
    await mkdir(join(root, ".trailstep"), { recursive: true });
    await writeFile(
      join(root, ".trailstep", "config.json"),
      `${JSON.stringify({ workflows: { project: { delegate: "./workflows/delegate.mjs" } } })}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["input-template", "project/delegate"],
        cwd,
        homeDir: join(root, "home"),
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(errors).toEqual([]);
    expect(JSON.parse(lines.join("\n"))).toEqual({ task: "" });
  });

  it("reports the resolver reason and recovery hint for a missing registered namespace", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-input-template-tests",
      `${task.id}-missing-namespace`,
    );
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      `${JSON.stringify({ version: 1, workflows: { project: {} } })}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["input-template", "team/release"],
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(lines).toEqual([]);
    const stderr = errors.join("\n");
    expect(stderr).toContain("Registered workflow namespace not found for ref: team/release");
    expect(stderr).toContain("Run trailstep workflows to see available workflows.");
  });

  it("reports the resolver reason, suggestion, and recovery hint for a missing registered name", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-input-template-tests",
      `${task.id}-missing-registered-name`,
    );
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "workflows", "release.mjs"),
      `export default { id: 'release', start: () => ({ kind: 'done', output: {} }) };`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      `${JSON.stringify({
        version: 1,
        workflows: { project: { release: "./workflows/release.mjs" } },
      })}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["input-template", "project/releas"],
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(lines).toEqual([]);
    const stderr = errors.join("\n");
    expect(stderr).toContain("Registered workflow not found for ref: project/releas");
    expect(stderr).toContain("project/release");
    expect(stderr).toContain("Run trailstep workflows to see available workflows.");
  });

  it("reports the resolver reason, hash suggestion, and recovery hint for a missing bundle key", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-input-template-tests",
      `${task.id}-missing-bundle-key`,
    );
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({
        name: "consumer",
        dependencies: { "@acme/workflows": "1.0.0" },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      `${JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        type: "module",
        main: "./index.mjs",
        keywords: ["trailstep-workflow"],
        trailstep: { workflows: { review: "./index.mjs#reviewWorkflow" } },
      })}\n`,
      "utf8",
    );
    await writeFile(
      join(packageDir, "index.mjs"),
      `export const reviewWorkflow = {
        id: 'reviewWorkflow',
        inputShape: { task: 'string' },
        start: (input) => ({ kind: 'done', output: input }),
      };`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["input-template", "@acme/workflows#revie"],
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(lines).toEqual([]);
    const stderr = errors.join("\n");
    expect(stderr).toContain("Bundle manifest workflow key not found: revie in @acme/workflows");
    expect(stderr).toContain("@acme/workflows#review");
    expect(stderr).toContain("Run trailstep workflows to see available workflows.");
  });

  it("reports a bare unknown ref as not found instead of a usage error", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-input-template-tests",
      `${task.id}-bare-unknown`,
    );
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await markProjectRoot(cwd);
    await writeFile(join(cwd, "package.json"), `${JSON.stringify({ name: "consumer" })}\n`, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["input-template", "nope"],
        cwd,
        homeDir: join(cwd, "home"),
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(lines).toEqual([]);
    const stderr = errors.join("\n");
    expect(stderr).toContain("Workflow not found: nope");
    expect(stderr).toContain("Run trailstep workflows to see available workflows.");
    expect(stderr).not.toContain("Workflow id must include");
  });

  it("keeps malformed input-template usage as a usage error", async () => {
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["input-template", "nope", "extra"],
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(lines).toEqual([]);
    const stderr = errors.join("\n");
    expect(stderr).toContain("Usage: trailstep input-template <workflow-ref>");
    expect(stderr).not.toContain("Run trailstep workflows to see available workflows.");
  });
});
