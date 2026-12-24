import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../../index.js";
import { markProjectRoot } from "../../../../../test-support/project-root-fixture.js";
import { TEST_CUSTOM_PROVIDERS } from "../../../../../test-support/provider-fixtures.js";

function workflowPackageMetadata({
  installScope = "project",
  packageName = "@acme/workflows",
  requestedRange = "^1.0.0",
  targetRef,
  workflowName,
  exportName = workflowName,
}: {
  readonly installScope?: "project" | "global";
  readonly packageName?: string;
  readonly requestedRange?: string;
  readonly targetRef?: string;
  readonly workflowName: string;
  readonly exportName?: string;
}): Record<string, unknown> {
  return {
    kind: "package",
    sourceType: "npm",
    packageName,
    requestedSpec: `${packageName}@${requestedRange}`,
    requestedRange,
    installScope,
    targetRef: targetRef ?? `${packageName}#${workflowName}`,
    workflowName,
    exportName,
  };
}

describe("updateCommand", () => {
  it("blocks TrailStep self-updates on removed-symbol findings before package.json mutation", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      JSON.stringify({
        dependencies: { "@trailstep/core": "0.1.0", "@trailstep/authoring": "0.1.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "@acme/trailstep-workflows" } } }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ name: "@acme/trailstep-workflows", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "index.mjs"),
      "import { removedStep } from '@trailstep/authoring';\nexport const review = {};\n",
      "utf8",
    );
    const originalPackageJson = await readFile(packageJsonPath, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: latestTrailStepOne,
      deprecationManifest: [removedAuthoringSymbol],
    });

    expect(exitCode).toBe(1);
    expect(lines.join("\n")).toContain("@trailstep/authoring/removedStep");
    expect(errors.join("\n")).toMatch(/blocking deprecation findings/i);
    expect(await readFile(packageJsonPath, "utf8")).toBe(originalPackageJson);
  });

  it("allows a blocked TrailStep self-update preflight with --force and prints a warning", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: { "@trailstep/core": "0.1.0", "@trailstep/authoring": "0.1.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "@acme/trailstep-workflows" } } }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ name: "@acme/trailstep-workflows", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "index.mjs"),
      "import { removedStep } from '@trailstep/authoring';\nexport const review = {};\n",
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes", "--force"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: latestTrailStepOne,
      deprecationManifest: [removedAuthoringSymbol],
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toMatch(/Warning: --force/);
    expect(lines.join("\n")).toContain("Planned TrailStep package updates:");
  });

  it("allows warning-only findings and still prints them", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: { "@trailstep/core": "0.1.0", "@trailstep/authoring": "0.1.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "@acme/trailstep-workflows" } } }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ name: "@acme/trailstep-workflows", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "index.mjs"),
      "import { oldStep } from '@trailstep/authoring';\nexport const review = {};\n",
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: latestTrailStepOne,
      deprecationManifest: [{ ...removedAuthoringSymbol, symbol: "oldStep", removedIn: undefined }],
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("warning @trailstep/authoring/oldStep");
    expect(lines.join("\n")).toContain("Planned TrailStep package updates:");
  });

  it("includes directly registered workflow files in TrailStep self-update preflight scanning", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, "workflows"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: { "@trailstep/core": "0.1.0", "@trailstep/authoring": "0.1.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "./workflows/review.mjs" } } }),
      "utf8",
    );
    await writeFile(
      join(cwd, "workflows", "review.mjs"),
      "import { removedStep } from '@trailstep/authoring';\nexport const review = {};\n",
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: latestTrailStepOne,
      deprecationManifest: [removedAuthoringSymbol],
    });

    expect(exitCode).toBe(1);
    expect(lines.join("\n")).toContain("workflows/review.mjs");
    expect(lines.join("\n")).toContain("removedStep");
    expect(errors).toEqual([
      "Update blocked: blocking deprecation findings found. Re-run with --force to continue.",
    ]);
  });

  it("prints all findings before the blocking error line", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: { "@trailstep/core": "0.1.0", "@trailstep/authoring": "0.1.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "@acme/trailstep-workflows" } } }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ name: "@acme/trailstep-workflows", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "index.mjs"),
      "import { removedStep, removedWorkflow } from '@trailstep/authoring';\nexport const review = {};\n",
      "utf8",
    );
    const output: string[] = [];

    await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: {
        writeLine: (line) => output.push(`line:${line}`),
        writeError: (line) => output.push(`error:${line}`),
      },
      packageCommandRunner: latestTrailStepOne,
      deprecationManifest: [
        removedAuthoringSymbol,
        { ...removedAuthoringSymbol, symbol: "removedWorkflow" },
      ],
    });

    const rendered = output.join("\n");
    expect(rendered.indexOf("removedStep")).toBeLessThan(rendered.indexOf("blocking deprecation"));
    expect(rendered.indexOf("removedWorkflow")).toBeLessThan(
      rendered.indexOf("blocking deprecation"),
    );
  });

  it("returns a no-op result without running workflow fallback when no TrailStep packages are present", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("No TrailStep package dependencies found in package.json");
    expect(errors).toEqual([]);
  });

  it("updates the global TrailStep CLI for a bare update", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install" || request.args[0] === "add") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return { exitCode: 0, stdout: JSON.stringify([{ version: "2.0.0" }]) };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Planned global TrailStep CLI update:");
    expect(lines.join("\n")).toContain("@trailstep/cli:");
    expect(installRequests).toEqual([
      { command: "npm", args: ["install", "--global", "@trailstep/cli@2.0.0"], cwd },
    ]);
  });

  it("refreshes tracked TrailStep skill installs after a global CLI update", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`);
    await mkdir(cwd, { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeFile(join(homeDir, ".claude.json"), "{}", "utf8");
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    await writeFile(
      join(homeDir, ".trailstep", "config.json"),
      JSON.stringify({
        skillInstallations: {
          trailstep: {
            source: "@trailstep/cli/trailstep-skill",
            target: "user",
            contentHash: "sha256:old",
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const skillRuns: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await main({
      argv: ["update", "--assume-yes"],
      cwd,
      homeDir,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      skillsCliResolver: async () => "skills.js",
      skillsCliProcessRunner: async (command, args) => {
        skillRuns.push({ command, args });
        return { exitCode: 0 };
      },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          return { exitCode: 0 };
        }
        return { exitCode: 0, stdout: JSON.stringify([{ version: "2.0.0" }]) };
      },
    });

    const config = JSON.parse(
      await readFile(join(homeDir, ".trailstep", "config.json"), "utf8"),
    ) as {
      skillInstallations: {
        trailstep: { contentHash: string };
        "trailstep-authoring": { contentHash: string };
      };
    };
    expect(exitCode).toBe(0);
    expect(lines).toContain("Refreshed tracked TrailStep skill installation(s).");
    expect(skillRuns).toHaveLength(2);
    expect(skillRuns[0]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y", "-g"]);
    expect(skillRuns[1]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y", "-g"]);
    expect(config.skillInstallations.trailstep.contentHash).not.toBe("sha256:old");
    expect(config.skillInstallations["trailstep-authoring"].contentHash).toMatch(/^sha256:/u);
  });

  it("refreshes tracked project TrailStep skills for detected project agents only", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-project-refresh`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, ".claude"), { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        skillInstallations: {
          trailstep: {
            source: "@trailstep/cli/trailstep-skill",
            target: "project",
            contentHash: "sha256:old",
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const skillRuns: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      skillsCliResolver: async () => "skills.js",
      skillsCliProcessRunner: async (command, args) => {
        skillRuns.push({ command, args });
        return { exitCode: 0 };
      },
    });

    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      skillInstallations: {
        trailstep: { contentHash: string };
        "trailstep-authoring": { contentHash: string };
      };
    };
    expect(exitCode).toBe(0);
    expect(lines).toContain("Refreshed tracked TrailStep skill installation(s).");
    expect(skillRuns).toHaveLength(2);
    expect(skillRuns[0]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
    expect(skillRuns[1]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
    expect(config.skillInstallations.trailstep.contentHash).not.toBe("sha256:old");
    expect(config.skillInstallations["trailstep-authoring"].contentHash).toMatch(/^sha256:/u);
  });

  it("refreshes tracked project TrailStep skills in the project root from a nested directory", async ({
    task,
  }) => {
    const root = resolve(
      join(
        "node_modules",
        ".tmp-trailstep-update-command-tests",
        `${task.id}-nested-skill-refresh`,
      ),
    );
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await mkdir(join(root, ".trailstep"), { recursive: true });
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    await writeFile(
      join(root, ".trailstep", "config.json"),
      JSON.stringify({
        skillInstallations: {
          trailstep: {
            source: "@trailstep/cli/trailstep-skill",
            target: "project",
            contentHash: "sha256:old",
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const skillRuns: Array<{
      command: string;
      args: readonly string[];
      options: { cwd: string } | undefined;
    }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      homeDir: join(root, "home"),
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      skillsCliResolver: async () => "skills.js",
      skillsCliProcessRunner: async (command, args, options) => {
        skillRuns.push({ command, args, options });
        return { exitCode: 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines).toContain("Refreshed tracked TrailStep skill installation(s).");
    expect(skillRuns).toHaveLength(2);
    expect(skillRuns.every((run) => resolve(run.options?.cwd ?? "") === root)).toBe(true);
    expect(skillRuns[0]?.args.slice(3)).toEqual(["--agent", "claude-code", "-y"]);
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("warns and leaves tracked skill markers unchanged when no supported agents are detected", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-no-skill-agents`),
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-update-command-tests",
      `${task.id}-no-skill-agents-home`,
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    await writeFile(
      join(homeDir, ".trailstep", "config.json"),
      JSON.stringify({
        skillInstallations: {
          trailstep: {
            source: "@trailstep/cli/trailstep-skill",
            target: "user",
            contentHash: "sha256:old",
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];
    const skillRuns: Array<{ command: string; args: readonly string[] }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      homeDir,
      env: {},
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      skillsCliResolver: async () => "skills.js",
      skillsCliProcessRunner: async (command, args) => {
        skillRuns.push({ command, args });
        return { exitCode: 0 };
      },
    });

    const config = JSON.parse(
      await readFile(join(homeDir, ".trailstep", "config.json"), "utf8"),
    ) as {
      skillInstallations: Record<string, unknown>;
    };
    expect(exitCode).toBe(0);
    expect(errors.join("\n")).toContain("no supported coding agents detected");
    expect(lines).not.toContain("Refreshed tracked TrailStep skill installation(s).");
    expect(skillRuns).toHaveLength(0);
    expect(config.skillInstallations).toEqual({
      trailstep: {
        source: "@trailstep/cli/trailstep-skill",
        target: "user",
        contentHash: "sha256:old",
      },
    });
  });

  it("prints a global CLI no-op when the installed CLI is current", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    const currentVersion = JSON.parse(await readFile("package.json", "utf8")) as {
      version: string;
    };
    const lines: string[] = [];
    const installRequests: unknown[] = [];

    const exitCode = await main({
      argv: ["update", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
        }
        return { exitCode: 0, stdout: JSON.stringify([{ version: currentVersion.version }]) };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Global TrailStep CLI is already current");
    expect(installRequests).toEqual([]);
  });

  it("prints planned TrailStep self-update package changes without writing files", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: {
          "@trailstep/core": "^0.0.1",
          "@trailstep/authoring": "^0.0.1",
          "@trailstep/cli": "^0.0.1",
        },
      }),
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      prompts: { text: async () => "", select: async () => "", confirm: async () => false },
      packageCommandRunner: async (request) => {
        const metadata: Record<string, unknown> = {
          "@trailstep/core": [{ version: "1.0.0" }],
          "@trailstep/authoring": [
            { version: "1.0.0", peerDependencies: { "@trailstep/core": "^1.0.0" } },
          ],
          "@trailstep/cli": [
            { version: "1.0.0", peerDependencies: { "@trailstep/core": "^1.0.0" } },
          ],
          "@trailstep/mcp": [{ version: "1.0.0", peerDependencies: { "@trailstep/core": "*" } }],
          "@trailstep/provider-claude": [{ version: "1.0.0" }],
          "@trailstep/provider-codex": [{ version: "1.0.0" }],
          "@trailstep/provider-gemini": [{ version: "1.0.0" }],
          "@trailstep/provider-pi": [{ version: "1.0.0" }],
        };
        const packageName = String(request.args[1]).replace(/@\*$/u, "");
        return {
          exitCode: 0,
          stdout: JSON.stringify(metadata[packageName] ?? [{ version: "1.0.0" }]),
        };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("@trailstep/core: ^0.0.1 -> 1.0.0");
    expect(
      await import("node:fs/promises").then((fs) => fs.readFile(join(cwd, "package.json"), "utf8")),
    ).toContain("^0.0.1");
  });

  it("prints workflow package update targets and local-file skips without writing files", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: {
          project: {
            review: "./workflows/review.mjs",
            release: "@acme/workflows#release",
          },
        },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async () => ({
        exitCode: 0,
        stdout: JSON.stringify([{ version: "1.1.0" }]),
      }),
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain(
      "Skipped project/review: local file source, no version to update.",
    );
    expect(lines.join("\n")).toContain("@acme/workflows");
    expect(
      await import("node:fs/promises").then((fs) =>
        fs.readFile(join(cwd, ".trailstep", "config.json"), "utf8"),
      ),
    ).toContain("@acme/workflows#release");
  });

  it("re-applies missing package recommendedConfig additively and warns on conflicts", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        customProviders: TEST_CUSTOM_PROVIDERS,
        agents: {
          reviewer: [{ provider: "claude" }],
          expert: [{ provider: "claude" }],
        },
        workflows: {
          project: { release: "@acme/workflows#release" },
          release: { agents: { delegateAgent: [{ ref: "expert" }] } },
        },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { release: "./dist/release.mjs#releaseWorkflow" },
          recommendedConfig: {
            agents: {
              reviewer: [{ provider: "pi", model: "glm" }],
              planner: [{ provider: "pi", model: "mimo" }],
            },
            workflows: {
              release: {
                agents: {
                  delegateAgent: [{ ref: "planner" }],
                  slicer: [{ ref: "planner" }],
                },
              },
            },
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: latestWorkflowPackage,
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain(
      "Applied recommended config from @acme/workflows: added 1 agent(s), 1 workflow role mapping(s).",
    );
    expect(errors.join("\n")).toContain(
      "Warning: recommended config conflict: @acme/workflows agents.reviewer already exists; leaving existing value unchanged.",
    );
    expect(errors.join("\n")).toContain(
      "Warning: recommended config conflict: @acme/workflows workflows.release.agents.delegateAgent already exists; leaving existing value unchanged.",
    );
    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      agents?: Record<string, unknown>;
      workflows?: Record<string, Record<string, unknown>>;
    };
    expect(config.agents?.reviewer).toEqual([{ provider: "claude" }]);
    expect(config.agents?.planner).toEqual([{ provider: "pi", model: "mimo" }]);
    expect(config.workflows?.project?.release).toBe("@acme/workflows#release");
    const releaseAgents = config.workflows?.release?.agents as Record<string, unknown> | undefined;
    expect(releaseAgents?.delegateAgent).toEqual([{ ref: "expert" }]);
    expect(releaseAgents?.slicer).toEqual([{ ref: "planner" }]);
  });

  it("scopes recommendedConfig re-application to the requested --workflow ref", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const releaseDir = join(cwd, "node_modules", "@acme", "release-workflows");
    const otherDir = join(cwd, "node_modules", "@acme", "other-workflows");
    await mkdir(releaseDir, { recursive: true });
    await mkdir(otherDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: {
          "@acme/release-workflows": "^1.0.0",
          "@acme/other-workflows": "^1.0.0",
        },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        customProviders: TEST_CUSTOM_PROVIDERS,
        agents: {},
        workflows: {
          project: {
            release: "@acme/release-workflows#release",
            other: "@acme/other-workflows#other",
          },
        },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              packageName: "@acme/release-workflows",
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
            other: workflowPackageMetadata({
              packageName: "@acme/other-workflows",
              workflowName: "other",
              exportName: "otherWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(releaseDir, "package.json"),
      JSON.stringify({
        name: "@acme/release-workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { release: "./dist/release.mjs#releaseWorkflow" },
          recommendedConfig: {
            agents: { plannerA: [{ provider: "pi", model: "mimo" }] },
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(otherDir, "package.json"),
      JSON.stringify({
        name: "@acme/other-workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { other: "./dist/other.mjs#otherWorkflow" },
          recommendedConfig: {
            agents: { plannerB: [{ provider: "pi", model: "mimo" }] },
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflow=project/release", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          return { exitCode: 0, stdout: "" };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ version: "1.0.0" }, { version: "1.1.0" }]),
        };
      },
    });

    expect(exitCode).toBe(0);
    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      agents?: Record<string, unknown>;
    };
    expect(config.agents?.plannerA).toEqual([{ provider: "pi", model: "mimo" }]);
    expect(config.agents?.plannerB).toBeUndefined();
    expect(lines.join("\n")).toContain("Applied recommended config from @acme/release-workflows");
    expect(lines.join("\n")).not.toContain("@acme/other-workflows");
  });

  it("re-reads recommendedConfig after install so a newly published recommendation is applied", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-fresh-config`),
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-update-command-tests",
      `${task.id}-fresh-config-home`,
    );
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        customProviders: TEST_CUSTOM_PROVIDERS,
        agents: {},
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { release: "./dist/release.mjs#releaseWorkflow" },
          recommendedConfig: { agents: { oldPlanner: [{ provider: "pi", model: "mimo" }] } },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          await writeFile(
            join(packageDir, "package.json"),
            JSON.stringify({
              name: "@acme/workflows",
              version: "1.1.0",
              trailstep: {
                workflows: { release: "./dist/release.mjs#releaseWorkflow" },
                recommendedConfig: { agents: { newPlanner: [{ provider: "pi", model: "mimo" }] } },
              },
            }),
            "utf8",
          );
          return { exitCode: 0 };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ version: "1.0.0" }, { version: "1.1.0" }]),
        };
      },
    });

    expect(exitCode).toBe(0);
    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      agents?: Record<string, unknown>;
    };
    expect(config.agents?.newPlanner).toEqual([{ provider: "pi", model: "mimo" }]);
    expect(config.agents?.oldPlanner).toBeUndefined();
    expect(lines.join("\n")).toContain(
      "Applied recommended config from @acme/workflows: added 1 agent(s), 0 workflow role mapping(s).",
    );
  });

  it("applies a package's first-ever recommendation published during update (AS7-4)", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-first-config`),
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-update-command-tests",
      `${task.id}-first-config-home`,
    );
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        customProviders: TEST_CUSTOM_PROVIDERS,
        agents: {},
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { release: "./dist/release.mjs#releaseWorkflow" },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          await writeFile(
            join(packageDir, "package.json"),
            JSON.stringify({
              name: "@acme/workflows",
              version: "1.1.0",
              trailstep: {
                workflows: { release: "./dist/release.mjs#releaseWorkflow" },
                recommendedConfig: {
                  agents: { firstPlanner: [{ provider: "pi", model: "mimo" }] },
                },
              },
            }),
            "utf8",
          );
          return { exitCode: 0 };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ version: "1.0.0" }, { version: "1.1.0" }]),
        };
      },
    });

    expect(exitCode).toBe(0);
    expect(errors.join("\n")).not.toContain("fatal error");
    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      agents?: Record<string, unknown>;
    };
    expect(config.agents?.firstPlanner).toEqual([{ provider: "pi", model: "mimo" }]);
    expect(lines.join("\n")).toContain(
      "Applied recommended config from @acme/workflows: added 1 agent(s), 0 workflow role mapping(s).",
    );
  });

  it("warns about recommended config conflicts without rewriting config when nothing is missing", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }),
      "utf8",
    );
    const configJson = JSON.stringify({
      agents: {
        reviewer: [{ provider: "claude" }],
        planner: [{ provider: "pi", model: "mimo" }],
      },
      workflows: {
        project: { release: "@acme/workflows#release" },
        release: {
          agents: {
            delegateAgent: [{ ref: "expert" }],
            slicer: [{ ref: "planner" }],
          },
        },
      },
      workflowMetadata: {
        project: {
          release: workflowPackageMetadata({
            workflowName: "release",
            exportName: "releaseWorkflow",
          }),
        },
      },
    });
    await writeFile(join(cwd, ".trailstep", "config.json"), configJson, "utf8");
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { release: "./dist/release.mjs#releaseWorkflow" },
          recommendedConfig: {
            agents: {
              reviewer: [{ provider: "pi", model: "glm" }],
              planner: [{ provider: "pi", model: "mimo" }],
            },
            workflows: {
              release: {
                agents: {
                  delegateAgent: [{ ref: "planner" }],
                  slicer: [{ ref: "planner" }],
                },
              },
            },
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: latestWorkflowPackage,
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).not.toContain("Applied recommended config");
    expect(errors.join("\n")).toContain("Warning: recommended config conflict");
    expect(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")).toBe(configJson);
  });

  it("blocks updating a registered bundle workflow when another workflow in the bundle has a blocking finding", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "node_modules", "@trailstep", "authoring"), { recursive: true });
    await mkdir(join(packageDir, "dist"), { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      JSON.stringify({
        dependencies: {
          "@trailstep/authoring": "1.0.0",
          "@acme/workflows": "^1.0.0",
        },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, "node_modules", "@trailstep", "authoring", "package.json"),
      JSON.stringify({ name: "@trailstep/authoring", version: "1.0.0" }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        trailstep: {
          workflows: {
            release: "./dist/release.mjs#releaseWorkflow",
            cleanup: "./dist/cleanup.mjs#cleanupWorkflow",
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "dist", "release.mjs"),
      "export const release = {};\n",
      "utf8",
    );
    await writeFile(
      join(packageDir, "dist", "cleanup.mjs"),
      "import { removedStep } from '@trailstep/authoring';\nexport const cleanup = {};\n",
      "utf8",
    );
    const originalPackageJson = await readFile(packageJsonPath, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const blockedExitCode = await main({
      argv: ["update", "--workflow=project/release", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: latestWorkflowPackage,
      deprecationManifest: [removedAuthoringSymbol],
    });

    expect(blockedExitCode).toBe(1);
    expect(lines.join("\n")).toContain("dist/cleanup.mjs");
    expect(lines.join("\n")).toContain("@trailstep/authoring/removedStep");
    expect(errors.join("\n")).toMatch(/blocking deprecation findings/i);
    expect(await readFile(packageJsonPath, "utf8")).toBe(originalPackageJson);

    const forceLines: string[] = [];
    const forceExitCode = await main({
      argv: ["update", "--workflow=project/release", "--assume-yes", "--force"],
      cwd,
      io: { writeLine: (line) => forceLines.push(line), writeError: () => undefined },
      packageCommandRunner: latestWorkflowPackage,
      deprecationManifest: [removedAuthoringSymbol],
    });

    expect(forceExitCode).toBe(0);
    expect(forceLines.join("\n")).toMatch(/Warning: --force/);
    expect(forceLines.join("\n")).toContain("Planned workflow package updates:");
  });

  it("blocks global workflow package update when another workflow in the package has a blocking finding", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`);
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    const packageDir = join(globalInstallRoot, "node_modules", "@acme", "global-workflows");
    const globalPackageJsonPath = join(globalInstallRoot, "package.json");
    const cwdPackageJsonPath = join(cwd, "package.json");
    await mkdir(join(cwd, "node_modules", "@trailstep", "authoring"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await mkdir(join(packageDir, "dist"), { recursive: true });
    await writeFile(join(globalInstallRoot, "package-lock.json"), "", "utf8");
    await writeFile(
      cwdPackageJsonPath,
      JSON.stringify({ dependencies: { "@trailstep/authoring": "1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, "node_modules", "@trailstep", "authoring", "package.json"),
      JSON.stringify({ name: "@trailstep/authoring", version: "1.0.0" }),
      "utf8",
    );
    await writeFile(
      globalPackageJsonPath,
      JSON.stringify({ dependencies: { "@acme/global-workflows": "^1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(homeDir, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { global: { review: "@acme/global-workflows#review" } },
        workflowMetadata: {
          global: {
            review: workflowPackageMetadata({
              installScope: "global",
              packageName: "@acme/global-workflows",
              workflowName: "review",
              exportName: "reviewWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/global-workflows",
        version: "1.0.0",
        trailstep: {
          workflows: {
            review: "./dist/review.mjs#reviewWorkflow",
            cleanup: "./dist/cleanup.mjs#cleanupWorkflow",
          },
        },
      }),
      "utf8",
    );
    await writeFile(join(packageDir, "dist", "review.mjs"), "export const review = {};\n", "utf8");
    await writeFile(
      join(packageDir, "dist", "cleanup.mjs"),
      "import { removedStep } from '@trailstep/authoring';\nexport const cleanup = {};\n",
      "utf8",
    );
    const originalGlobalPackageJson = await readFile(globalPackageJsonPath, "utf8");
    const originalCwdPackageJson = await readFile(cwdPackageJsonPath, "utf8");
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const packageCommandRunner = async (request: {
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string;
    }) => {
      if (request.args[0] === "install") {
        installRequests.push(request);
        return { exitCode: 0 };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify([{ version: "1.0.0" }, { version: "1.1.0" }]),
      };
    };
    const lines: string[] = [];
    const errors: string[] = [];

    const blockedExitCode = await main({
      argv: ["update", "--workflow=global/review", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner,
      deprecationManifest: [removedAuthoringSymbol],
    });

    const blockedOutput = lines.join("\n");
    const normalizedBlockedOutput = blockedOutput.replace(/\\/gu, "/");
    const expectedCleanupSource = join(packageDir, "dist", "cleanup.mjs").replace(/\\/gu, "/");
    expect(blockedExitCode).toBe(1);
    expect(normalizedBlockedOutput).toContain(expectedCleanupSource);
    expect(blockedOutput).toContain("@trailstep/authoring/removedStep");
    expect(errors.join("\n")).toMatch(/blocking deprecation findings/i);
    expect(await readFile(globalPackageJsonPath, "utf8")).toBe(originalGlobalPackageJson);
    expect(await readFile(cwdPackageJsonPath, "utf8")).toBe(originalCwdPackageJson);
    expect(installRequests).toEqual([]);

    const forceLines: string[] = [];
    const forceExitCode = await main({
      argv: ["update", "--workflow=global/review", "--assume-yes", "--force"],
      cwd,
      homeDir,
      io: { writeLine: (line) => forceLines.push(line), writeError: () => undefined },
      packageCommandRunner,
      deprecationManifest: [removedAuthoringSymbol],
    });

    const globalPackageJson = JSON.parse(await readFile(globalPackageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(forceExitCode).toBe(0);
    expect(forceLines.join("\n")).toMatch(/Warning: --force/);
    expect(forceLines.join("\n")).toContain(
      `@acme/global-workflows (global install root: ${globalInstallRoot})`,
    );
    expect(globalPackageJson.dependencies["@acme/global-workflows"]).toBe("^1.1.0");
    expect(await readFile(cwdPackageJsonPath, "utf8")).toBe(originalCwdPackageJson);
    expect(installRequests).toEqual([
      { command: "npm", args: ["install"], cwd: globalInstallRoot },
    ]);
  });

  it("uses target TrailStep versions during self-update preflight", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "trailstep-workflows");
    await mkdir(packageDir, { recursive: true });
    await mkdir(join(cwd, "node_modules", "@trailstep", "authoring"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        dependencies: { "@trailstep/core": "0.1.0", "@trailstep/authoring": "0.1.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, "node_modules", "@trailstep", "authoring", "package.json"),
      JSON.stringify({ name: "@trailstep/authoring", version: "0.1.0" }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "@acme/trailstep-workflows" } } }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({ name: "@acme/trailstep-workflows", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "index.mjs"),
      "import { futureRemoval } from '@trailstep/authoring';\nexport const review = {};\n",
      "utf8",
    );
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: latestTrailStepTwo,
      deprecationManifest: [
        {
          ...removedAuthoringSymbol,
          symbol: "futureRemoval",
          deprecatedSince: "1.5.0",
          removedIn: "2.0.0",
        },
      ],
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/blocking deprecation findings/i);
  });

  it("uses target TrailStep versions for workflow package preflight during --all", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const packageDir = join(cwd, "node_modules", "@acme", "workflows");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(cwd, "node_modules", "@trailstep", "authoring"), { recursive: true });
    await mkdir(join(packageDir, "dist"), { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      JSON.stringify({
        dependencies: {
          "@trailstep/core": "1.0.0",
          "@trailstep/authoring": "1.0.0",
          "@acme/workflows": "1.0.0",
        },
      }),
      "utf8",
    );
    await writeFile(
      join(cwd, "node_modules", "@trailstep", "authoring", "package.json"),
      JSON.stringify({ name: "@trailstep/authoring", version: "1.0.0" }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/workflows",
        version: "1.0.0",
        trailstep: {
          workflows: {
            release: "./dist/release.mjs#releaseWorkflow",
            cleanup: "./dist/cleanup.mjs#cleanupWorkflow",
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(packageDir, "dist", "release.mjs"),
      "export const release = {};\n",
      "utf8",
    );
    await writeFile(
      join(packageDir, "dist", "cleanup.mjs"),
      "import { futureRemoval } from '@trailstep/authoring';\nexport const cleanup = {};\n",
      "utf8",
    );
    const originalPackageJson = await readFile(packageJsonPath, "utf8");
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--all", "--assume-yes"],
      cwd,
      homeDir: join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`),
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: latestTrailStepTwoAndWorkflowPackage,
      deprecationManifest: [
        {
          ...removedAuthoringSymbol,
          symbol: "futureRemoval",
          deprecatedSince: "1.5.0",
          removedIn: "2.0.0",
        },
      ],
    });

    expect(exitCode).toBe(1);
    expect(lines.join("\n")).toContain("dist/cleanup.mjs");
    expect(errors.join("\n")).toMatch(/blocking deprecation findings/i);
    expect(await readFile(packageJsonPath, "utf8")).toBe(originalPackageJson);
  });

  it("applies workflow package updates in project and global install roots", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`);
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(globalInstallRoot, { recursive: true });
    await writeFile(join(cwd, "pnpm-lock.yaml"), "", "utf8");
    await writeFile(join(globalInstallRoot, "package-lock.json"), "", "utf8");
    const projectPackageJsonPath = join(cwd, "package.json");
    const globalPackageJsonPath = join(globalInstallRoot, "package.json");
    await writeFile(
      projectPackageJsonPath,
      `${JSON.stringify(
        {
          dependencies: {
            "@acme/project-workflows": "^1.0.0",
            "@acme/untouched-project": "^9.0.0",
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      globalPackageJsonPath,
      `${JSON.stringify(
        {
          dependencies: {
            "@acme/global-workflows": "~2.0.0",
            "@acme/untouched-global": "~8.0.0",
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { release: "@acme/project-workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              packageName: "@acme/project-workflows",
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeFile(
      join(homeDir, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { global: { review: "@acme/global-workflows#review" } },
        workflowMetadata: {
          global: {
            review: workflowPackageMetadata({
              installScope: "global",
              packageName: "@acme/global-workflows",
              requestedRange: "~2.0.0",
              workflowName: "review",
              exportName: "reviewWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await mkdir(join(cwd, "node_modules", "@acme", "project-workflows"), { recursive: true });
    await writeFile(
      join(cwd, "node_modules", "@acme", "project-workflows", "package.json"),
      JSON.stringify({ name: "@acme/project-workflows", version: "1.0.0" }),
      "utf8",
    );
    await mkdir(join(globalInstallRoot, "node_modules", "@acme", "global-workflows"), {
      recursive: true,
    });
    await writeFile(
      join(globalInstallRoot, "node_modules", "@acme", "global-workflows", "package.json"),
      JSON.stringify({ name: "@acme/global-workflows", version: "2.0.0" }),
      "utf8",
    );
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const viewedCwds: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        viewedCwds.push(request.cwd);
        const packageName = String(request.args[1]).replace(/@\*$/u, "");
        const versions: Record<string, readonly string[]> = {
          "@acme/project-workflows": ["1.0.0", "1.1.0"],
          "@acme/global-workflows": ["2.0.0", "2.1.0"],
        };
        return {
          exitCode: 0,
          stdout: JSON.stringify((versions[packageName] ?? []).map((version) => ({ version }))),
        };
      },
    });

    const projectPackageJson = JSON.parse(await readFile(projectPackageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    const globalPackageJson = JSON.parse(await readFile(globalPackageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain(`@acme/project-workflows (project install root: ${cwd})`);
    expect(lines.join("\n")).toContain(
      `@acme/global-workflows (global install root: ${globalInstallRoot})`,
    );
    expect(projectPackageJson.dependencies["@acme/project-workflows"]).toBe("^1.1.0");
    expect(projectPackageJson.dependencies["@acme/untouched-project"]).toBe("^9.0.0");
    expect(projectPackageJson.dependencies["@acme/global-workflows"]).toBeUndefined();
    expect(globalPackageJson.dependencies["@acme/global-workflows"]).toBe("~2.1.0");
    expect(globalPackageJson.dependencies["@acme/untouched-global"]).toBe("~8.0.0");
    expect(globalPackageJson.dependencies["@acme/project-workflows"]).toBeUndefined();
    expect(viewedCwds).toEqual([cwd, globalInstallRoot]);
    expect(installRequests).toEqual([
      { command: "pnpm", args: ["install"], cwd },
      { command: "npm", args: ["install"], cwd: globalInstallRoot },
    ]);
  });

  it("updates only the selected global workflow package root", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`);
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await mkdir(globalInstallRoot, { recursive: true });
    await writeFile(join(cwd, "pnpm-lock.yaml"), "", "utf8");
    await writeFile(join(globalInstallRoot, "package-lock.json"), "", "utf8");
    const projectPackageJsonPath = join(cwd, "package.json");
    const globalPackageJsonPath = join(globalInstallRoot, "package.json");
    await writeFile(
      projectPackageJsonPath,
      `${JSON.stringify({ dependencies: { "@acme/project-workflows": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      globalPackageJsonPath,
      `${JSON.stringify({ dependencies: { "@acme/global-workflows": "^2.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { review: "@acme/project-workflows#review" } },
        workflowMetadata: {
          project: {
            review: workflowPackageMetadata({
              packageName: "@acme/project-workflows",
              workflowName: "review",
              exportName: "reviewWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(homeDir, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { global: { review: "@acme/global-workflows#review" } },
        workflowMetadata: {
          global: {
            review: workflowPackageMetadata({
              installScope: "global",
              packageName: "@acme/global-workflows",
              requestedRange: "^2.0.0",
              workflowName: "review",
              exportName: "reviewWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    const originalProjectPackageJson = await readFile(projectPackageJsonPath, "utf8");
    const lines: string[] = [];
    const viewedCwds: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--workflow=global/review", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        viewedCwds.push(request.cwd);
        const packageName = String(request.args[1]).replace(/@\*$/u, "");
        const versions: Record<string, readonly string[]> = {
          "@acme/project-workflows": ["1.0.0", "1.1.0"],
          "@acme/global-workflows": ["2.0.0", "2.1.0"],
        };
        return {
          exitCode: 0,
          stdout: JSON.stringify((versions[packageName] ?? []).map((version) => ({ version }))),
        };
      },
    });

    const globalPackageJson = JSON.parse(await readFile(globalPackageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain(
      `@acme/global-workflows (global install root: ${globalInstallRoot})`,
    );
    expect(lines.join("\n")).not.toContain("@acme/project-workflows");
    expect(await readFile(projectPackageJsonPath, "utf8")).toBe(originalProjectPackageJson);
    expect(globalPackageJson.dependencies["@acme/global-workflows"]).toBe("^2.1.0");
    expect(viewedCwds).toEqual([globalInstallRoot]);
    expect(installRequests).toEqual([
      { command: "npm", args: ["install"], cwd: globalInstallRoot },
    ]);
  });

  it("prints no workflow package updates when package ranges are already current", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.1.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              requestedRange: "^1.1.0",
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    const originalPackageJson = await readFile(packageJsonPath, "utf8");
    const lines: string[] = [];
    const installRequests: unknown[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return { exitCode: 0, stdout: JSON.stringify([{ version: "1.1.0" }]) };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines).toContain("No workflow package updates are available.");
    expect(lines.join("\n")).not.toMatch(/update complete/i);
    expect(await readFile(packageJsonPath, "utf8")).toBe(originalPackageJson);
    expect(installRequests).toEqual([]);
  });

  it("skips package-looking registrations without package metadata safely", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "@acme/workflows#review" } } }),
      "utf8",
    );
    const originalPackageJson = await readFile(packageJsonPath, "utf8");
    const lines: string[] = [];
    const packageRequests: unknown[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageRequests.push(request);
        return { exitCode: 1, stderr: "should not inspect metadata-less workflow packages" };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines).toContain(
      "Skipped project/review: workflow package metadata is missing; re-add the workflow before updating this package.",
    );
    expect(lines).toContain("No workflow package updates are available.");
    expect(await readFile(packageJsonPath, "utf8")).toBe(originalPackageJson);
    expect(packageRequests).toEqual([]);
  });

  it("applies self and workflow package updates together for --all --assume-yes", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(join(cwd, "pnpm-lock.yaml"), "", "utf8");
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      `${JSON.stringify(
        {
          dependencies: {
            "@trailstep/core": "^1.0.0",
            "@trailstep/authoring": "~1.0.0",
            "@acme/workflows": "^1.0.0",
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--all", "--assume-yes"],
      cwd,
      homeDir: join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`),
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return latestTrailStepTwoAndWorkflowPackage(request);
      },
    });

    const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("Planned global TrailStep CLI update:");
    expect(lines.join("\n")).toContain("Planned TrailStep package updates:");
    expect(lines.join("\n")).toContain("Planned workflow package updates:");
    expect(packageJson.dependencies["@trailstep/core"]).toBe("^2.0.0");
    expect(packageJson.dependencies["@trailstep/authoring"]).toBe("~2.0.0");
    expect(packageJson.dependencies["@acme/workflows"]).toBe("^1.1.0");
    expect(installRequests).toEqual([
      { command: "npm", args: ["install", "--global", "@trailstep/cli@2.0.0"], cwd },
      { command: "pnpm", args: ["install"], cwd },
    ]);
  });

  it("applies workflow package updates with --workflows even when there are no self updates", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      `${JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({
        workflows: { project: { release: "@acme/workflows#release" } },
        workflowMetadata: {
          project: {
            release: workflowPackageMetadata({
              workflowName: "release",
              exportName: "releaseWorkflow",
            }),
          },
        },
      }),
      "utf8",
    );

    const exitCode = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          return { exitCode: 0 };
        }
        return latestWorkflowPackage(request);
      },
    });

    const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(exitCode).toBe(0);
    expect(packageJson.dependencies["@acme/workflows"]).toBe("^1.1.0");
  });

  it("prints default npm warning before running install when no package manager is detected", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-no-package-manager`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    const events: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => events.push(`line:${line}`), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          events.push("install");
          return { exitCode: 0 };
        }
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(events).toContain("line:No lockfile or packageManager field found; defaulting to npm.");
    expect(
      events.indexOf("line:No lockfile or packageManager field found; defaulting to npm."),
    ).toBeLessThan(events.indexOf("install"));
  });

  it("applies self update with --assume-yes, prints version changes, and runs detected install", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "pnpm-lock.yaml"), "", "utf8");
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify(
        { dependencies: { "@trailstep/core": "^1.0.0", "@trailstep/authoring": "~1.0.0" } },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0, stdout: "installed" };
        }
        return latestTrailStepTwo(request);
      },
    });

    const packageJson = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("@trailstep/core: ^1.0.0 -> 2.0.0");
    expect(packageJson.dependencies["@trailstep/core"]).toBe("^2.0.0");
    expect(packageJson.dependencies["@trailstep/authoring"]).toBe("~2.0.0");
    expect(installRequests).toEqual([{ command: "pnpm", args: ["install"], cwd }]);
  });

  it("prints direct-file skip lines before prompting for confirmation", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "./workflows/review.mjs" } } }),
      "utf8",
    );
    const events: string[] = [];

    const exitCode = await main({
      argv: ["update", "--all"],
      cwd,
      homeDir: join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-home`),
      io: { writeLine: (line) => events.push(`line:${line}`), writeError: () => undefined },
      prompts: {
        text: async () => "",
        select: async () => "",
        confirm: async () => {
          events.push("prompt:confirm");
          return true;
        },
      },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          return { exitCode: 0 };
        }
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(events.findIndex((event) => event.includes("Skipped project/review"))).toBeLessThan(
      events.indexOf("prompt:confirm"),
    );
  });

  it("fails before writing when confirmation is required but no confirm prompt seam exists", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      `${JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    const original = await readFile(packageJsonPath, "utf8");
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project"],
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      prompts: { text: async () => "", select: async () => "" },
      packageCommandRunner: latestTrailStepTwo,
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/--yes, --assume-yes, or an interactive confirm prompt/i);
    expect(await readFile(packageJsonPath, "utf8")).toBe(original);
  });

  it("exits cleanly without writing or installing when confirmation is declined", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    const packageJsonPath = join(cwd, "package.json");
    await writeFile(
      packageJsonPath,
      `${JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    const original = await readFile(packageJsonPath, "utf8");
    const installRequests: unknown[] = [];

    const exitCode = await main({
      argv: ["update", "--project"],
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
      prompts: { text: async () => "", select: async () => "", confirm: async () => false },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(await readFile(packageJsonPath, "utf8")).toBe(original);
    expect(installRequests).toEqual([]);
  });

  it("does not apply project recommended config additions during global update", async ({
    task,
  }) => {
    const { cwd, configJson } = await setupWorkflowPackageWithRecommendedConfig(
      `${task.id}-global-scope`,
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          return { exitCode: 0 };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ version: "0.0.1" }]),
        };
      },
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).not.toContain("recommended config");
    expect(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")).toBe(configJson);
  });

  it("does not apply global recommended config additions during project update", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-project-scope`),
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-update-command-tests",
      `${task.id}-project-scope-home`,
    );
    const packageDir = join(
      homeDir,
      ".trailstep",
      "packages",
      "node_modules",
      "@acme",
      "global-workflows",
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await mkdir(packageDir, { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    const globalConfigJson = JSON.stringify({
      workflows: { global: { review: "@acme/global-workflows#review" } },
      workflowMetadata: {
        global: {
          review: workflowPackageMetadata({
            installScope: "global",
            packageName: "@acme/global-workflows",
            workflowName: "review",
            exportName: "reviewWorkflow",
          }),
        },
      },
    });
    await writeFile(join(homeDir, ".trailstep", "config.json"), globalConfigJson, "utf8");
    await writeFile(
      join(packageDir, "package.json"),
      JSON.stringify({
        name: "@acme/global-workflows",
        version: "1.0.0",
        trailstep: {
          workflows: { review: "./dist/review.mjs#reviewWorkflow" },
          recommendedConfig: { agents: { globalPlanner: [{ provider: "pi" }] } },
        },
      }),
      "utf8",
    );
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async () => ({ exitCode: 0, stdout: "[]" }),
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).not.toContain("recommended config");
    expect(await readFile(join(homeDir, ".trailstep", "config.json"), "utf8")).toBe(
      globalConfigJson,
    );
  });

  it("asks a second confirm and skips only recommended config writes when declined", async ({
    task,
  }) => {
    const { cwd, configJson } = await setupWorkflowPackageWithRecommendedConfig(task.id);
    const packageJsonPath = join(cwd, "package.json");
    const prompts: string[] = [];
    const lines: string[] = [];
    const installRequests: unknown[] = [];
    let confirmCount = 0;

    const exitCode = await main({
      argv: ["update", "--workflows"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      prompts: {
        text: async () => "",
        select: async () => "",
        confirm: async (prompt) => {
          prompts.push(prompt);
          confirmCount += 1;
          return confirmCount === 1;
        },
      },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return updateWithRecommendedConfigPackageRunner(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(
      /Apply recommended config additions from @acme\/workflows \(1 agent\(s\), 1 workflow role mapping\(s\)\)\?/u,
    );
    expect(lines.join("\n")).toContain(
      "Skipped recommended config additions from @acme/workflows (declined); applying the remaining updates.",
    );
    expect(lines.join("\n")).not.toContain("Applied recommended config");
    const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(packageJson.dependencies["@acme/workflows"]).toBe("^1.1.0");
    expect(installRequests).toHaveLength(1);
    expect(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")).toBe(configJson);
  });

  it("applies package updates and recommended config additions when both confirms are accepted", async ({
    task,
  }) => {
    const { cwd } = await setupWorkflowPackageWithRecommendedConfig(task.id);
    const prompts: string[] = [];
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      prompts: {
        text: async () => "",
        select: async () => "",
        confirm: async (prompt) => {
          prompts.push(prompt);
          return true;
        },
      },
      packageCommandRunner: updateWithRecommendedConfigPackageRunner,
    });

    expect(exitCode).toBe(0);
    expect(prompts).toHaveLength(2);
    expect(lines.join("\n")).toContain(
      "Applied recommended config from @acme/workflows: added 1 agent(s), 1 workflow role mapping(s).",
    );
    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      agents?: Record<string, unknown>;
      workflows?: { release?: { agents?: Record<string, unknown> } };
    };
    expect(config.agents?.planner).toEqual([{ provider: "pi", model: "mimo" }]);
    expect(config.workflows?.release?.agents?.slicer).toEqual([{ ref: "planner" }]);
  });

  it("applies all changes without prompting when --yes is set", async ({ task }) => {
    const { cwd } = await setupWorkflowPackageWithRecommendedConfig(task.id);
    const prompts: string[] = [];
    const lines: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflows", "--yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      prompts: {
        text: async () => "",
        select: async () => "",
        confirm: async (prompt) => {
          prompts.push(prompt);
          return false;
        },
      },
      packageCommandRunner: updateWithRecommendedConfigPackageRunner,
    });

    expect(exitCode).toBe(0);
    expect(prompts).toEqual([]);
    expect(lines.join("\n")).toContain(
      "Applied recommended config from @acme/workflows: added 1 agent(s), 1 workflow role mapping(s).",
    );
    const packageJson = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(packageJson.dependencies["@acme/workflows"]).toBe("^1.1.0");
    const config = JSON.parse(await readFile(join(cwd, ".trailstep", "config.json"), "utf8")) as {
      agents?: Record<string, unknown>;
    };
    expect(config.agents?.planner).toEqual([{ provider: "pi", model: "mimo" }]);
  });

  it("does not regenerate retired per-workflow MCP tool JSON on update --workflows", async ({
    task,
  }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-no-mcp-json`),
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-update-command-tests",
      `${task.id}-no-mcp-json-home`,
    );
    await rm(cwd, { recursive: true, force: true });
    await rm(homeDir, { recursive: true, force: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(join(homeDir, ".trailstep"), { recursive: true });
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { alpha: "./alpha.mjs" } } }),
      "utf8",
    );
    await writeFile(
      join(cwd, "alpha.mjs"),
      'export const alpha = { id: "alpha", description: "Alpha flow.", start: (input) => input };\n',
      "utf8",
    );

    const exit = await main({
      argv: ["update", "--workflows", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    expect(exit).toBe(0);
    await expect(stat(join(cwd, ".trailstep", "mcp", "trst_alpha.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("anchors project self-update package resolution, mutation and installs at the project root from a nested directory", async ({
    task,
  }) => {
    const root = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-nested-cwd`),
    );
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const packageJsonPath = join(root, "package.json");
    await writeFile(
      packageJsonPath,
      `${JSON.stringify({ dependencies: { "@trailstep/core": "0.1.0" } }, null, 2)}\n`,
      "utf8",
    );
    const requests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      homeDir: join(root, "home"),
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        requests.push(request);
        return latestTrailStepOne(request);
      },
    });

    expect({ errors, exitCode }).toEqual({ errors: [], exitCode: 0 });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((request) => resolve(request.cwd) === root)).toBe(true);
    expect(JSON.parse(await readFile(packageJsonPath, "utf8"))).toEqual({
      dependencies: { "@trailstep/core": "1.0.0" },
    });
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(lines.join("\n")).toContain("Update complete.");
  });

  it("reports failed installs without claiming success", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          return { exitCode: 7, stderr: "lockfile conflict" };
        }
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain("Install failed with exit code 7");
    expect(errors.join("\n")).toContain(cwd);
    expect(errors.join("\n")).toContain("lockfile conflict");
    expect(lines.join("\n")).not.toMatch(/update complete/i);
  });

  it("explains why self-update has nothing to manage when package.json has no TrailStep dependencies", async ({
    task,
  }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ devDependencies: { typescript: "^5.8.3" } }, null, 2)}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const packageRequests: unknown[] = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        packageRequests.push(request);
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(lines).toContain(
      "No TrailStep package dependencies found in package.json; add @trailstep/cli to this project or update a global CLI install with your package manager.",
    );
    expect(packageRequests).toEqual([]);
  });

  it("fails non-zero naming an unknown --workflow target", async ({ task }) => {
    const cwd = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-unknown-workflow`),
    );
    const homeDir = join(
      "node_modules",
      ".tmp-trailstep-update-command-tests",
      `${task.id}-unknown-workflow-home`,
    );
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }),
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--workflow=does-not-exist", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => {
        throw new Error("should not resolve package metadata for an unknown workflow");
      },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toContain('Unknown workflow "does-not-exist".');
    expect(lines.join("\n")).not.toContain("No workflow package updates");
  });

  it("treats a package-less project self-update as a no-op without creating package.json", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-package-less`),
    );
    const cwd = join(base, "packages", "sub");
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await markProjectRoot(base);
    const lines: string[] = [];
    const errors: string[] = [];
    const requests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        requests.push(request);
        return latestTrailStepTwo(request);
      },
    });

    expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: [] });
    expect(lines.join("\n")).toContain("No TrailStep package dependencies found in package.json");
    expect(lines.join("\n")).not.toContain("Planned TrailStep package updates:");
    expect(requests).toEqual([]);
    await expect(stat(join(base, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports a non-object project package.json instead of treating it as empty", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-bad-manifest`),
    );
    const homeDir = join(base, "home");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(homeDir, { recursive: true });
    await markProjectRoot(base);
    const packageJsonPath = join(base, "package.json");
    await writeFile(packageJsonPath, "[1, 2, 3]", "utf8");
    const errors: string[] = [];
    const requests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd: base,
      homeDir,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        requests.push(request);
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/package\.json/u);
    expect(requests).toEqual([]);
    expect(await readFile(packageJsonPath, "utf8")).toBe("[1, 2, 3]");
  });

  it("updates global provider packages in the global packages root during --all without a project package.json", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-all-provider`),
    );
    const cwd = join(base, "project");
    const homeDir = join(base, "home");
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    const globalManifestPath = join(globalInstallRoot, "package.json");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(globalInstallRoot, { recursive: true });
    await markProjectRoot(cwd);
    await writeFile(
      globalManifestPath,
      `${JSON.stringify(
        {
          dependencies: {
            "@trailstep/provider-pi": "^1.0.0",
            "left-pad": "^1.3.0",
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];
    const metadataCwds: string[] = [];

    const exitCode = await main({
      argv: ["update", "--all", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        metadataCwds.push(request.cwd);
        return latestTrailStepTwo(request);
      },
    });

    const globalPackageJson = JSON.parse(await readFile(globalManifestPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    const output = lines.join("\n");
    expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: [] });
    expect(globalPackageJson).toEqual({
      dependencies: {
        "@trailstep/provider-pi": "^2.0.0",
        "left-pad": "^1.3.0",
      },
    });
    expect(metadataCwds).toEqual(expect.arrayContaining([cwd, globalInstallRoot]));
    expect(installRequests).toEqual([
      { command: "npm", args: ["install", "--global", "@trailstep/cli@2.0.0"], cwd },
      { command: "npm", args: ["install"], cwd: globalInstallRoot },
    ]);
    expect(output).toContain(
      `Planned global TrailStep provider package updates (install root: ${globalInstallRoot}):`,
    );
    expect(output).toContain("@trailstep/provider-pi: ^1.0.0 -> 2.0.0");
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not create a missing global packages manifest during update --all", async ({ task }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-all-no-manifest`),
    );
    const cwd = join(base, "project");
    const homeDir = join(base, "home");
    const currentVersion = (
      JSON.parse(await readFile("package.json", "utf8")) as {
        version: string;
      }
    ).version;
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await markProjectRoot(cwd);
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--all", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return { exitCode: 0, stdout: JSON.stringify([{ version: currentVersion }]) };
      },
    });

    expect(exitCode).toBe(0);
    expect(installRequests).toEqual([]);
    expect(lines.join("\n")).not.toContain("Planned global TrailStep provider package updates");
    await expect(stat(join(homeDir, ".trailstep", "packages"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(cwd, "package.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves the global provider manifest untouched for a bare update", async ({ task }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-bare-update`),
    );
    const cwd = join(base, "project");
    const homeDir = join(base, "home");
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    const globalManifestPath = join(globalInstallRoot, "package.json");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(globalInstallRoot, { recursive: true });
    await markProjectRoot(cwd);
    const originalGlobalManifest = `${JSON.stringify(
      {
        dependencies: {
          "@trailstep/provider-pi": "^1.0.0",
          "left-pad": "^1.3.0",
        },
      },
      null,
      2,
    )}\n`;
    await writeFile(globalManifestPath, originalGlobalManifest, "utf8");
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(await readFile(globalManifestPath, "utf8")).toBe(originalGlobalManifest);
    expect(installRequests).toEqual([
      { command: "npm", args: ["install", "--global", "@trailstep/cli@2.0.0"], cwd },
    ]);
    expect(lines.join("\n")).not.toContain("Planned global TrailStep provider package updates");
  });

  it("leaves the global provider manifest untouched for a project update", async ({ task }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-project-only`),
    );
    const cwd = join(base, "project");
    const homeDir = join(base, "home");
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    const globalManifestPath = join(globalInstallRoot, "package.json");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await mkdir(globalInstallRoot, { recursive: true });
    await markProjectRoot(cwd);
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ dependencies: { "@trailstep/core": "^1.0.0" } }, null, 2)}\n`,
      "utf8",
    );
    const originalGlobalManifest = `${JSON.stringify(
      { dependencies: { "@trailstep/provider-pi": "^1.0.0", "left-pad": "^1.3.0" } },
      null,
      2,
    )}\n`;
    await writeFile(globalManifestPath, originalGlobalManifest, "utf8");
    const lines: string[] = [];
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    const exitCode = await main({
      argv: ["update", "--project", "--assume-yes"],
      cwd,
      homeDir,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      packageCommandRunner: async (request) => {
        if (request.args[0] === "install") {
          installRequests.push(request);
          return { exitCode: 0 };
        }
        return latestTrailStepTwo(request);
      },
    });

    expect(exitCode).toBe(0);
    expect(await readFile(globalManifestPath, "utf8")).toBe(originalGlobalManifest);
    expect(installRequests).toHaveLength(1);
    expect(installRequests.every((request) => request.cwd === cwd)).toBe(true);
    expect(lines.join("\n")).not.toContain("Planned global TrailStep provider package updates");
  });

  it("leaves the global provider manifest untouched for --workflows and --workflow", async ({
    task,
  }) => {
    const base = resolve(
      join("node_modules", ".tmp-trailstep-update-command-tests", `${task.id}-workflow-only`),
    );
    const cwd = join(base, "project");
    const homeDir = join(base, "home");
    const globalInstallRoot = join(homeDir, ".trailstep", "packages");
    const globalManifestPath = join(globalInstallRoot, "package.json");
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await mkdir(globalInstallRoot, { recursive: true });
    await markProjectRoot(cwd);
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "consumer" }), "utf8");
    await writeFile(
      join(cwd, ".trailstep", "config.json"),
      JSON.stringify({ workflows: { project: { review: "./workflows/review.mjs" } } }),
      "utf8",
    );
    const originalGlobalManifest = `${JSON.stringify(
      { dependencies: { "@trailstep/provider-pi": "^1.0.0", "left-pad": "^1.3.0" } },
      null,
      2,
    )}\n`;
    await writeFile(globalManifestPath, originalGlobalManifest, "utf8");
    const installRequests: Array<{ command: string; args: readonly string[]; cwd: string }> = [];

    for (const argv of [
      ["update", "--workflows", "--assume-yes"],
      ["update", "--workflow=project/review", "--assume-yes"],
    ] as const) {
      const lines: string[] = [];
      const exitCode = await main({
        argv: [...argv],
        cwd,
        homeDir,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
        packageCommandRunner: async (request) => {
          if (request.args[0] === "install") {
            installRequests.push(request);
            return { exitCode: 0 };
          }
          return latestTrailStepTwo(request);
        },
      });

      expect(exitCode).toBe(0);
      expect(lines.join("\n")).not.toContain("Planned global TrailStep provider package updates");
    }

    expect(installRequests).toEqual([]);
    expect(await readFile(globalManifestPath, "utf8")).toBe(originalGlobalManifest);
  });

  it("reports registry resolution failures as CLI errors", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { "@trailstep/core": "^0.0.1" } }),
      "utf8",
    );
    const errors: string[] = [];

    const exitCode = await main({
      argv: ["update", "--project"],
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      packageCommandRunner: async () => ({ exitCode: 0, stdout: "not json" }),
    });

    expect(exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/Malformed npm view JSON for @trailstep\/core/);
  });
});

async function setupWorkflowPackageWithRecommendedConfig(taskId: string) {
  const cwd = resolve(join("node_modules", ".tmp-trailstep-update-command-tests", taskId));
  const packageDir = join(cwd, "node_modules", "@acme", "workflows");
  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    join(cwd, "package.json"),
    `${JSON.stringify({ dependencies: { "@acme/workflows": "^1.0.0" } }, null, 2)}\n`,
    "utf8",
  );
  const configJson = JSON.stringify({
    customProviders: TEST_CUSTOM_PROVIDERS,
    agents: { reviewer: [{ provider: "claude" }] },
    workflows: { project: { release: "@acme/workflows#release" } },
    workflowMetadata: {
      project: {
        release: workflowPackageMetadata({
          workflowName: "release",
          exportName: "releaseWorkflow",
        }),
      },
    },
  });
  await writeFile(join(cwd, ".trailstep", "config.json"), configJson, "utf8");
  await writeFile(
    join(packageDir, "package.json"),
    JSON.stringify({
      name: "@acme/workflows",
      version: "1.0.0",
      trailstep: {
        workflows: { release: "./dist/release.mjs#releaseWorkflow" },
        recommendedConfig: {
          agents: { planner: [{ provider: "pi", model: "mimo" }] },
          workflows: { release: { agents: { slicer: [{ ref: "planner" }] } } },
        },
      },
    }),
    "utf8",
  );
  return { cwd, configJson };
}

async function updateWithRecommendedConfigPackageRunner(request: {
  readonly args: readonly string[];
}) {
  if (request.args[0] === "install") {
    return { exitCode: 0 };
  }
  return latestWorkflowPackage(request);
}

const removedAuthoringSymbol = {
  packageName: "@trailstep/authoring",
  symbol: "removedStep",
  deprecatedSince: "0.5.0",
  removedIn: "1.0.0",
  message: "removedStep was removed.",
  replacement: "step",
};

async function latestWorkflowPackage(request: { readonly args: readonly string[] }) {
  const packageName = String(request.args[1]).replace(/@\*$/u, "");
  if (packageName === "@acme/workflows") {
    return { exitCode: 0, stdout: JSON.stringify([{ version: "1.0.0" }, { version: "1.1.0" }]) };
  }
  return latestTrailStepOne(request);
}

async function latestTrailStepTwo(request: { readonly args: readonly string[] }) {
  const metadata: Record<string, unknown> = {
    "@trailstep/core": [{ version: "2.0.0" }],
    "@trailstep/authoring": [
      { version: "2.0.0", peerDependencies: { "@trailstep/core": "^2.0.0" } },
    ],
    "@trailstep/cli": [{ version: "2.0.0", peerDependencies: { "@trailstep/core": "^2.0.0" } }],
    "@trailstep/mcp": [{ version: "2.0.0", peerDependencies: { "@trailstep/core": "*" } }],
    "@trailstep/provider-claude": [{ version: "2.0.0" }],
    "@trailstep/provider-codex": [{ version: "2.0.0" }],
    "@trailstep/provider-gemini": [{ version: "2.0.0" }],
    "@trailstep/provider-pi": [{ version: "2.0.0" }],
  };
  const packageName = String(request.args[1]).replace(/@\*$/u, "");
  return { exitCode: 0, stdout: JSON.stringify(metadata[packageName] ?? [{ version: "2.0.0" }]) };
}

async function latestTrailStepTwoAndWorkflowPackage(request: { readonly args: readonly string[] }) {
  const packageName = String(request.args[1]).replace(/@\*$/u, "");
  if (packageName === "@acme/workflows") {
    return { exitCode: 0, stdout: JSON.stringify([{ version: "1.0.0" }, { version: "1.1.0" }]) };
  }
  return latestTrailStepTwo(request);
}

async function latestTrailStepOne(request: { readonly args: readonly string[] }) {
  const metadata: Record<string, unknown> = {
    "@trailstep/core": [{ version: "1.0.0" }],
    "@trailstep/authoring": [
      { version: "1.0.0", peerDependencies: { "@trailstep/core": "^1.0.0" } },
    ],
    "@trailstep/cli": [{ version: "1.0.0", peerDependencies: { "@trailstep/core": "^1.0.0" } }],
    "@trailstep/mcp": [{ version: "1.0.0", peerDependencies: { "@trailstep/core": "*" } }],
    "@trailstep/provider-claude": [{ version: "1.0.0" }],
    "@trailstep/provider-codex": [{ version: "1.0.0" }],
    "@trailstep/provider-gemini": [{ version: "1.0.0" }],
    "@trailstep/provider-pi": [{ version: "1.0.0" }],
  };
  const packageName = String(request.args[1]).replace(/@\*$/u, "");
  return { exitCode: 0, stdout: JSON.stringify(metadata[packageName] ?? [{ version: "1.0.0" }]) };
}
