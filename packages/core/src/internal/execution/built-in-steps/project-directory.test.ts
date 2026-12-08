import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { createRunDirectory } from "../../run-store/artifacts/artifacts.js";
import { createRunContext, runContextStorage } from "../../run-store/run-context/run-context.js";
import { projectDirectory } from "./project-directory.js";

async function withRun<T>(
  options: { readonly projectCwd?: string; readonly cwd?: string },
  call: () => T,
): Promise<T> {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-project-directory-"));
  const { runId, runDir } = await createRunDirectory({ cwd, runName: "project-directory-run" });
  const runContext = createRunContext({
    runId,
    runName: "project-directory-run",
    runDir,
    ...options,
  });

  return await runContextStorage.run(runContext, call);
}

describe("projectDirectory()", () => {
  it("returns the run's resolved projectCwd", async () => {
    const projectCwd = await mkdtemp(join(tmpdir(), "trailstep-core-project-"));
    const reported = await withRun({ projectCwd }, () => projectDirectory());

    expect(reported).toBe(projectCwd);
  });

  it("falls back to the execution cwd when no projectCwd was supplied", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-execution-"));
    const reported = await withRun({ cwd }, () => projectDirectory());

    expect(reported).toBe(cwd);
  });

  it("absolutizes a relative projectCwd instead of returning it verbatim", async () => {
    const reported = await withRun({ projectCwd: "." }, () => projectDirectory());

    expect(reported).toBe(resolve("."));
  });

  it("throws when called outside an active TrailStep run entirely", () => {
    expect(() => projectDirectory()).toThrow(/state\.\* called outside an active TrailStep run/);
  });
});
