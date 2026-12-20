import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseStorageLifecycleDurationDays } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

describe("storage command", () => {
  it("prints usage for bare storage when prompts are unavailable", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-storage-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const lines: string[] = [];

    await expect(
      main({
        argv: ["storage"],
        cwd,
        prompts: undefined,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    expect(lines.join("\n")).toContain("Usage: trailstep storage");
  });

  it("honors TRAILSTEP_RUNS_ROOT for status", async ({ task }) => {
    const cwd = resolve(join("node_modules", ".tmp-trailstep-storage-command-tests", task.id));
    await mkdir(join(cwd, ".git"), { recursive: true });
    const runsRoot = join(cwd, "custom-runs");
    await writeTerminalRun(runsRoot, "custom-root-run", "2026-01-01T00:00:00.000Z");
    const lines: string[] = [];

    await expect(
      main({
        argv: ["storage", "status"],
        cwd,
        env: { TRAILSTEP_RUNS_ROOT: "custom-runs" },
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    expect(lines).toContain(`Runs root: ${resolve(cwd, "custom-runs")}`);
    expect(lines).toContain("Hot runs: 1");
  });
});

async function writeTerminalRun(runsRoot: string, runId: string, timestamp: string): Promise<void> {
  await mkdir(join(runsRoot, runId), { recursive: true });
  await writeFile(
    join(runsRoot, runId, "events.jsonl"),
    `${eventLine({ runId, type: "workflow.started", timestamp })}\n${eventLine({
      runId,
      type: "workflow.completed",
      timestamp,
    })}\n`,
    "utf8",
  );
}

function eventLine(options: {
  readonly runId: string;
  readonly type: string;
  readonly timestamp: string;
}): string {
  return JSON.stringify({
    id: `${options.runId}-${options.type}`,
    runId: options.runId,
    workflowId: "storage-command-workflow",
    type: options.type,
    timestamp: options.timestamp,
    schemaVersion: "v0",
    payload: {},
  });
}

describe("storage command project scope", () => {
  it("reports the project-root runs root from a nested directory (AS5-1)", async ({ task }) => {
    const root = resolve(
      join("node_modules", ".tmp-trailstep-storage-command-tests", `${task.id}-project-scope`),
    );
    const cwd = join(root, "packages", "sub");
    const runsRoot = join(root, ".trailstep", "runs");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await writeTerminalRun(runsRoot, "nested-run", "2026-01-01T00:00:00.000Z");
    const lines: string[] = [];

    await expect(
      main({
        argv: ["storage", "status"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    expect(lines).toContain(`Runs root: ${runsRoot}`);
    expect(lines).toContain("Hot runs: 1");
  });
});

describe("storage command mutating safety paths", () => {
  it("plans gc without mutating on --dry-run and applies the archive on gc", async ({ task }) => {
    const cwd = await setupStorageProject(task, "gc-dry-run");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, {
      enabled: true,
      compressAfter: "1d",
      deleteAfter: "3650d",
    });
    await writeTerminalRun(runsRoot, "old-run", "2020-01-01T00:00:00.000Z");

    const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.lines.join("\n")).toContain("Would apply: archive old-run");
    await expect(stat(join(runsRoot, "old-run"))).resolves.toBeTruthy();

    const apply = await runStorage(cwd, ["storage", "gc"]);
    expect(apply.exitCode).toBe(0);
    expect(apply.lines.join("\n")).toContain("Applied: archive old-run");
    await expect(stat(join(runsRoot, "old-run"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(runsRoot, ".archive", "old-run.manifest.json"))).resolves.toBeTruthy();
  });

  it("refuses to restore over an existing hot run", async ({ task }) => {
    const cwd = await setupStorageProject(task, "restore-overwrite");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, { enabled: true, compressAfter: "1d", deleteAfter: false });
    await writeTerminalRun(runsRoot, "restore-conflict", "2020-01-01T00:00:00.000Z");

    const gc = await runStorage(cwd, ["storage", "gc"]);
    expect(gc.exitCode).toBe(0);
    await writeTerminalRun(runsRoot, "restore-conflict", "2024-01-01T00:00:00.000Z");

    const restoreConflict = await runStorage(cwd, ["storage", "restore", "restore-conflict"]);
    expect(restoreConflict.exitCode).toBe(1);
    expect(restoreConflict.errors.join("\n")).toContain(
      "already exists in hot storage; refusing to overwrite it",
    );
    expect(restoreConflict.errors.join("\n")).not.toContain("fatal error");
    await expect(stat(join(runsRoot, "restore-conflict"))).resolves.toBeTruthy();
    await expect(
      stat(join(runsRoot, ".archive", "restore-conflict.manifest.json")),
    ).resolves.toBeTruthy();
  });

  it("pins, unpins, and refuses to delete a pinned run", async ({ task }) => {
    const cwd = await setupStorageProject(task, "pin-unpin-delete");
    const runsRoot = join(cwd, "runs");
    await writeTerminalRun(runsRoot, "pinned-run", "2024-01-01T00:00:00.000Z");

    const pin = await runStorage(cwd, ["storage", "pin", "pinned-run"]);
    expect(pin.exitCode).toBe(0);
    expect(pin.lines).toContain("Pinned run pinned-run.");
    const pinnedStatus = await runStorage(cwd, ["storage", "status"]);
    expect(pinnedStatus.lines).toContain("Pinned runs: pinned-run");

    const unpin = await runStorage(cwd, ["storage", "unpin", "pinned-run"]);
    expect(unpin.exitCode).toBe(0);
    expect(unpin.lines).toContain("Unpinned run pinned-run.");
    const unpinnedStatus = await runStorage(cwd, ["storage", "status"]);
    expect(unpinnedStatus.lines).toContain("Pinned runs: (none)");

    await runStorage(cwd, ["storage", "pin", "pinned-run"]);
    const deletePinned = await runStorage(cwd, ["storage", "delete", "pinned-run"]);
    expect(deletePinned.exitCode).toBe(1);
    expect(deletePinned.errors.join("\n")).toContain(
      "Run pinned-run is pinned and cannot be deleted.",
    );
    expect(deletePinned.errors.join("\n")).not.toContain("fatal error");
    await expect(stat(join(runsRoot, "pinned-run"))).resolves.toBeTruthy();

    await runStorage(cwd, ["storage", "unpin", "pinned-run"]);
    const deleted = await runStorage(cwd, ["storage", "delete", "pinned-run"]);
    expect(deleted.exitCode).toBe(0);
    expect(deleted.lines).toContain("Deleted run pinned-run.");
    await expect(stat(join(runsRoot, "pinned-run"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("prints a corrupt archive manifest warning on stderr for status and gc (AS3-6)", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "corrupt-manifest-warning");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, { enabled: true, compressAfter: "1d", deleteAfter: false });
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(join(runsRoot, ".archive", "broken.manifest.json"), "{not json\n", "utf8");

    const status = await runStorage(cwd, ["storage", "status"]);
    expect(status.exitCode).toBe(0);
    expect(status.lines.join("\n")).toContain("Archived runs: 0");
    expect(status.errors.join("\n")).toContain(
      "Could not read archived manifest broken.manifest.json",
    );

    const gc = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(gc.exitCode).toBe(0);
    expect(gc.errors.join("\n")).toContain("Could not read archived manifest broken.manifest.json");
  });

  it("distinguishes archived runs from hot runs for pin, unpin, and restore", async ({ task }) => {
    const cwd = await setupStorageProject(task, "archived-vs-hot");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, { enabled: true, compressAfter: "1d", deleteAfter: false });
    await writeTerminalRun(runsRoot, "archived-run", "2020-01-01T00:00:00.000Z");
    await runStorage(cwd, ["storage", "gc"]);

    const archivedStatus = await runStorage(cwd, ["storage", "status"]);
    expect(archivedStatus.lines).toContain("Hot runs: 0");
    expect(archivedStatus.lines).toContain("Archived runs: 1");

    const pinArchived = await runStorage(cwd, ["storage", "pin", "archived-run"]);
    expect(pinArchived.exitCode).toBe(1);
    expect(pinArchived.errors.join("\n")).toContain(
      "Run archived-run is archived; restore it before pinning.",
    );
    expect(pinArchived.errors.join("\n")).not.toContain("fatal error");
    const unpinArchived = await runStorage(cwd, ["storage", "unpin", "archived-run"]);
    expect(unpinArchived.exitCode).toBe(1);
    expect(unpinArchived.errors.join("\n")).toContain(
      "Run archived-run is archived; restore it before unpinning.",
    );
    expect(unpinArchived.errors.join("\n")).not.toContain("fatal error");

    const restored = await runStorage(cwd, ["storage", "restore", "archived-run"]);
    expect(restored.exitCode).toBe(0);
    expect(restored.lines).toContain("Restored archived run archived-run.");
    const hotStatus = await runStorage(cwd, ["storage", "status"]);
    expect(hotStatus.lines).toContain("Hot runs: 1");
    expect(hotStatus.lines).toContain("Archived runs: 0");
    const pinned = await runStorage(cwd, ["storage", "pin", "archived-run"]);
    expect(pinned.exitCode).toBe(0);
  });
});

describe("storage lifecycle duration parity", () => {
  it("applies every accepted duration unit through the shared core parser", async ({ task }) => {
    const durations = ["1ms", "1s", "1m", "1h", "1d", "1w", "1.5d"];

    for (const [index, duration] of durations.entries()) {
      expect(parseStorageLifecycleDurationDays(duration)).toBeGreaterThan(0);
      const cwd = await setupStorageProject(task, `duration-${index}`);
      const runsRoot = join(cwd, "runs");
      await writeLifecycleConfig(cwd, {
        enabled: true,
        compressAfter: duration,
        deleteAfter: false,
      });
      await writeTerminalRun(runsRoot, `old-${index}`, "2020-01-01T00:00:00.000Z");

      const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"]);

      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.lines.join("\n")).toContain(`Would apply: archive old-${index}`);
    }
  });

  it("imports the shared duration parser instead of defining a local copy", async () => {
    const source = await readFile(
      fileURLToPath(new URL("./storage-command.ts", import.meta.url)),
      "utf8",
    );

    expect(source).toContain("parseStorageLifecycleDurationDays");
    expect(source).not.toMatch(/function\s+durationDays\s*\(/u);
  });
});

async function setupStorageProject(
  task: { readonly id: string },
  variant: string,
): Promise<string> {
  const cwd = resolve(
    join("node_modules", ".tmp-trailstep-storage-command-tests", `${task.id}-${variant}`),
  );
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(join(cwd, ".git"), { recursive: true });
  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  return cwd;
}

async function writeLifecycleConfig(
  cwd: string,
  lifecycle: Record<string, unknown>,
): Promise<void> {
  await writeFile(
    join(cwd, ".trailstep", "config.json"),
    `${JSON.stringify({ storage: { lifecycle } }, null, 2)}\n`,
    "utf8",
  );
}

async function runStorage(
  cwd: string,
  argv: readonly string[],
): Promise<{
  readonly exitCode: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}> {
  const lines: string[] = [];
  const errors: string[] = [];
  const exitCode = await main({
    cwd,
    env: { TRAILSTEP_RUNS_ROOT: "runs" },
    argv,
    prompts: undefined,
    io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
  });
  return { exitCode, lines, errors };
}
