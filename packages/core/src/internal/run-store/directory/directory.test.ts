import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  hasEventsFile,
  isPathLike,
  readEventsForRun,
  resolveRunDirectory,
  resolveRunsRoot,
} from "./run-directory.js";

async function makeRunDir(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-"));
  const runDir = join(root, name);
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "events.jsonl"), "", "utf8");
  return runDir;
}

describe("runs root resolution", () => {
  it("defaults to <projectRoot>/.trailstep/runs", () => {
    expect(resolveRunsRoot({ projectRoot: "/tmp/project" })).toBe(
      join("/tmp/project", ".trailstep", "runs"),
    );
  });

  it("resolves the TRAILSTEP_RUNS_ROOT override against the project root", () => {
    expect(
      resolveRunsRoot({
        projectRoot: "/tmp/project",
        env: { TRAILSTEP_RUNS_ROOT: "custom/runs" },
      }),
    ).toBe(resolve("/tmp/project", "custom", "runs"));
  });

  it("anchors exactly on the supplied project root", () => {
    const projectRoot = join(tmpdir(), "trailstep-runs-root-pinned");

    expect(resolveRunsRoot({ projectRoot, env: {} })).toBe(join(projectRoot, ".trailstep", "runs"));
  });

  it("does not walk the filesystem looking for a project root", async () => {
    // Root discovery is the caller's job (`resolveProjectScope`): core must keep anchoring on
    // the directory it is given, even when an ancestor carries a `.trailstep` directory.
    const projectRoot = await mkdtemp(join(tmpdir(), "trailstep-runs-no-walk-"));
    const invocationDir = join(projectRoot, "packages", "sub");
    await mkdir(join(projectRoot, ".trailstep", "runs"), { recursive: true });
    await mkdir(invocationDir, { recursive: true });

    expect(resolveRunsRoot({ projectRoot: invocationDir, env: {} })).toBe(
      join(invocationDir, ".trailstep", "runs"),
    );
  });
});

describe("run directory resolution", () => {
  it("detects path-like values", () => {
    expect(isPathLike("./run")).toBe(true);
    expect(isPathLike("../run")).toBe(true);
    expect(isPathLike("nested/run")).toBe(true);
    expect(isPathLike("plain-run")).toBe(false);
  });

  it("resolves a named run under the runs root", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-root-"));
    const runDir = join(root, ".trailstep", "runs", "demo-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "events.jsonl"), "", "utf8");

    const resolved = await resolveRunDirectory("demo-run", { projectRoot: root });
    expect(resolved.kind).toBe("found");
    expect(resolved.runDir).toBe(runDir);
    expect(resolved.displayName).toBe("demo-run");
    expect(await hasEventsFile(resolved.runDir)).toBe(true);
  });

  it("prefers a direct run directory path that carries events", async () => {
    const runDir = await makeRunDir("direct-run");
    const resolved = await resolveRunDirectory(runDir, { projectRoot: process.cwd() });
    expect(resolved.kind).toBe("found");
    expect(resolved.runDir).toBe(runDir);
  });

  it("invokes the not-found hook before falling back and reports the missing kind", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-missing-"));
    const seen: string[] = [];
    const resolved = await resolveRunDirectory(
      "missing-run",
      { projectRoot: root },
      {
        onRunNotFound: ({ runNameOrRunDir }) => {
          seen.push(runNameOrRunDir);
        },
      },
    );
    expect(seen).toEqual(["missing-run"]);
    expect(resolved.kind).toBe("missing");
    expect(resolved.runDir).toBe(join(root, ".trailstep", "runs", "missing-run"));
  });

  it("reports the candidate kind for an existing run directory without events", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-candidate-"));
    const runDir = join(root, ".trailstep", "runs", "track-only");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "track.json"), "{}\n", "utf8");

    const resolved = await resolveRunDirectory("track-only", { projectRoot: root });
    expect(resolved.kind).toBe("candidate");
    expect(resolved.runDir).toBe(runDir);
  });

  it("refuses to resolve reserved bare run names with a typed failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-reserved-"));
    await mkdir(join(root, ".trailstep", "runs", ".staging"), { recursive: true });

    for (const runName of [".STAGING", ".staging.", ".Archive ", ".archive."]) {
      await expect(resolveRunDirectory(runName, { projectRoot: root })).rejects.toMatchObject({
        failure: { code: "run_name_reserved" },
      });
    }
  });

  it("refuses mutating resolution of a reserved entry or anything inside it", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-reserved-path-"));
    const runsRoot = join(root, ".trailstep", "runs");
    const archiveDir = join(runsRoot, ".archive");
    const archivedChild = join(archiveDir, "payload-run");
    const archivedNested = join(archivedChild, "steps", "0001-review");
    await mkdir(archivedNested, { recursive: true });
    await writeFile(join(archiveDir, "events.jsonl"), "", "utf8");
    await writeFile(join(archivedChild, "events.jsonl"), "", "utf8");
    await writeFile(join(archivedNested, "events.jsonl"), "", "utf8");

    for (const runDir of [
      archiveDir,
      archivedChild,
      archivedNested,
      join(runsRoot, ".staging"),
      join(runsRoot, ".staging", "child", "nested"),
    ]) {
      await mkdir(runDir, { recursive: true });
      await expect(resolveRunDirectory(runDir, { projectRoot: root })).rejects.toMatchObject({
        failure: { code: "run_name_reserved" },
      });
    }
  });

  it("still resolves a reserved path for read-only inspection when explicitly allowed", async () => {
    const root = await mkdtemp(join(tmpdir(), "trailstep-core-runs-reserved-readonly-"));
    const archiveDir = join(root, ".trailstep", "runs", ".archive");
    await mkdir(archiveDir, { recursive: true });
    await writeFile(join(archiveDir, "events.jsonl"), "", "utf8");

    await expect(
      resolveRunDirectory(archiveDir, { projectRoot: root }, { access: "inspect" }),
    ).resolves.toMatchObject({ runDir: archiveDir });
  });

  it("reads the events of a run directory", async () => {
    const runDir = await makeRunDir("events-run");
    expect(await readEventsForRun(runDir)).toEqual([]);
  });
});
