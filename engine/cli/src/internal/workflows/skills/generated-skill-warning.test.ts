import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../test-support/isolated.js";
import { markProjectRoot } from "../../../test-support/project-root-fixture.js";
import { warnIfGeneratedSkillDirectoryExists } from "./generated-skill-warning.js";

const TEST_ROOT = tmpProject("trailstep-generated-skill-warning-tests-");

describe("warnIfGeneratedSkillDirectoryExists", () => {
  it("checks the generated skill directory at the project root from a nested directory", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, task.id));
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const skillDirectory = join(root, ".trailstep", "skills", "trst-review");
    await mkdir(skillDirectory, { recursive: true });
    const errors: string[] = [];

    await warnIfGeneratedSkillDirectoryExists(
      {
        cwd,
        homeDir: join(root, "home"),
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      },
      "project",
      "review",
    );

    expect(errors).toEqual([
      `Note: skill directory ${skillDirectory} was not removed; delete it manually if desired.`,
    ]);
  });
});
