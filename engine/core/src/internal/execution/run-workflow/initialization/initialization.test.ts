import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { trailstepRunTmpDir } from "../../../../contracts/trailstep/trailstep.js";
import { acquireRunLockForCreatedRun, initializeRunSession } from "./initialization.js";

const workflow = {
  id: "initialization-tmp-workflow",
  start() {
    throw new Error("not used");
  },
};

describe("run initialization scratch directory", () => {
  it("creates the project-root .trailstep/tmp/<runId> directory for a new run", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-init-tmp-new-"));
    const initialized = await initializeRunSession({
      workflow,
      input: {},
      runName: "tmp-new-run",
      cwd,
    });

    expect(initialized.status).toBe("ready");
    if (initialized.status !== "ready") {
      throw new Error(initialized.failure.message);
    }
    const expected = trailstepRunTmpDir(cwd, "tmp-new-run");
    expect(initialized.session.tmpDir).toBe(expected);
    expect(initialized.session.runContext.tmpDir).toBe(expected);
    expect(initialized.session.createdTmpDir).toBe(true);
    expect((await stat(expected)).isDirectory()).toBe(true);
  });

  it.each(["resume", "retry", "continue"] as const)(
    "ensures the tmp directory exists on %s",
    async (mode) => {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-init-tmp-${mode}-`));
      const first = await initializeRunSession({
        workflow,
        input: {},
        runName: `tmp-${mode}-run`,
        cwd,
      });
      if (first.status !== "ready") {
        throw new Error(first.failure.message);
      }
      const expected = trailstepRunTmpDir(cwd, `tmp-${mode}-run`);
      await rm(expected, { recursive: true, force: true });

      const resumed =
        mode === "resume"
          ? await initializeRunSession({ workflow, resume: { runDir: first.session.runDir } })
          : mode === "retry"
            ? await initializeRunSession({
                workflow,
                retry: { runDir: first.session.runDir },
              })
            : await initializeRunSession({
                workflow,
                continue: { runDir: first.session.runDir },
              });

      expect(resumed.status).toBe("ready");
      if (resumed.status !== "ready") {
        throw new Error(resumed.failure.message);
      }
      expect(resumed.session.tmpDir).toBe(expected);
      expect(resumed.session.createdTmpDir).toBe(true);
      expect((await stat(expected)).isDirectory()).toBe(true);
    },
  );

  it("uses the project root .trailstep/tmp even with a custom runsRoot", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-init-tmp-runsroot-"));
    const runsRoot = join(cwd, "custom-runs");
    const initialized = await initializeRunSession({
      workflow,
      input: {},
      runName: "tmp-runsroot-run",
      cwd,
      runsRoot,
    });

    expect(initialized.status).toBe("ready");
    if (initialized.status !== "ready") {
      throw new Error(initialized.failure.message);
    }
    expect(initialized.session.runDir).toBe(join(runsRoot, "tmp-runsroot-run"));
    expect(initialized.session.tmpDir).toBe(trailstepRunTmpDir(cwd, "tmp-runsroot-run"));
    expect((await stat(initialized.session.tmpDir)).isDirectory()).toBe(true);
  });

  it("carries the started payload runName into the session across continuation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-init-tmp-runname-"));
    await initializeRunSession({
      workflow,
      input: {},
      runName: "session-collision-run",
      cwd,
    });
    const second = await initializeRunSession({
      workflow,
      input: {},
      runName: "session-collision-run",
      cwd,
    });
    if (second.status !== "ready") {
      throw new Error(second.failure.message);
    }
    expect(second.session.runId).toBe("session-collision-run-2");
    expect(second.session.runName).toBe("session-collision-run");

    const continued = await initializeRunSession({
      workflow,
      continue: { runDir: second.session.runDir },
    });
    if (continued.status !== "ready") {
      throw new Error(continued.failure.message);
    }
    expect(continued.session.runId).toBe("session-collision-run-2");
    expect(continued.session.runName).toBe("session-collision-run");
  });

  it("rolls back the fresh run directory when scratch directory creation fails", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-init-tmp-fail-"));
    await mkdir(join(cwd, ".trailstep"), { recursive: true });
    await writeFile(join(cwd, ".trailstep", "tmp"), "not a directory", "utf8");

    await expect(
      initializeRunSession({ workflow, input: {}, runName: "tmp-fail-run", cwd }),
    ).rejects.toMatchObject({
      failure: { code: "run_tmp_dir_initialization_failed" },
    });
    await expect(stat(join(cwd, ".trailstep", "runs", "tmp-fail-run"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("removes a freshly created tmp directory when post-init lock acquisition rolls the run back", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-init-tmp-lockfail-"));
    const initialized = await initializeRunSession({
      workflow,
      input: {},
      runName: "tmp-lockfail-run",
      cwd,
    });
    if (initialized.status !== "ready") {
      throw new Error(initialized.failure.message);
    }
    const session = initialized.session;
    await mkdir(join(session.runDir, "run.lock"));

    await expect(
      acquireRunLockForCreatedRun({
        runDir: session.runDir,
        runId: session.runId,
        createdRunDir: session.createdRunDir,
        tmpDir: session.tmpDir,
        createdTmpDir: session.createdTmpDir,
      }),
    ).rejects.toThrow(/Could not write the run lock/);
    await expect(stat(session.runDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(session.tmpDir)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
