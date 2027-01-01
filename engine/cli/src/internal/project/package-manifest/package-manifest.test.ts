import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../test-support/isolated.js";
import {
  PackageManifestError,
  parseDirectModuleRef,
  parseManifestTarget,
  readPackageManifestTarget,
  readPackageManifestTargets,
  resolvePackageManifestPath,
} from "./package-manifest.js";

const TEST_ROOT = tmpProject("trailstep-package-manifest-tests-");

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function expectErrorCode(run: () => unknown, code: string): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(PackageManifestError);
  expect((caught as PackageManifestError).code).toBe(code);
}

describe("resolvePackageManifestPath", () => {
  it("resolves a local package directory relative to cwd", async ({ task }) => {
    const cwd = resolve(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true });
    const packageDir = join(cwd, "local-pkg");
    const packageJsonPath = join(packageDir, "package.json");
    await writeJson(packageJsonPath, { name: "local-pkg" });

    expect(resolvePackageManifestPath("./local-pkg", { cwd })).toBe(packageJsonPath);
    expect(resolvePackageManifestPath(packageDir, { cwd })).toBe(packageJsonPath);
  });

  it("distinguishes a local directory without a manifest from a missing package", async ({
    task,
  }) => {
    const cwd = resolve(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(cwd, "empty-dir"), { recursive: true });

    expectErrorCode(() => resolvePackageManifestPath("./empty-dir", { cwd }), "manifest_missing");
    expectErrorCode(
      () => resolvePackageManifestPath("./missing-dir", { cwd }),
      "package_not_found",
    );
  });

  it("resolves package manifests from node_modules even when exports hide package.json", async ({
    task,
  }) => {
    const base = resolve(TEST_ROOT, task.id);
    await rm(base, { recursive: true, force: true });
    const cwd = join(base, "invocation");
    const packageRoot = join(base, "project");
    const packageDir = join(packageRoot, "node_modules", "@acme", "cleaner-pkg");
    const packageJsonPath = join(packageDir, "package.json");
    await writeJson(packageJsonPath, {
      name: "@acme/cleaner-pkg",
      exports: { ".": { import: "./index.mjs" } },
      trailstep: { cleaners: { main: "./index.mjs#cleaner" } },
    });

    expect(resolvePackageManifestPath("@acme/cleaner-pkg", { cwd, packageRoot })).toBe(
      packageJsonPath,
    );
  });

  it("walks up from a resolved package entry when node_modules lookup fails", async ({ task }) => {
    const cwd = resolve(TEST_ROOT, `${task.id}-walk`);
    await rm(cwd, { recursive: true, force: true });
    const packageDir = join(cwd, "node_modules", "walk-pkg");
    const packageJsonPath = join(packageDir, "package.json");
    await writeJson(packageJsonPath, {
      name: "walk-pkg",
      main: "./index.js",
      exports: { ".": "./index.js" },
    });
    await writeFile(join(packageDir, "index.js"), "export const value = 1;\n", "utf8");

    expect(resolvePackageManifestPath("walk-pkg", { cwd })).toBe(packageJsonPath);
  });

  it("fails closed for missing and malformed package names", async ({ task }) => {
    const cwd = resolve(TEST_ROOT, task.id);
    await rm(cwd, { recursive: true, force: true });
    await mkdir(cwd, { recursive: true });
    await writeJson(join(cwd, "package.json"), { name: "consumer" });

    expectErrorCode(
      () => resolvePackageManifestPath("@acme/missing", { cwd }),
      "package_not_found",
    );
    expectErrorCode(
      () => resolvePackageManifestPath("../node_modules/pkg", { cwd }),
      "package_not_found",
    );
    expectErrorCode(
      () => resolvePackageManifestPath("node_modules/pkg", { cwd }),
      "package_not_found",
    );
  });
});

