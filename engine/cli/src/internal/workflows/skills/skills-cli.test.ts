import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { distributeWorkflowSkill } from "./skills-cli.js";

describe("distributeWorkflowSkill", () => {
  it("spawns skills add for project distribution with repeated --agent pairs and -y", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      options: { cwd: string } | undefined;
    }> = [];

    await distributeWorkflowSkill({
      skillDirectory: ".trailstep/skills/project-review",
      target: "project",
      agentTargets: ["claude-code", "cursor"],
      cwd: "/repo/project",
      resolver: async () => "/repo/node_modules/skills/dist/index.js",
      runner: async (command, args, options) => {
        calls.push({ command, args, options });
        return { exitCode: 0 };
      },
    });

    expect(calls).toEqual([
      {
        command: process.execPath,
        args: [
          "/repo/node_modules/skills/dist/index.js",
          "add",
          ".trailstep/skills/project-review",
          "--agent",
          "claude-code",
          "--agent",
          "cursor",
          "-y",
        ],
        options: { cwd: "/repo/project" },
      },
    ]);
  });

  it("spawns skills add with -g for user distribution in the explicit project cwd", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      options: { cwd: string } | undefined;
    }> = [];

    await distributeWorkflowSkill({
      skillDirectory: ".trailstep/skills/project-review",
      target: "user",
      agentTargets: ["claude-code"],
      cwd: "/repo/project",
      resolver: async () => "/repo/node_modules/skills/dist/index.js",
      runner: async (command, args, options) => {
        calls.push({ command, args, options });
        return { exitCode: 0 };
      },
    });

    expect(calls[0]?.args).toEqual([
      "/repo/node_modules/skills/dist/index.js",
      "add",
      ".trailstep/skills/project-review",
      "--agent",
      "claude-code",
      "-y",
      "-g",
    ]);
    expect(calls[0]?.options).toEqual({ cwd: "/repo/project" });
  });

  it("runs the default skills CLI process in the explicit project cwd", async () => {
    const root = await mkdtemp(join(tmpdir(), "trst-skills-cli-cwd-"));
    try {
      const projectRoot = join(root, "project");
      const nested = join(projectRoot, "packages", "sub");
      await mkdir(nested, { recursive: true });
      const outputPath = join(root, "cwd.txt");
      const cliPath = join(root, "fake-skills-cli.mjs");
      await writeFile(
        cliPath,
        `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(outputPath)}, process.cwd(), "utf8");\n`,
        "utf8",
      );

      await distributeWorkflowSkill({
        skillDirectory: "skill",
        target: "project",
        agentTargets: ["claude-code"],
        cwd: projectRoot,
        resolver: async () => cliPath,
      });

      expect(await readFile(outputPath, "utf8")).toBe(projectRoot);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  it("rejects empty agent targets before resolving or spawning the skills CLI", async () => {
    let resolved = false;
    let spawned = false;

    await expect(
      distributeWorkflowSkill({
        skillDirectory: ".trailstep/skills/project-review",
        target: "project",
        agentTargets: [],
        cwd: "/repo/project",
        resolver: async () => {
          resolved = true;
          return "/repo/node_modules/skills/dist/index.js";
        },
        runner: async () => {
          spawned = true;
          return { exitCode: 0 };
        },
      }),
    ).rejects.toThrow("at least one agent target");
    expect(resolved).toBe(false);
    expect(spawned).toBe(false);
  });

  it("rejects when skills CLI cannot be resolved", async () => {
    await expect(
      distributeWorkflowSkill({
        skillDirectory: ".trailstep/skills/project-review",
        target: "project",
        agentTargets: ["claude-code"],
        cwd: "/repo/project",
        resolver: async () => {
          throw new Error("Cannot find module 'skills/package.json'");
        },
        runner: async () => ({ exitCode: 0 }),
      }),
    ).rejects.toThrow("Could not resolve skills CLI");
  });

  it("rejects when skills CLI exits non-zero", async () => {
    await expect(
      distributeWorkflowSkill({
        skillDirectory: ".trailstep/skills/project-review",
        target: "project",
        agentTargets: ["claude-code"],
        cwd: "/repo/project",
        resolver: async () => "/repo/node_modules/skills/dist/index.js",
        runner: async () => ({ exitCode: 2 }),
      }),
    ).rejects.toThrow("skills CLI exited with code 2");
  });
});
