import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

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
    const cwd = join("node_modules", ".tmp-trailstep-input-template-tests", task.id);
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

  it("resolves project registrations from a nested directory against the project root", async ({
    task,
  }) => {
    const root = join(
      "node_modules",
      ".tmp-trailstep-input-template-tests",
      `${task.id}-nested-cwd`,
    );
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
});