describe("readPackageManifestTarget", () => {
  it("reads one target from trailstep.<section>", () => {
    const packageJson = {
      name: "@acme/cleaners",
      trailstep: {
        cleaners: { worktrees: "./dist/index.js#worktreesCleaner" },
      },
    };
    expect(
      readPackageManifestTarget(packageJson, {
        packageName: "@acme/cleaners",
        section: "cleaners",
        targetName: "worktrees",
      }),
    ).toBe("./dist/index.js#worktreesCleaner");
    expect(
      readPackageManifestTargets(packageJson, {
        packageName: "@acme/cleaners",
        section: "cleaners",
      }),
    ).toEqual({ worktrees: "./dist/index.js#worktreesCleaner" });
  });

  it("reports absent metadata and missing keys distinctly", () => {
    expectErrorCode(
      () =>
        readPackageManifestTarget(
          { name: "@acme/cleaners" },
          { packageName: "@acme/cleaners", section: "cleaners", targetName: "worktrees" },
        ),
      "manifest_missing",
    );
    expectErrorCode(
      () =>
        readPackageManifestTarget(
          { name: "@acme/cleaners", trailstep: { workflows: {} } },
          { packageName: "@acme/cleaners", section: "cleaners", targetName: "worktrees" },
        ),
      "manifest_missing",
    );
    expectErrorCode(
      () =>
        readPackageManifestTarget(
          { name: "@acme/cleaners", trailstep: { cleaners: { other: "./index.mjs#x" } } },
          { packageName: "@acme/cleaners", section: "cleaners", targetName: "worktrees" },
        ),
      "manifest_target_missing",
    );
  });

  it("rejects non-object metadata, non-string targets and empty targets", () => {
    expectErrorCode(
      () =>
        readPackageManifestTarget(
          { name: "@acme/cleaners", trailstep: { cleaners: [] } },
          { packageName: "@acme/cleaners", section: "cleaners", targetName: "worktrees" },
        ),
      "manifest_target_invalid",
    );
    expectErrorCode(
      () =>
        readPackageManifestTarget(
          { name: "@acme/cleaners", trailstep: { cleaners: { worktrees: 42 } } },
          { packageName: "@acme/cleaners", section: "cleaners", targetName: "worktrees" },
        ),
      "manifest_target_invalid",
    );
    expectErrorCode(
      () =>
        readPackageManifestTarget(
          { name: "@acme/cleaners", trailstep: { cleaners: { worktrees: "" } } },
          { packageName: "@acme/cleaners", section: "cleaners", targetName: "worktrees" },
        ),
      "manifest_target_invalid",
    );
    expectErrorCode(
      () =>
        readPackageManifestTarget(null, {
          packageName: "@acme/cleaners",
          section: "cleaners",
          targetName: "worktrees",
        }),
      "manifest_target_invalid",
    );
  });
});

describe("parseManifestTarget", () => {
  it("parses a relative module path and export name", () => {
    expect(
      parseManifestTarget("./flows/review.mjs#reviewWorkflow", {
        packageName: "@acme/workflows",
        section: "workflows",
        targetName: "review",
      }),
    ).toEqual({ modulePath: "./flows/review.mjs", exportName: "reviewWorkflow" });
  });

  it.each([
    ["missing hash", "./index.mjs"],
    ["empty module half", "#reviewWorkflow"],
    ["empty export half", "./index.mjs#"],
    ["duplicate hash", "./index.mjs#one#two"],
    ["absolute path", "/tmp/index.mjs#review"],
    ["windows drive", "C:/tmp/index.mjs#review"],
    ["url scheme", "file:///tmp/index.mjs#review"],
    ["backslash separator", ".\\index.mjs#review"],
    ["bare path without dot slash", "flows/review.mjs#review"],
    ["node_modules traversal", "./node_modules/pkg/index.mjs#review"],
    ["export with whitespace", "./index.mjs#bad export"],
  ])("rejects %s", (_label, target) => {
    expectErrorCode(
      () =>
        parseManifestTarget(target, {
          packageName: "@acme/workflows",
          section: "workflows",
          targetName: "review",
        }),
      "manifest_target_invalid",
    );
  });

  it("rejects escaped package targets and accepts contained dot segments", () => {
    expectErrorCode(
      () =>
        parseManifestTarget("../outside.mjs#review", {
          packageName: "@acme/workflows",
          section: "workflows",
          targetName: "review",
          packageDir: TEST_ROOT,
        }),
      "manifest_target_invalid",
    );
    expect(
      parseManifestTarget("./sub/../inside.mjs#review", {
        packageName: "@acme/workflows",
        section: "workflows",
        targetName: "review",
        packageDir: TEST_ROOT,
      }),
    ).toEqual({ modulePath: "./sub/../inside.mjs", exportName: "review" });
  });
});

describe("parseDirectModuleRef", () => {
  it("parses path-only, named export and absolute direct refs", () => {
    expect(parseDirectModuleRef("./workflow.mjs")).toEqual({ moduleRef: "./workflow.mjs" });
    expect(parseDirectModuleRef("./workflow.mjs#review")).toEqual({
      moduleRef: "./workflow.mjs",
      exportName: "review",
    });
    expect(parseDirectModuleRef("/tmp/workflow.ts#review")).toEqual({
      moduleRef: "/tmp/workflow.ts",
      exportName: "review",
    });
  });

  it.each([
    "",
    "#review",
    "./workflow.mjs#",
    "./workflow.mjs#one#two",
    "./node_modules/pkg/workflow.mjs#review",
    "./workflow.mjs#bad export",
    "./workflow.mjs\u0000",
  ])("rejects invalid direct module ref %j", (raw) => {
    expectErrorCode(() => parseDirectModuleRef(raw), "manifest_target_invalid");
  });
});
