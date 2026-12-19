import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createPackageAddCommand,
  createPackageInstallRunner,
  createPackageInstallSnapshot,
  createPackageRemoveCommand,
  detectPackageManager,
  discardPackageInstallSnapshot,
  installPackage,
  PackageInstallError,
  packageInstallRootForScope,
} from "./installer.js";

async function writePackageJson(cwd: string, packageJson: Record<string, unknown> = {}) {
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "package.json"), JSON.stringify(packageJson, null, 2), "utf8");
}

describe("detectPackageManager", () => {
  it.each([
    ["pnpm-lock.yaml", "pnpm"],
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
  ] as const)("selects %s before packageManager metadata", async (lockfile, name) => {
    const cwd = join("node_modules", ".tmp-trailstep-package-manager-tests", `lockfile-${name}`);
    await writePackageJson(cwd, { packageManager: "npm@10.0.0" });
    await writeFile(join(cwd, lockfile), "", "utf8");

    await expect(detectPackageManager({ cwd })).resolves.toEqual({
      name,
      installCommand: { command: name, args: ["install"] },
      warnings: [],
    });
  });

  it("uses packageManager metadata when no known lockfile exists", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-package-manager-tests", task.id);
    await writePackageJson(cwd, { packageManager: "pnpm@10.13.1" });

    await expect(detectPackageManager({ cwd })).resolves.toEqual({
      name: "pnpm",
      installCommand: { command: "pnpm", args: ["install"] },
      warnings: [],
    });
  });

  it("defaults to npm with a warning when no known lockfile or packageManager exists", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-package-manager-tests", task.id);
    await writePackageJson(cwd);

    await expect(detectPackageManager({ cwd })).resolves.toEqual({
      name: "npm",
      installCommand: { command: "npm", args: ["install"] },
      warnings: ["No lockfile or packageManager field found; defaulting to npm."],
    });
  });
});

describe("createPackageAddCommand", () => {
  it.each([
    ["npm", "devDependencies", ["install", "--save-dev", "@acme/workflows@latest"]],
    ["npm", "dependencies", ["install", "--save", "@acme/workflows@latest"]],
    ["pnpm", "devDependencies", ["add", "--save-dev", "@acme/workflows@latest"]],
    ["pnpm", "dependencies", ["add", "@acme/workflows@latest"]],
    ["yarn", "devDependencies", ["add", "--dev", "@acme/workflows@latest"]],
    ["yarn", "dependencies", ["add", "@acme/workflows@latest"]],
    ["bun", "devDependencies", ["add", "--dev", "@acme/workflows@latest"]],
    ["bun", "dependencies", ["add", "@acme/workflows@latest"]],
  ] as const)("creates a %s %s add command", (packageManager, saveType, args) => {
    expect(
      createPackageAddCommand({
        packageManager,
        saveType,
        packageSpec: "@acme/workflows@latest",
      }),
    ).toEqual({ command: packageManager, args });
  });
  it("adds pnpm dependencies at the workspace root when requested", () => {
    expect(
      createPackageAddCommand({
        packageManager: "pnpm",
        saveType: "devDependencies",
        packageSpec: "@acme/workflows@latest",
        workspaceRoot: true,
      }),
    ).toEqual({
      command: "pnpm",
      args: ["add", "--save-dev", "--workspace-root", "@acme/workflows@latest"],
    });
  });
});

describe("createPackageRemoveCommand", () => {
  it.each([
    ["npm", ["uninstall", "@acme/workflows"]],
    ["pnpm", ["remove", "@acme/workflows"]],
    ["yarn", ["remove", "@acme/workflows"]],
    ["bun", ["remove", "@acme/workflows"]],
  ] as const)("creates a %s remove command", (packageManager, args) => {
    expect(createPackageRemoveCommand({ packageManager, packageName: "@acme/workflows" })).toEqual({
      command: packageManager,
      args,
    });
  });

  it("removes pnpm dependencies at the workspace root when requested", () => {
    expect(
      createPackageRemoveCommand({
        packageManager: "pnpm",
        packageName: "@acme/workflows",
        workspaceRoot: true,
      }),
    ).toEqual({
      command: "pnpm",
      args: ["remove", "--workspace-root", "@acme/workflows"],
    });
  });
});

