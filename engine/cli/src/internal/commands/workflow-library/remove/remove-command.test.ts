import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveCommand } from "../../registry/command-registry.js";

function tmpDir(task: { readonly id: string }): string {
  const dir = resolve(
    join("node_modules", ".tmp-trailstep-remove-command-tests", `${task.id}-${randomUUID()}`),
  );
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeToolJson(cwd: string, fileName: string, workflowRef: string): Promise<void> {
  const filePath = join(cwd, ".trailstep", "mcp", fileName);
  await mkdir(join(filePath, ".."), { recursive: true });
  await writeFile(
    filePath,
    JSON.stringify({
      schemaVersion: "1.0.0",
      name: fileName.replace(/\.json$/u, ""),
      workflowRef,
      description: `Tool for ${workflowRef}.`,
      inputSchema: { type: "object", properties: {} },
      source: { scope: "local", hash: "abc" },
      generatedBy: "trailstep",
    }),
    "utf8",
  );
}

describe("removeCommand", () => {
  it("removes a registration found in exactly one scope", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./review.mjs" } },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    expect(lines).toEqual(["Removed project/review from project config."]);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
  });

  it("removes package metadata with the registration", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
  });

  it("preserves package install when package metadata is stale or mismatched", async ({ task }) => {
    const cwd = tmpDir(task);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "global",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
            installOwnership: "trailstep-installed",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
    await expect(stat(packageDir)).resolves.toBeTruthy();
    expect(packageCommandCalls).toEqual([]);
    expect(lines).toEqual([
      "Removed project/review from project config.",
      "Package install for @acme/workflows was preserved because package cleanup was skipped: package metadata is stale, incomplete, or does not match the removed registration.",
    ]);
  });

  it("preserves package install when removing one of multiple package-backed registrations", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: {
        project: {
          review: "@acme/workflows#review",
          release: "@acme/workflows#release",
        },
      },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
            installOwnership: "trailstep-installed",
          },
          release: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#release",
            workflowName: "release",
            exportName: "release",
            installOwnership: "trailstep-installed",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { release: "@acme/workflows#release" } },
      workflowMetadata: {
        project: {
          release: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#release",
            workflowName: "release",
            exportName: "release",
            installOwnership: "trailstep-installed",
          },
        },
      },
    });
    await expect(stat(packageDir)).resolves.toBeTruthy();
    expect(packageCommandCalls).toEqual([]);
    expect(lines).toEqual([
      "Removed project/review from project config.",
      "Package install for @acme/workflows was preserved because it is still used by project/release.",
    ]);
  });

  it("does not uninstall a reused package when removing its last registration", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
            installOwnership: "reused-existing",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
    await expect(stat(packageDir)).resolves.toBeTruthy();
    expect(packageCommandCalls).toEqual([]);
    expect(lines).toEqual([
      "Removed project/review from project config.",
      "Package install for @acme/workflows was preserved because it is not owned by TrailStep (installOwnership: reused-existing).",
    ]);
  });

  it("does not uninstall a package when ownership metadata is missing", async ({ task }) => {
    const cwd = tmpDir(task);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
    await expect(stat(packageDir)).resolves.toBeTruthy();
    expect(packageCommandCalls).toEqual([]);
    expect(lines).toEqual([
      "Removed project/review from project config.",
      "Package install for @acme/workflows was preserved because it is not owned by TrailStep (installOwnership: unknown).",
    ]);
  });

  it("uninstalls the last TrailStep-owned project package after removing registration", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      devDependencies: { "@acme/workflows": "latest" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
    });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
            installOwnership: "trailstep-installed",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        await rm(packageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        await writeJson(join(cwd, "package.json"), { name: "consumer", devDependencies: {} });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
    expect(packageCommandCalls).toEqual([
      { command: "npm", args: ["uninstall", "@acme/workflows"], cwd },
    ]);
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(lines).toEqual([
      "Removed project/review from project config.",
      "Package cleanup: uninstalled @acme/workflows from project scope.",
    ]);
  });

  it("uninstalls the last TrailStep-owned global package from the global package store", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const homeDir = tmpDir(task);
    const packageStore = join(homeDir, ".trailstep", "packages");
    const packageDir = join(packageStore, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(packageStore, "package.json"), {
      dependencies: { "@acme/workflows": "latest" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
    });
    await writeJson(join(homeDir, ".trailstep", "config.json"), {
      workflows: { global: { deploy: "@acme/workflows#deploy" } },
      workflowMetadata: {
        global: {
          deploy: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "global",
            targetRef: "@acme/workflows#deploy",
            workflowName: "deploy",
            exportName: "deploy",
            installOwnership: "trailstep-installed",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "global/deploy"]);
    const lines: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "global/deploy"]) as never, {
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        await rm(packageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        await writeJson(join(packageStore, "package.json"), { dependencies: {} });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(await readJson(join(homeDir, ".trailstep", "config.json"))).toEqual({
      workflows: {},
    });
    expect(packageCommandCalls).toEqual([
      {
        command: "npm",
        args: ["uninstall", "@acme/workflows"],
        cwd: packageStore,
      },
    ]);
    await expect(stat(packageDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(lines).toEqual([
      "Removed global/deploy from global config.",
      "Package cleanup: uninstalled @acme/workflows from global scope.",
    ]);
  });

  it("returns nonzero and reports manual cleanup when orphan uninstall fails", async ({ task }) => {
    const cwd = tmpDir(task);
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    const packageCommandCalls: unknown[] = [];
    await mkdir(packageDir, { recursive: true });
    await writeJson(join(cwd, "package.json"), {
      name: "consumer",
      devDependencies: { "@acme/workflows": "latest" },
    });
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/workflows",
      version: "1.2.3",
    });
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "@acme/workflows#review" } },
      workflowMetadata: {
        project: {
          review: {
            kind: "package",
            sourceType: "npm",
            packageName: "@acme/workflows",
            requestedSpec: "@acme/workflows@latest",
            requestedRange: "latest",
            installScope: "project",
            targetRef: "@acme/workflows#review",
            workflowName: "review",
            exportName: "review",
            installOwnership: "trailstep-installed",
          },
        },
      },
    });

    const command = resolveCommand(["remove", "project/review"]);
    const lines: string[] = [];
    const errors: string[] = [];
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        packageCommandCalls.push(request);
        return { exitCode: 19, stderr: "EACCES: permission denied" };
      },
    });

    expect(exitCode).toBe(1);
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({ workflows: {} });
    expect(packageCommandCalls).toEqual([
      { command: "npm", args: ["uninstall", "@acme/workflows"], cwd },
    ]);
    await expect(stat(packageDir)).resolves.toBeTruthy();
    expect(lines).toEqual(["Removed project/review from project config."]);
    expect(lines).not.toContain("Package cleanup: uninstalled @acme/workflows from project scope.");
    expect(errors).toEqual([
      `Package cleanup failed for @acme/workflows in project scope at ${cwd}: package removal failed with exit code 19\nstderr:\nEACCES: permission denied`,
      `Registration was removed, but package cleanup for @acme/workflows needs manual attention in ${cwd}.`,
    ]);
  });

  it("removes the entry but keeps sibling entries in the same namespace bucket", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./review.mjs", cleanup: "./cleanup.mjs" } },
    });

    const command = resolveCommand(["remove", "project/review"]);
    await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { cleanup: "./cleanup.mjs" } },
    });
  });

  it("errors when the ref is not found in any scope", async ({ task }) => {
    const cwd = tmpDir(task);
    const command = resolveCommand(["remove", "project/missing"]);
    await expect(
      command.run(command.parseArgs(["remove", "project/missing"]) as never, {
        cwd,
        homeDir: tmpDir(task),
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).rejects.toThrow(/not found: project\/missing/);
  });

  it("errors and asks for --scope when the ref matches more than one scope", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./shared-review.mjs" } },
    });
    await writeJson(join(cwd, ".trailstep", "config-local.json"), {
      workflows: { project: { review: "./local-review.mjs" } },
    });

    const command = resolveCommand(["remove", "project/review"]);
    await expect(
      command.run(command.parseArgs(["remove", "project/review"]) as never, {
        cwd,
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).rejects.toThrow(/more than one scope.*local, project/s);
  });

  it("removes only the file forced by --scope when the ref exists in more than one", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./shared-review.mjs" } },
    });
    await writeJson(join(cwd, ".trailstep", "config-local.json"), {
      workflows: { project: { review: "./local-review.mjs" } },
    });

    const command = resolveCommand(["remove", "project/review", "--scope", "local"]);
    const lines: string[] = [];
    const exitCode = await command.run(
      command.parseArgs(["remove", "project/review", "--scope", "local"]) as never,
      { cwd, io: { writeLine: (line) => lines.push(line), writeError: () => undefined } },
    );

    expect(exitCode).toBe(0);
    expect(lines).toEqual(["Removed project/review from local config."]);
    expect(await readJson(join(cwd, ".trailstep", "config-local.json"))).toEqual({ workflows: {} });
    expect(await readJson(join(cwd, ".trailstep", "config.json"))).toEqual({
      workflows: { project: { review: "./shared-review.mjs" } },
    });
  });

  it("throws when running against a ref that is not in <namespace>/<name> form", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    const command = resolveCommand(["remove", "no-slash-here"]);
    await expect(
      command.run(command.parseArgs(["remove", "no-slash-here"]) as never, {
        cwd,
        homeDir: tmpDir(task),
        io: { writeLine: () => undefined, writeError: () => undefined },
      }),
    ).rejects.toThrow(/Invalid workflow ref/);
  });

  it("prints a non-blocking notice when a matching skill directory still exists", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./review.mjs" } },
    });
    await mkdir(join(cwd, ".trailstep", "skills", "trst-review"), { recursive: true });

    const command = resolveCommand(["remove", "project/review"]);
    const errors: string[] = [];
    await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });

    expect(
      errors.some((line) => line.includes("skill directory") && line.includes("not removed")),
    ).toBe(true);
    await expect(stat(join(cwd, ".trailstep", "skills", "trst-review"))).resolves.toBeTruthy();
  });

  it("deletes the generated MCP tool JSON when the last registration for the ref is removed", async ({
    task,
  }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./review.mjs" } },
    });
    await writeToolJson(cwd, "trst_review.json", "project/review");
    await writeToolJson(cwd, "trst_other.json", "project/other");

    const command = resolveCommand(["remove", "project/review"]);
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      homeDir: tmpDir(task),
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_review.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // Tool JSONs of other workflow refs are never touched.
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_other.json"))).resolves.toBeTruthy();
  });

  it("deletes a renamed registration's tool JSON by its recorded workflowRef", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { "my-review": "./review.mjs" } },
    });
    // The file is named after the workflow id ("review"), not the registration
    // name ("my-review"); the recorded workflowRef is what ties it to the ref.
    await writeToolJson(cwd, "trst_review.json", "project/my-review");

    const command = resolveCommand(["remove", "project/my-review"]);
    const exitCode = await command.run(
      command.parseArgs(["remove", "project/my-review"]) as never,
      {
        cwd,
        homeDir: tmpDir(task),
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_review.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("keeps the tool JSON while another scope still registers the same ref", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./shared-review.mjs" } },
    });
    await writeJson(join(cwd, ".trailstep", "config-local.json"), {
      workflows: { project: { review: "./shared-review.mjs" } },
    });
    await writeToolJson(cwd, "trst_review.json", "project/review");

    const command = resolveCommand(["remove", "project/review", "--scope", "local"]);
    const exitCode = await command.run(
      command.parseArgs(["remove", "project/review", "--scope", "local"]) as never,
      {
        cwd,
        homeDir: tmpDir(task),
        io: { writeLine: () => undefined, writeError: () => undefined },
      },
    );

    expect(exitCode).toBe(0);
    expect(await readJson(join(cwd, ".trailstep", "config-local.json"))).toEqual({ workflows: {} });
    // project scope still registers project/review, so its tool JSON stays live.
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_review.json"))).resolves.toBeTruthy();
  });

  it("does not delete a tool JSON that records a different workflowRef", async ({ task }) => {
    const cwd = tmpDir(task);
    await writeJson(join(cwd, ".trailstep", "config.json"), {
      workflows: { project: { review: "./review.mjs" } },
    });
    await writeToolJson(cwd, "trst_review.json", "legacy/review");

    const command = resolveCommand(["remove", "project/review"]);
    const exitCode = await command.run(command.parseArgs(["remove", "project/review"]) as never, {
      cwd,
      homeDir: tmpDir(task),
      io: { writeLine: () => undefined, writeError: () => undefined },
    });

    expect(exitCode).toBe(0);
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_review.json"))).resolves.toBeTruthy();
  });
});
