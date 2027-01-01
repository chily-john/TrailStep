import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../../test-support/isolated.js";
import { CleanerResolutionError, resolveStorageCleanerReference } from "./cleaner-resolution.js";

const TEST_ROOT = tmpProject("trailstep-cleaner-resolution-tests-");

const CLEANER_SOURCE =
  "export function worktreesCleaner() { return { schemaVersion: 1, actions: [], skipped: [], failures: [], warnings: [] }; }\n";

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeSource(path: string, source = CLEANER_SOURCE): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, source, "utf8");
}

async function expectResolutionError(
  run: () => Promise<unknown>,
  code: string,
): Promise<CleanerResolutionError> {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(CleanerResolutionError);
  expect((caught as CleanerResolutionError).code).toBe(code);
  return caught as CleanerResolutionError;
}

describe("resolveStorageCleanerReference", () => {
  it("resolves a relative direct module ref and preserves the export name", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const modulePath = join(projectRoot, "fixtures", "direct.mjs");
    await writeSource(modulePath);

    await expect(
      resolveStorageCleanerReference("./fixtures/direct.mjs#worktreesCleaner", { projectRoot }),
    ).resolves.toEqual({
      ref: "./fixtures/direct.mjs#worktreesCleaner",
      modulePath,
      exportName: "worktreesCleaner",
    });
  });

  it("resolves a relative TypeScript module ref", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const modulePath = join(projectRoot, "fixtures", "direct.ts");
    await writeSource(modulePath);

    await expect(
      resolveStorageCleanerReference("./fixtures/direct#worktreesCleaner", { projectRoot }),
    ).resolves.toEqual({
      ref: "./fixtures/direct#worktreesCleaner",
      modulePath,
      exportName: "worktreesCleaner",
    });
  });

  it("resolves a relative package directory through trailstep.cleaners", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const packageDir = join(projectRoot, "local-cleaners");
    const modulePath = join(packageDir, "dist", "index.mjs");
    await writeJson(join(packageDir, "package.json"), {
      name: "local-cleaners",
      type: "module",
      trailstep: { cleaners: { worktrees: "./dist/index.mjs#worktreesCleaner" } },
    });
    await writeSource(modulePath);

    await expect(
      resolveStorageCleanerReference("./local-cleaners#worktrees", { projectRoot }),
    ).resolves.toEqual({
      ref: "./local-cleaners#worktrees",
      modulePath,
      exportName: "worktreesCleaner",
    });
  });

  it("resolves a relative package.json path through trailstep.cleaners", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const packageDir = join(projectRoot, "manifest-pkg");
    const modulePath = join(packageDir, "index.mjs");
    await writeJson(join(packageDir, "package.json"), {
      name: "manifest-pkg",
      trailstep: { cleaners: { worktrees: "./index.mjs#worktreesCleaner" } },
    });
    await writeSource(modulePath);

    await expect(
      resolveStorageCleanerReference("./manifest-pkg/package.json#worktrees", { projectRoot }),
    ).resolves.toEqual({
      ref: "./manifest-pkg/package.json#worktrees",
      modulePath,
      exportName: "worktreesCleaner",
    });
  });

  it("resolves an installed package ref from project node_modules", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    const packageDir = join(projectRoot, "node_modules", "@acme", "cleaners");
    const modulePath = join(packageDir, "dist", "index.mjs");
    await writeJson(join(packageDir, "package.json"), {
      name: "@acme/cleaners",
      type: "module",
      exports: { ".": { import: "./dist/index.mjs" } },
      trailstep: { cleaners: { worktrees: "./dist/index.mjs#worktreesCleaner" } },
    });
    await writeSource(modulePath);

    await expect(
      resolveStorageCleanerReference("@acme/cleaners#worktrees", { projectRoot }),
    ).resolves.toEqual({
      ref: "@acme/cleaners#worktrees",
      modulePath,
      exportName: "worktreesCleaner",
    });
  });

  it("rejects malformed refs, missing packages and missing cleaner targets", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, task.id);
    await rm(projectRoot, { recursive: true, force: true });
    await mkdir(join(projectRoot, "node_modules"), { recursive: true });

    await expectResolutionError(
      () => resolveStorageCleanerReference("not-a-ref", { projectRoot }),
      "cleaner_not_found",
    );
    await expectResolutionError(
      () => resolveStorageCleanerReference("@acme/missing#worktrees", { projectRoot }),
      "cleaner_not_found",
    );

    const packageDir = join(projectRoot, "local-cleaners");
    await writeJson(join(packageDir, "package.json"), {
      name: "local-cleaners",
      trailstep: { cleaners: { other: "./index.mjs#worktreesCleaner" } },
    });
    await expectResolutionError(
      () => resolveStorageCleanerReference("./local-cleaners#worktrees", { projectRoot }),
      "cleaner_not_found",
    );
  });

  it("rejects invalid manifests, malformed targets and missing modules", async ({ task }) => {
    const projectRoot = resolve(TEST_ROOT, `${task.id}-invalid`);
    await rm(projectRoot, { recursive: true, force: true });

    const missingMetadata = join(projectRoot, "no-metadata");
    await writeJson(join(missingMetadata, "package.json"), { name: "no-metadata" });
    await expectResolutionError(
      () => resolveStorageCleanerReference("./no-metadata#worktrees", { projectRoot }),
      "cleaner_manifest_invalid",
    );

    const malformedManifest = join(projectRoot, "bad-json");
    await mkdir(malformedManifest, { recursive: true });
    await writeFile(join(malformedManifest, "package.json"), "{not json\n", "utf8");
    await expectResolutionError(
      () => resolveStorageCleanerReference("./bad-json#worktrees", { projectRoot }),
      "cleaner_manifest_invalid",
    );

    const malformedTarget = join(projectRoot, "bad-target");
    await writeJson(join(malformedTarget, "package.json"), {
      name: "bad-target",
      trailstep: { cleaners: { worktrees: "./index.mjs" } },
    });
    await expectResolutionError(
      () => resolveStorageCleanerReference("./bad-target#worktrees", { projectRoot }),
      "cleaner_manifest_invalid",
    );

    const escapedTarget = join(projectRoot, "escaped-target");
    await writeJson(join(escapedTarget, "package.json"), {
      name: "escaped-target",
      trailstep: { cleaners: { worktrees: "../outside.mjs#worktreesCleaner" } },
    });
    await expectResolutionError(
      () => resolveStorageCleanerReference("./escaped-target#worktrees", { projectRoot }),
      "cleaner_manifest_invalid",
    );

    const missingModule = join(projectRoot, "missing-module");
    await writeJson(join(missingModule, "package.json"), {
      name: "missing-module",
      trailstep: { cleaners: { worktrees: "./missing.mjs#worktreesCleaner" } },
    });
    await expectResolutionError(
      () => resolveStorageCleanerReference("./missing-module#worktrees", { projectRoot }),
      "cleaner_module_missing",
    );

    await expectResolutionError(
      () =>
        resolveStorageCleanerReference("./missing-direct.mjs#worktreesCleaner", { projectRoot }),
      "cleaner_module_missing",
    );

    const tsxPath = join(projectRoot, "tsx-cleaner.tsx");
    await writeSource(tsxPath);
    await expectResolutionError(
      () => resolveStorageCleanerReference("./tsx-cleaner.tsx#worktreesCleaner", { projectRoot }),
      "cleaner_module_missing",
    );
  });
});
