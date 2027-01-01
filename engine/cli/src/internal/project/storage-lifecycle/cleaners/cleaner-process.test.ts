import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { authoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";
import { tmpProject, withEnv } from "../../../../test-support/isolated.js";
import { runCleanerProcess } from "./cleaner-process.js";

const TEST_ROOT = tmpProject("trailstep-cleaner-process-tests-");

function baseRequest(
  projectRoot: string,
  overrides: Partial<authoring.StorageCleanerRequest> = {},
): authoring.StorageCleanerRequest {
  const trailstepRoot = join(projectRoot, ".trailstep");
  const runsRoot = join(trailstepRoot, "runs");
  return {
    schemaVersion: 1,
    mode: "plan",
    projectRoot,
    trailstepRoot,
    runsRoot,
    now: "2026-02-01T00:00:00.000Z",
    runs: { schemaVersion: 1, complete: true, entries: [] },
    options: {},
    ...overrides,
  };
}

async function writeModule(
  task: { readonly id: string },
  variant: string,
  extension: "mjs" | "ts",
  source: string,
): Promise<{ readonly root: string; readonly modulePath: string }> {
  const root = resolve(join(TEST_ROOT, `${task.id}-${variant}`));
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const modulePath = join(root, `fixture-cleaner.${extension}`);
  await writeFile(modulePath, source, "utf8");
  return { root, modulePath };
}

describe("runCleanerProcess", () => {
  it("runs a valid module, passes options through, and cleans its OS temp directory", async ({
    task,
  }) => {
    const { root, modulePath } = await writeModule(
      task,
      "ok",
      "mjs",
      `export async function clean(request) {
        return {
          schemaVersion: 1,
          actions: [{ kind: "cleanup", target: request.mode, reason: String(request.options.flag) }],
          skipped: [{ target: "kept", reason: "pinned" }],
          failures: [],
          warnings: ["fixture warning"],
          summary: "fixture summary",
        };
      }\n`,
    );
    const tmpRoot = resolve(join(TEST_ROOT, `${task.id}-tmp`));
    const trailstepTmp = resolve(join(TEST_ROOT, `${task.id}-trailstep-tmp`));
    await mkdir(tmpRoot, { recursive: true });
    await mkdir(trailstepTmp, { recursive: true });
    try {
      const result = await withEnv({ TMPDIR: tmpRoot, TRAILSTEP_TMP_DIR: trailstepTmp }, () =>
        runCleanerProcess({
          modulePath,
          exportName: "clean",
          request: baseRequest(root, { options: { flag: "value" } }),
          timeoutMs: 5_000,
        }),
      );

      expect(result).toEqual({
        outcome: "ok",
        result: {
          schemaVersion: 1,
          actions: [{ kind: "cleanup", target: "plan", reason: "value" }],
          skipped: [{ target: "kept", reason: "pinned" }],
          failures: [],
          warnings: ["fixture warning"],
          summary: "fixture summary",
        },
      });
      await expect(readdir(tmpRoot)).resolves.toEqual([]);
      await expect(readdir(trailstepTmp)).resolves.toEqual([]);
      await expect(readdir(join(root, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(tmpRoot, { recursive: true, force: true });
      await rm(trailstepTmp, { recursive: true, force: true });
    }
  });

  it("loads a TypeScript cleaner module through tsx", async ({ task }) => {
    const { root, modulePath } = await writeModule(
      task,
      "ts",
      "ts",
      `type Request = { readonly mode: string; readonly options: Record<string, unknown> };
       export function clean(request: Request) {
         return {
           schemaVersion: 1,
           actions: [{ kind: "ts", target: request.mode, reason: "loaded" }],
           skipped: [],
           failures: [],
           warnings: [],
         };
       }\n`,
    );
    try {
      const result = await runCleanerProcess({
        modulePath,
        exportName: "clean",
        request: baseRequest(root),
        timeoutMs: 5_000,
      });

      expect(result).toEqual({
        outcome: "ok",
        result: {
          schemaVersion: 1,
          actions: [{ kind: "ts", target: "plan", reason: "loaded" }],
          skipped: [],
          failures: [],
          warnings: [],
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isolates a timed-out cleaner process", async ({ task }) => {
    const { root, modulePath } = await writeModule(
      task,
      "timeout",
      "mjs",
      "export function hang() { while (true) {} }\n",
    );
    try {
      const result = await runCleanerProcess({
        modulePath,
        exportName: "hang",
        request: baseRequest(root),
        timeoutMs: 150,
      });

      expect(result.outcome).toBe("timed-out");
      expect(result.message).toContain("timed out after 150ms");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isolates an aborted cleaner process", async ({ task }) => {
    const { root, modulePath } = await writeModule(
      task,
      "abort",
      "mjs",
      "export function hang() { while (true) {} }\n",
    );
    const controller = new AbortController();
    try {
      const pending = runCleanerProcess({
        modulePath,
        exportName: "hang",
        request: baseRequest(root),
        timeoutMs: 5_000,
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 50);
      const result = await pending;

      expect(result.outcome).toBe("aborted");
      expect(result.message).toContain("aborted");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isolates a non-zero exit and a missing export as runtime errors", async ({ task }) => {
    const crash = await writeModule(
      task,
      "crash",
      "mjs",
      'export function clean() { process.stderr.write("boom\\n"); process.exit(3); }\n',
    );
    const missing = await writeModule(task, "missing-export", "mjs", "export const other = 1;\n");
    try {
      const crashResult = await runCleanerProcess({
        modulePath: crash.modulePath,
        exportName: "clean",
        request: baseRequest(crash.root),
        timeoutMs: 5_000,
      });
      expect(crashResult.outcome).toBe("runtime-error");
      expect(crashResult.message).toContain("exit code 3");
      expect(crashResult.message).toContain("boom");

      const missingResult = await runCleanerProcess({
        modulePath: missing.modulePath,
        exportName: "clean",
        request: baseRequest(missing.root),
        timeoutMs: 5_000,
      });
      expect(missingResult.outcome).toBe("runtime-error");
      expect(missingResult.message).toContain("not a function");
    } finally {
      await rm(crash.root, { recursive: true, force: true });
      await rm(missing.root, { recursive: true, force: true });
    }
  });

  it("isolates invalid JSON and oversized results", async ({ task }) => {
    const invalidJson = await writeModule(
      task,
      "invalid-json",
      "mjs",
      'export function clean() { JSON.stringify = () => "not json"; return {}; }\n',
    );
    const oversized = await writeModule(
      task,
      "oversized",
      "mjs",
      'export function clean() { return { schemaVersion: 1, actions: [], skipped: [], failures: [], warnings: [], summary: "x".repeat(1024 * 1024 + 100) }; }\n',
    );
    try {
      const invalidResult = await runCleanerProcess({
        modulePath: invalidJson.modulePath,
        exportName: "clean",
        request: baseRequest(invalidJson.root),
        timeoutMs: 5_000,
      });
      expect(invalidResult.outcome).toBe("invalid-report");
      expect(invalidResult.message).toContain("not valid JSON");

      const oversizedResult = await runCleanerProcess({
        modulePath: oversized.modulePath,
        exportName: "clean",
        request: baseRequest(oversized.root),
        timeoutMs: 5_000,
      });
      expect(oversizedResult.outcome).toBe("invalid-report");
      expect(oversizedResult.message).toContain("exceeds 1048576 bytes");
    } finally {
      await rm(invalidJson.root, { recursive: true, force: true });
      await rm(oversized.root, { recursive: true, force: true });
    }
  });
});
