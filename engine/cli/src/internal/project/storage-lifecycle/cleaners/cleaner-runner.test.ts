import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { authoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";
import { tmpProject } from "../../../../test-support/isolated.js";
import { createCliStorageLifecycleCleanerInvoker } from "./cleaner-runner.js";

const TEST_ROOT = tmpProject("trailstep-cleaner-runner-tests-");

function baseRequest(
  projectRoot: string,
  mode: "plan" | "apply" = "plan",
): authoring.StorageCleanerBaseRequest {
  const trailstepRoot = join(projectRoot, ".trailstep");
  return {
    schemaVersion: 1,
    mode,
    projectRoot,
    trailstepRoot,
    runsRoot: join(trailstepRoot, "runs"),
    now: "2026-02-01T00:00:00.000Z",
    runs: { schemaVersion: 1, complete: true, entries: [] },
  };
}

async function writeFixture(root: string, relativePath: string, source: string): Promise<void> {
  const path = join(root, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, source, "utf8");
}

describe("createCliStorageLifecycleCleanerInvoker", () => {
  it("runs configured cleaners sequentially in declaration order with their options", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, task.id));
    await rm(root, { recursive: true, force: true });
    await writeFixture(
      root,
      "fixtures/first.mjs",
      `export function clean(request) {
        return {
          schemaVersion: 1,
          actions: [{ kind: "first", target: request.mode, reason: String(request.options.label) }],
          skipped: [],
          failures: [],
          warnings: ["first warning"],
          summary: "first summary",
        };
      }\n`,
    );
    await writeFixture(
      root,
      "fixtures/second.ts",
      `export function clean(request: { readonly options: { readonly label?: unknown } }) {
        return {
          schemaVersion: 1,
          actions: [{ kind: "second", target: String(request.options.label), reason: "ts" }],
          skipped: [],
          failures: [],
          warnings: [],
        };
      }\n`,
    );
    const invoker = createCliStorageLifecycleCleanerInvoker();
    try {
      const results = await invoker({
        cleaners: [
          { ref: "./fixtures/first.mjs#clean", options: { label: "one" }, timeoutMs: 5_000 },
          { ref: "./fixtures/second#clean", options: { label: "two" }, timeoutMs: 5_000 },
        ],
        request: baseRequest(root, "apply"),
      });

      expect(results).toEqual([
        {
          ref: "./fixtures/first.mjs#clean",
          outcome: "ok",
          mode: "apply",
          actions: [{ kind: "first", target: "apply", reason: "one" }],
          skipped: [],
          failures: [],
          warnings: ["first warning"],
          summary: "first summary",
        },
        {
          ref: "./fixtures/second#clean",
          outcome: "ok",
          mode: "apply",
          actions: [{ kind: "second", target: "two", reason: "ts" }],
          skipped: [],
          failures: [],
          warnings: [],
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("resolves a local package cleaner manifest target", async ({ task }) => {
    const root = resolve(join(TEST_ROOT, `${task.id}-package`));
    await rm(root, { recursive: true, force: true });
    await writeFixture(
      root,
      "local-cleaners/package.json",
      `${JSON.stringify({
        name: "local-cleaners",
        type: "module",
        trailstep: { cleaners: { worktrees: "./dist/index.mjs#worktreesCleaner" } },
      })}\n`,
    );
    await writeFixture(
      root,
      "local-cleaners/dist/index.mjs",
      `export const worktreesCleaner = () => ({
        schemaVersion: 1,
        actions: [{ kind: "worktrees", target: "run-1", reason: "manifest" }],
        skipped: [],
        failures: [],
        warnings: [],
      });\n`,
    );
    const invoker = createCliStorageLifecycleCleanerInvoker();
    try {
      const results = await invoker({
        cleaners: [{ ref: "./local-cleaners#worktrees", options: {}, timeoutMs: 5_000 }],
        request: baseRequest(root),
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        ref: "./local-cleaners#worktrees",
        outcome: "ok",
        mode: "plan",
        actions: [{ kind: "worktrees", target: "run-1", reason: "manifest" }],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isolates resolution, timeout, crash and invalid-report failures while later cleaners run", async ({
    task,
  }) => {
    const root = resolve(join(TEST_ROOT, `${task.id}-isolation`));
    await rm(root, { recursive: true, force: true });
    await writeFixture(root, "fixtures/hang.mjs", "export function clean() { while (true) {} }\n");
    await writeFixture(
      root,
      "fixtures/crash.mjs",
      'export function clean() { process.stderr.write("runner crash\\n"); process.exit(3); }\n',
    );
    await writeFixture(
      root,
      "fixtures/invalid.mjs",
      `export function clean() {
        return { schemaVersion: 2, actions: [], skipped: [], failures: [], warnings: [] };
      }\n`,
    );
    await writeFixture(
      root,
      "fixtures/healthy.mjs",
      `export function clean() {
        return {
          schemaVersion: 1,
          actions: [],
          skipped: [],
          failures: [{ target: "item", message: "reported failure" }],
          warnings: [],
          summary: "healthy",
        };
      }\n`,
    );
    const invoker = createCliStorageLifecycleCleanerInvoker();
    try {
      const results = await invoker({
        cleaners: [
          { ref: "./fixtures/missing.mjs#clean", options: {}, timeoutMs: 5_000 },
          { ref: "./fixtures/hang.mjs#clean", options: {}, timeoutMs: 150 },
          { ref: "./fixtures/crash.mjs#clean", options: {}, timeoutMs: 5_000 },
          { ref: "./fixtures/invalid.mjs#clean", options: {}, timeoutMs: 5_000 },
          { ref: "./fixtures/healthy.mjs#clean", options: {}, timeoutMs: 5_000 },
        ],
        request: baseRequest(root),
      });

      expect(results.map((result) => [result.ref, result.outcome])).toEqual([
        ["./fixtures/missing.mjs#clean", "resolution-error"],
        ["./fixtures/hang.mjs#clean", "timed-out"],
        ["./fixtures/crash.mjs#clean", "runtime-error"],
        ["./fixtures/invalid.mjs#clean", "invalid-report"],
        ["./fixtures/healthy.mjs#clean", "ok"],
      ]);
      expect(results[0]?.failures[0]?.message).toContain("not found");
      expect(results[1]?.failures[0]?.message).toContain("timed out after 150ms");
      expect(results[2]?.failures[0]?.message).toContain("exit code 3");
      expect(results[3]?.failures[0]?.message).toContain("schemaVersion must be 1");
      expect(results[4]).toMatchObject({
        outcome: "ok",
        failures: [{ target: "item", message: "reported failure" }],
        summary: "healthy",
      });
      await expect(stat(join(root, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps plan mode non-mutating and never creates project lifecycle state", async ({ task }) => {
    const root = resolve(join(TEST_ROOT, `${task.id}-plan`));
    await rm(root, { recursive: true, force: true });
    await writeFixture(
      root,
      "fixtures/plan.mjs",
      `export function clean(request) {
        return {
          schemaVersion: 1,
          actions: [{ kind: "worktree-remove", target: "run-1", reason: request.mode }],
          skipped: [],
          failures: [],
          warnings: [],
        };
      }\n`,
    );
    const invoker = createCliStorageLifecycleCleanerInvoker();
    try {
      const results = await invoker({
        cleaners: [{ ref: "./fixtures/plan.mjs#clean", options: {}, timeoutMs: 5_000 }],
        request: baseRequest(root, "plan"),
      });

      expect(results[0]).toMatchObject({
        outcome: "ok",
        mode: "plan",
        actions: [{ kind: "worktree-remove", target: "run-1", reason: "plan" }],
      });
      await expect(stat(join(root, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
