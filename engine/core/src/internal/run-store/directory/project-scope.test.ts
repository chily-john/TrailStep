import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveProjectScope, TRAILSTEP_PROJECT_ROOT_ENV } from "./project-scope.js";

const createdRoots: string[] = [];

async function makeTree(paths: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "trailstep-project-scope-"));
  createdRoots.push(root);
  for (const path of paths) {
    await mkdir(join(root, path), { recursive: true });
  }
  return root;
}

async function writeMarker(root: string, relativePath: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  if (relativePath.endsWith("package.json")) {
    await writeFile(target, "{}\n", "utf8");
    return;
  }
  await mkdir(target, { recursive: true });
}

afterEach(async () => {
  for (const root of createdRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe("resolveProjectScope", () => {
  it("returns an absolute invocation cwd and default runs root", async () => {
    const root = await makeTree(["lonely/nested"]);
    const cwd = join(root, "lonely", "nested");

    await expect(resolveProjectScope({ cwd })).resolves.toEqual({
      invocationCwd: resolve(cwd),
      projectRoot: resolve(cwd),
      runsRoot: join(resolve(cwd), ".trailstep", "runs"),
      runsRootSource: "default",
    });
  });

  it("returns an absolute TRAILSTEP_PROJECT_ROOT override as-is", async () => {
    const cwd = await makeTree(["a/b"]);
    const override = await makeTree(["override"]);

    await expect(
      resolveProjectScope({
        cwd: join(cwd, "a", "b"),
        env: { [TRAILSTEP_PROJECT_ROOT_ENV]: override },
      }),
    ).resolves.toMatchObject({
      invocationCwd: resolve(cwd, "a", "b"),
      projectRoot: resolve(override),
      runsRoot: join(resolve(override), ".trailstep", "runs"),
    });
  });

  it("resolves a relative TRAILSTEP_PROJECT_ROOT override against the cwd", async () => {
    const cwd = await makeTree(["a/b"]);

    await expect(
      resolveProjectScope({
        cwd: join(cwd, "a", "b"),
        env: { [TRAILSTEP_PROJECT_ROOT_ENV]: "../.." },
      }),
    ).resolves.toMatchObject({
      projectRoot: resolve(cwd),
      runsRoot: join(resolve(cwd), ".trailstep", "runs"),
    });
  });

  it("keeps the cwd when it already holds a .trailstep directory", async () => {
    const root = await makeTree(["nested/.trailstep"]);
    await writeMarker(root, ".git");

    await expect(resolveProjectScope({ cwd: join(root, "nested") })).resolves.toMatchObject({
      projectRoot: resolve(root, "nested"),
      runsRoot: join(resolve(root, "nested"), ".trailstep", "runs"),
    });
  });

  it("finds a .git directory three levels up", async () => {
    const root = await makeTree(["a/b/c"]);
    await writeMarker(root, ".git");

    await expect(resolveProjectScope({ cwd: join(root, "a", "b", "c") })).resolves.toMatchObject({
      invocationCwd: resolve(root, "a", "b", "c"),
      projectRoot: resolve(root),
      runsRoot: join(resolve(root), ".trailstep", "runs"),
    });
  });

  it("falls back to the nearest package.json ancestor when there is no .git", async () => {
    const root = await makeTree(["pkg/a/b"]);
    await writeMarker(root, "package.json");

    await expect(resolveProjectScope({ cwd: join(root, "pkg", "a", "b") })).resolves.toMatchObject({
      projectRoot: resolve(root),
    });
  });

  it("ignores a package.json under a node_modules segment and keeps walking up", async () => {
    const root = await makeTree(["node_modules/@acme/pkg/src"]);
    await writeMarker(root, "package.json");
    await writeMarker(root, "node_modules/@acme/pkg/package.json");

    await expect(
      resolveProjectScope({ cwd: join(root, "node_modules", "@acme", "pkg", "src") }),
    ).resolves.toMatchObject({ projectRoot: resolve(root) });
  });

  it("resolves a relative TRAILSTEP_RUNS_ROOT against the project root, not the invocation cwd", async () => {
    const root = await makeTree(["packages/sub"]);
    await writeMarker(root, ".git");

    await expect(
      resolveProjectScope({
        cwd: join(root, "packages", "sub"),
        env: { TRAILSTEP_RUNS_ROOT: "custom/runs" },
      }),
    ).resolves.toMatchObject({
      invocationCwd: resolve(root, "packages", "sub"),
      projectRoot: resolve(root),
      runsRoot: resolve(root, "custom/runs"),
      runsRootSource: "env",
    });
  });

  it("honours the exists seam instead of touching the filesystem", async () => {
    const cwd = resolve("/fake/project/packages/sub");
    const markerDir = resolve("/fake/project");
    const probed: string[] = [];

    await expect(
      resolveProjectScope({
        cwd,
        exists: async (path) => {
          probed.push(path);
          return path === join(markerDir, "package.json");
        },
      }),
    ).resolves.toMatchObject({
      invocationCwd: cwd,
      projectRoot: markerDir,
      runsRoot: join(markerDir, ".trailstep", "runs"),
    });

    expect(probed).toContain(join(markerDir, "package.json"));
    expect(probed).toContain(join(cwd, ".git"));
  });
});