describe("createPackageInstallRunner", () => {
  it("runs the detected install command through an injected package command runner", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-package-manager-tests", task.id);
    await writePackageJson(cwd);
    await writeFile(join(cwd, "pnpm-lock.yaml"), "", "utf8");
    const requests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const result = await createPackageInstallRunner({
      cwd,
      packageCommandRunner: async (request) => {
        requests.push(request);
        return { exitCode: 0, stdout: "installed" };
      },
    })();

    expect(requests).toEqual([{ command: "pnpm", args: ["install"], cwd }]);
    expect(result).toEqual({ exitCode: 0, stdout: "installed" });
  });
});

describe("packageInstallRootForScope", () => {
  it("uses the project root for local and project scopes and the user package store for global", () => {
    const context = { projectRoot: "/repo", homeDir: "/home/user" };
    expect(packageInstallRootForScope("local", context)).toBe("/repo");
    expect(packageInstallRootForScope("project", context)).toBe("/repo");
    expect(packageInstallRootForScope("global", context)).toBe(
      join("/home/user", ".trailstep", "packages"),
    );
  });
});

describe("installPackage", () => {
  it("bootstraps package.json and runs the detected package manager add command", async ({
    task,
  }) => {
    const projectRoot = join("node_modules", ".tmp-trailstep-package-manager-tests", task.id);
    const requests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const installed = await installPackage({
      scope: "project",
      projectRoot,
      packageSpec: "@example/provider@^1.0.0",
      saveType: "dependencies",
      packageCommandRunner: async (request) => {
        requests.push(request);
        return { exitCode: 0 };
      },
    });

    expect(installed).toEqual({ installScope: "project", installRoot: projectRoot });
    expect(requests).toEqual([
      {
        command: "npm",
        args: ["install", "--save", "@example/provider@^1.0.0"],
        cwd: projectRoot,
      },
    ]);
    await expect(readFile(join(projectRoot, "package.json"), "utf8")).resolves.toBe("{}\n");
  });

  it("throws a structured PackageInstallError with command and stderr on failure", async ({
    task,
  }) => {
    const projectRoot = join("node_modules", ".tmp-trailstep-package-manager-tests", task.id);

    await expect(
      installPackage({
        scope: "project",
        projectRoot,
        packageSpec: "@example/provider@bad",
        saveType: "dependencies",
        packageCommandRunner: async () => ({ exitCode: 3, stderr: "registry unreachable" }),
      }),
    ).rejects.toMatchObject({
      name: "PackageInstallError",
      installScope: "project",
      installRoot: projectRoot,
      packageSpec: "@example/provider@bad",
      exitCode: 3,
      stderr: "registry unreachable",
      message:
        "npm install --save @example/provider@bad failed for @example/provider@bad with exit code 3.\nregistry unreachable",
    });
    await expect(
      installPackage({
        scope: "project",
        projectRoot,
        packageSpec: "@example/provider@bad2",
        saveType: "dependencies",
        packageCommandRunner: async () => ({ exitCode: 4 }),
      }),
    ).rejects.toBeInstanceOf(PackageInstallError);
  });
});

describe("discardPackageInstallSnapshot", () => {
  it("reports a cleanup warning without throwing when temporary backup removal fails", async ({
    task,
  }) => {
    const installRoot = join(
      "node_modules",
      ".tmp-trailstep-package-manager-tests",
      `${task.id}-discard`,
    );
    const packageDir = join(installRoot, "node_modules", "@scope", "pkg");
    await mkdir(packageDir, { recursive: true });
    await writeFile(join(packageDir, "package.json"), "{}\n", "utf8");
    const snapshot = await createPackageInstallSnapshot({
      installRoot,
      packageName: "@scope/pkg",
    });
    const packageDirectory = snapshot.packageDirectory;
    if (packageDirectory?.backupRoot === undefined) {
      throw new Error("expected package directory backup");
    }
    const blockingFile = join(installRoot, "blocking-file");
    await writeFile(blockingFile, "file\n", "utf8");
    const errors: string[] = [];

    await expect(
      discardPackageInstallSnapshot(
        {
          ...snapshot,
          packageDirectory: {
            ...packageDirectory,
            backupRoot: join(blockingFile, "backup"),
          },
        },
        { writeError: (line) => errors.push(line) },
      ),
    ).resolves.toBeUndefined();

    expect(errors.join("\n")).toMatch(
      /Warning: failed to clean up temporary package install backups/,
    );
    await rm(packageDirectory.backupRoot, { recursive: true, force: true });
  });
});
