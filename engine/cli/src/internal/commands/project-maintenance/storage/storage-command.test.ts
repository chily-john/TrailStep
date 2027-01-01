import { lstat, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type AgentSessionRecord,
  parseStorageLifecycleDurationDays,
  planStorageLifecycle,
  readStorageLifecycleState,
  resolveStorageLifecyclePolicy,
  trailstepMcpDir,
  trailstepSessionDir,
  trailstepSessionRecordPath,
  trailstepSessionsDir,
  trailstepTmpDir,
  trailstepTmpReclaimedDir,
  writeAgentSessionRecordArtifact,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "@trailstep/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { main } from "../../../../index.js";
import { tmpProject } from "../../../../test-support/isolated.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";
import {
  type CliCommandContext,
  CliCommandError,
} from "../../../command-contract/command-contract.js";
import { storageCommand } from "./storage.js";

const TEST_ROOT = tmpProject("trailstep-storage-command-tests-");

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
});

describe("storage command", () => {
  it("prints usage for bare storage when prompts are unavailable", async ({ task }) => {
    const cwd = resolve(join(TEST_ROOT, task.id));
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
    const cwd = resolve(join(TEST_ROOT, task.id));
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
    const root = resolve(join(TEST_ROOT, `${task.id}-project-scope`));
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
      archiveAfter: "1d",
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
    await writeLifecycleConfig(cwd, { enabled: true, archiveAfter: "1d", deleteAfter: false });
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
    await writeLifecycleConfig(cwd, { enabled: true, archiveAfter: "1d", deleteAfter: false });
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
    await writeLifecycleConfig(cwd, { enabled: true, archiveAfter: "1d", deleteAfter: false });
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
        archiveAfter: duration,
        deleteAfter: false,
      });
      await writeTerminalRun(runsRoot, `old-${index}`, "2020-01-01T00:00:00.000Z");

      const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"]);

      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.lines.join("\n")).toContain(`Would apply: archive old-${index}`);
    }
  });

  it("delegates policy resolution to core instead of mapping durations locally", async () => {
    const source = await readFile(
      fileURLToPath(new URL("./storage-command.ts", import.meta.url)),
      "utf8",
    );

    expect(source).toContain("resolveStorageLifecyclePolicy");
    expect(source).not.toContain("parseStorageLifecycleDurationDays");
    expect(source).not.toMatch(/function\s+(?:toPolicyDays|readLifecycleDuration)\s*\(/u);
  });
});

describe("storage lifecycle defaults and precedence", () => {
  it("applies built-in defaults when no config file exists", async ({ task }) => {
    const cwd = await setupStorageProject(task, "defaults-no-config");
    const runsRoot = join(cwd, "runs");
    await writeTerminalRun(
      runsRoot,
      "archive-default",
      new Date(Date.now() - 10 * DAY_MS).toISOString(),
    );
    await writeTerminalRun(
      runsRoot,
      "delete-default",
      new Date(Date.now() - 40 * DAY_MS).toISOString(),
    );

    const status = await runStorage(cwd, ["storage", "status"]);
    expect(status.exitCode).toBe(0);
    expect(status.lines).toContain("Lifecycle enabled: yes");

    const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.lines.join("\n")).toContain("Would apply: archive archive-default");
    expect(dryRun.lines.join("\n")).toContain("Would apply: delete-hot delete-default");

    const apply = await runStorage(cwd, ["storage", "gc"]);
    expect(apply.exitCode).toBe(0);
    await expect(stat(join(runsRoot, "archive-default"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(runsRoot, "delete-default"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(runsRoot, ".archive", "archive-default.manifest.json")),
    ).resolves.toBeTruthy();
  });

  it("merges global, project, and local lifecycle config by precedence", async ({ task }) => {
    const cwd = await setupStorageProject(task, "scope-precedence");
    const homeDir = join(cwd, "home");
    const runsRoot = join(cwd, "runs");
    await writeScopeLifecycleConfig("global", cwd, homeDir, {
      archiveAfter: "1d",
      deleteAfter: false,
    });
    await writeTerminalRun(runsRoot, "old-run", new Date(Date.now() - 36 * HOUR_MS).toISOString());

    const globalOnly = await runStorage(cwd, ["storage", "gc", "--dry-run"], { homeDir });
    expect(globalOnly.exitCode).toBe(0);
    expect(globalOnly.lines.join("\n")).toContain("Would apply: archive old-run");

    await writeScopeLifecycleConfig("project", cwd, homeDir, {
      archiveAfter: "2d",
      deleteAfter: false,
    });
    const projectOverride = await runStorage(cwd, ["storage", "gc", "--dry-run"], { homeDir });
    expect(projectOverride.exitCode).toBe(0);
    expect(projectOverride.lines.join("\n")).toContain("no storage lifecycle actions");

    await writeScopeLifecycleConfig("local", cwd, homeDir, {
      archiveAfter: "12h",
      deleteAfter: false,
    });
    const localOverride = await runStorage(cwd, ["storage", "gc", "--dry-run"], { homeDir });
    expect(localOverride.exitCode).toBe(0);
    expect(localOverride.lines.join("\n")).toContain("Would apply: archive old-run");
  });

  it("disables the lifecycle when global enabled is false", async ({ task }) => {
    const cwd = await setupStorageProject(task, "global-disabled");
    const homeDir = join(cwd, "home");
    const runsRoot = join(cwd, "runs");
    await writeScopeLifecycleConfig("global", cwd, homeDir, { enabled: false });
    await writeTerminalRun(runsRoot, "old-run", "2020-01-01T00:00:00.000Z");

    const status = await runStorage(cwd, ["storage", "status"], { homeDir });
    expect(status.exitCode).toBe(0);
    expect(status.lines).toContain("Lifecycle enabled: no");

    const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"], { homeDir });
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.lines.join("\n")).toContain("Lifecycle is disabled.");
    expect(dryRun.lines.join("\n")).toContain("no storage lifecycle actions");
    expect(dryRun.lines.join("\n")).not.toContain("Would apply: archive");
    expect(dryRun.lines.join("\n")).not.toContain("Would apply: delete");
  });

  it("honors per-field archiveAfter and deleteAfter false opt-outs", async ({ task }) => {
    const cwd = await setupStorageProject(task, "per-field-opt-out");
    const runsRoot = join(cwd, "runs");
    await writeTerminalRun(runsRoot, "old-run", new Date(Date.now() - 10 * DAY_MS).toISOString());

    await writeLifecycleConfig(cwd, {
      archiveAfter: false,
      deleteAfter: "1d",
    });
    const deleteOnly = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(deleteOnly.exitCode).toBe(0);
    expect(deleteOnly.lines.join("\n")).toContain("Would apply: delete-hot old-run");
    expect(deleteOnly.lines.join("\n")).not.toContain("Would apply: archive old-run");

    await writeLifecycleConfig(cwd, {
      archiveAfter: "1d",
      deleteAfter: false,
    });
    const archiveOnly = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(archiveOnly.exitCode).toBe(0);
    expect(archiveOnly.lines.join("\n")).toContain("Would apply: archive old-run");
    expect(archiveOnly.lines.join("\n")).not.toContain("Would apply: delete-hot old-run");
  });
});

describe("storage command S2 lifecycle rendering and shared plan", () => {
  it("renders tmp/reclaim counts, pending breakdown, new gc actions, and matches core plan actions", async ({
    task,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    const cwd = await setupStorageProject(task, "s2-rendering");
    const runsRoot = join(cwd, "runs");
    const now = Date.now();
    const twoDaysAgo = new Date(now - 2 * DAY_MS);
    const threeDaysAgo = new Date(now - 3 * DAY_MS);
    await writeLifecycleConfig(cwd, {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: "1d", deleteAfter: false },
    });
    const tmpOld = join(trailstepTmpDir(cwd), "old-tmp");
    await mkdir(tmpOld, { recursive: true });
    await writeFile(join(tmpOld, "file.txt"), "tmp", "utf8");
    await utimes(tmpOld, twoDaysAgo, twoDaysAgo);
    const reclaimed = join(trailstepTmpReclaimedDir(cwd), "20260101T000000Z-arch");
    await mkdir(reclaimed, { recursive: true });
    await writeFile(join(reclaimed, "file.txt"), "reclaimed", "utf8");
    await utimes(reclaimed, threeDaysAgo, threeDaysAgo);
    const mcpDir = trailstepMcpDir(cwd);
    await mkdir(mcpDir, { recursive: true });
    await writeFile(
      join(mcpDir, "trst_stale.json"),
      JSON.stringify({ generatedBy: "trailstep" }),
      "utf8",
    );
    const sessionId = "session-old";
    const sessionDir = trailstepSessionDir(cwd, sessionId);
    await mkdir(trailstepSessionsDir(cwd), { recursive: true });
    await mkdir(sessionDir, { recursive: true });
    const record: AgentSessionRecord = {
      id: sessionId,
      createdAt: new Date(now - 60 * DAY_MS).toISOString(),
      requestedName: null,
      resolvedTarget: { provider: "claude" },
      provider: "claude",
      launch: { backend: "built-in-provider", mode: "inherited-stdio" },
      paths: {
        sessionJson: trailstepSessionRecordPath(cwd, sessionId),
        launchPrompt: join(sessionDir, "launch-prompt.md"),
      },
      status: "completed",
      completedAt: new Date(now - 40 * DAY_MS).toISOString(),
    };
    await writeAgentSessionRecordArtifact(trailstepSessionRecordPath(cwd, sessionId), record);
    const stray = join(cwd, ".trailstep", "legacy-arch");
    await mkdir(stray, { recursive: true });
    await writeFile(join(stray, "old.txt"), "stray", "utf8");
    const strayTime = new Date(now - 2 * HOUR_MS);
    await utimes(stray, strayTime, strayTime);
    await utimes(join(stray, "old.txt"), strayTime, strayTime);

    const status = await runStorage(cwd, ["storage", "status"]);
    expect(status.exitCode).toBe(0);
    expect(status.lines).toContain("Tmp hot entries: 1");
    expect(status.lines).toContain("Tmp archived entries: 0");
    expect(status.lines).toContain("Reclaimed entries: 1");
    expect(status.lines.join("\n")).toMatch(/Pending actions: 5 \(/u);
    expect(status.lines.join("\n")).toContain("tmp-archive: 2");
    expect(status.lines.join("\n")).toContain("mcp-delete-tool-json: 1");
    expect(status.lines.join("\n")).toContain("session-delete: 1");
    expect(status.lines.join("\n")).toContain("reclaim: 1");

    const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(dryRun.exitCode).toBe(0);
    const rendered = dryRun.lines
      .filter((line) => line.startsWith("Would apply: "))
      .map((line) => line.slice("Would apply: ".length).split(" (")[0] ?? "")
      .sort();
    const policy = resolveStorageLifecyclePolicy({
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: "1d", deleteAfter: false },
    });
    const coreActions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: new Date(),
    });
    const expected = coreActions
      .map((action) => {
        const target = action.runId ?? action.target;
        const destination =
          action.destinationPath === undefined ? "" : ` -> ${action.destinationPath}`;
        return `${action.action} ${target}${destination}`;
      })
      .sort();
    expect(rendered).toEqual(expected);
    expect(rendered).toContain("tmp-archive old-tmp");
    expect(rendered).toContain("tmp-archive reclaimed/20260101T000000Z-arch");
    expect(rendered).toContain("mcp-delete-tool-json trst_stale.json");
    expect(rendered).toContain("session-delete session-old");
    expect(rendered.some((line) => line.startsWith("reclaim legacy-arch -> "))).toBe(true);
    await expect(lstat(sessionDir)).resolves.toBeDefined();

    const apply = await runStorage(cwd, ["storage", "gc"]);
    expect(apply.exitCode).toBe(0);
    const reclaimLine = apply.lines.find((line) =>
      line.startsWith("Applied: reclaim legacy-arch -> "),
    );
    expect(reclaimLine).toContain(join(trailstepTmpReclaimedDir(cwd), ""));
    expect(reclaimLine).toMatch(
      /-legacy-arch \(unregistered TrailStep entry is 2h old \(grace 1h\)\)$/u,
    );
    await expect(lstat(join(trailstepMcpDir(cwd), "trst_stale.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(lstat(sessionDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(tmpOld)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(trailstepTmpDir(cwd), ".archive", "old-tmp.tar.gz")),
    ).resolves.toBeDefined();
    await expect(lstat(join(cwd, ".trailstep", "legacy-arch"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("renders per-action gc failures without failing the command and continues the sweep", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "s2-failure-rendering");
    await writeLifecycleConfig(cwd, {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      tmp: { archiveAfter: "1d", deleteAfter: false },
    });
    const badDir = join(trailstepTmpDir(cwd), "bad-link");
    await mkdir(badDir, { recursive: true });
    await writeFile(join(badDir, "file.txt"), "bad", "utf8");
    // A symlink child makes the tar archive fail after planning.
    await writeFile(join(badDir, "target.txt"), "target", "utf8");
    await mkdir(join(badDir, "link-dir"), { recursive: true });
    await writeFile(join(badDir, "link-dir", "nested.txt"), "nested", "utf8");
    const { symlink } = await import("node:fs/promises");
    await symlink("target.txt", join(badDir, "link.txt"));
    const twoDaysAgo = new Date(Date.now() - 2 * DAY_MS);
    await utimes(badDir, twoDaysAgo, twoDaysAgo);
    const goodDir = join(trailstepTmpDir(cwd), "good-tmp");
    await mkdir(goodDir, { recursive: true });
    await writeFile(join(goodDir, "file.txt"), "good", "utf8");
    await utimes(goodDir, twoDaysAgo, twoDaysAgo);

    const result = await runStorage(cwd, ["storage", "gc"]);
    expect(result.exitCode).toBe(0);
    expect(result.lines.join("\n")).toContain("Applied: tmp-archive good-tmp");
    expect(result.errors.join("\n")).toContain("Failed: tmp-archive bad-link");
    await expect(lstat(badDir)).resolves.toBeDefined();
    await expect(lstat(goodDir)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("explicit storage gc throttle bypass", () => {
  it("bypasses recent throttle state, applies actions, and records explicit-gc state", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "gc-bypass-throttle");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, {
      enabled: true,
      archiveAfter: "1d",
      deleteAfter: false,
      throttle: "1h",
    });
    await writeTerminalRun(
      runsRoot,
      "bypass-old-run",
      new Date(Date.now() - 2 * DAY_MS).toISOString(),
    );
    await writeStorageLifecycleState(cwd, {
      schemaVersion: 1,
      lastRunAt: new Date().toISOString(),
      lastEntry: "run",
      lastOutcome: "applied",
      failures: 0,
    });

    const result = await runStorage(cwd, ["storage", "gc"]);

    expect(result.exitCode).toBe(0);
    expect(result.lines.join("\n")).toContain("Applied: archive bypass-old-run");
    await expect(stat(join(runsRoot, "bypass-old-run"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({
      schemaVersion: 1,
      lastOutcome: "explicit-gc",
      failures: 0,
    });
  });
});

describe("explicit storage gc lock contention", () => {
  it("skips without blocking when a live lifecycle lock is held", async ({ task }) => {
    const cwd = await setupStorageProject(task, "gc-lock-contended");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, { enabled: true, archiveAfter: "1d", deleteAfter: false });
    await writeTerminalRun(
      runsRoot,
      "locked-old-run",
      new Date(Date.now() - 2 * DAY_MS).toISOString(),
    );
    await expect(
      writeStorageLifecycleLock(cwd, {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        nonce: "held-explicit-gc",
      }),
    ).resolves.toBe(true);

    const result = await runStorage(cwd, ["storage", "gc"]);

    expect(result.exitCode).toBe(0);
    expect(result.errors.join("\n")).toContain("lifecycle sweep skipped");
    expect(result.errors.join("\n")).toContain("another sweep holds the lock");
    expect(result.errors.join("\n")).toContain("no storage lifecycle actions were applied");
    await expect(stat(join(runsRoot, "locked-old-run"))).resolves.toBeDefined();
    await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();
  });

  it("fails distinctly when the lifecycle lock cannot be acquired", async ({ task }) => {
    const cwd = await setupStorageProject(task, "gc-lock-acquire-error");
    const runsRoot = join(cwd, "runs");
    await writeLifecycleConfig(cwd, { enabled: true, archiveAfter: "1d", deleteAfter: false });
    await writeTerminalRun(
      runsRoot,
      "error-old-run",
      new Date(Date.now() - 2 * DAY_MS).toISOString(),
    );
    await writeFile(join(cwd, ".trailstep", "tmp"), "not a directory", "utf8");

    const result = await runStorage(cwd, ["storage", "gc"]);

    expect(result.exitCode).toBe(1);
    expect(result.errors.join("\n")).toContain("Could not acquire the storage lifecycle lock");
    expect(result.errors.join("\n")).not.toContain("lifecycle sweep skipped");
    await expect(stat(join(runsRoot, "error-old-run"))).resolves.toBeDefined();
    await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();

    const directContext: CliCommandContext = {
      cwd,
      homeDir: join(cwd, "home"),
      env: { TRAILSTEP_RUNS_ROOT: "runs" },
      io: { writeLine: () => undefined, writeError: () => undefined },
    };
    const directError = await storageCommand
      .run(storageCommand.parseArgs(["storage", "gc"]), directContext)
      .then(
        (exitCode) => {
          throw new Error(`expected storage gc to reject, resolved with exit ${exitCode}`);
        },
        (error: unknown) => error,
      );
    expect(directError).toBeInstanceOf(CliCommandError);
    expect(directError).toMatchObject({
      code: "storage_lifecycle_lock_error",
      exitCode: 1,
    });
    expect((directError as CliCommandError).message).toContain(
      "Could not acquire the storage lifecycle lock",
    );
  });
});

describe("storage command configured cleaners", () => {
  const cleanerRef = "./fixtures/cleaner.mjs#clean";

  async function writeCleanerFixture(cwd: string): Promise<void> {
    const fixtureDir = join(cwd, "fixtures");
    await mkdir(fixtureDir, { recursive: true });
    await writeFile(
      join(fixtureDir, "cleaner.mjs"),
      `export function clean(request) {
        if (request.options.failOnApply === true && request.mode === "apply") {
          return {
            schemaVersion: 1,
            actions: [],
            skipped: [],
            failures: [{ target: "item-1", message: "apply failed" }],
            warnings: [],
          };
        }
        return {
          schemaVersion: 1,
          actions: [{ kind: "worktree-remove", target: "rel-target", reason: "stale" }],
          skipped: [{ target: "kept", reason: "pinned" }],
          failures: [],
          warnings: [],
          summary: "cleaner " + request.mode,
        };
      }\n`,
      "utf8",
    );
  }

  it("renders configured cleaner status, plan actions, [ref] summary and apply failure state", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "configured-cleaner-rendering");
    await writeCleanerFixture(cwd);
    await writeLifecycleConfig(cwd, {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      cleaners: [{ ref: cleanerRef, options: { failOnApply: true } }],
    });

    const status = await runStorage(cwd, ["storage", "status"]);
    expect(status.exitCode).toBe(0);
    expect(status.lines).toContain(
      `[${cleanerRef}] ok: 1 actions, 1 skipped, 0 failures (cleaner plan)`,
    );

    const dryRun = await runStorage(cwd, ["storage", "gc", "--dry-run"]);
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.lines).toContain(
      `[${cleanerRef}] ok: 1 actions, 1 skipped, 0 failures (cleaner plan)`,
    );
    expect(dryRun.lines).toContain(
      `Would apply [${cleanerRef}]: worktree-remove rel-target (stale)`,
    );
    expect(dryRun.lines).toContain(`[${cleanerRef}] Skipped: kept (pinned)`);
    await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();

    const apply = await runStorage(cwd, ["storage", "gc"]);
    expect(apply.exitCode).toBe(0);
    expect(apply.lines).toContain(`[${cleanerRef}] ok: 0 actions, 0 skipped, 1 failures`);
    expect(apply.errors).toContain(`Failed: [${cleanerRef}] item-1: apply failed`);
    await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({
      schemaVersion: 1,
      lastOutcome: "explicit-gc-with-failures",
      failures: 1,
      cleaners: {
        [cleanerRef]: {
          outcome: "ok",
          actions: 0,
          skipped: 0,
          failures: 1,
          warnings: 0,
        },
      },
    });
  });

  it("emits one machine JSON payload for status, dry-run and apply with quiet stderr", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "configured-cleaner-json");
    await writeCleanerFixture(cwd);
    await writeLifecycleConfig(cwd, {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      cleaners: [{ ref: cleanerRef }],
    });

    const status = await runStorage(cwd, ["storage", "status", "--json"]);
    expect(status.exitCode).toBe(0);
    expect(status.errors).toEqual([]);
    expect(status.lines).toHaveLength(1);
    expect(JSON.parse(status.lines[0] as string)).toMatchObject({
      schemaVersion: 1,
      enabled: true,
      hotRuns: 0,
      archivedRuns: 0,
      pendingActions: 0,
      cleaners: [
        {
          ref: cleanerRef,
          outcome: "ok",
          mode: "plan",
          actions: [{ kind: "worktree-remove", target: "rel-target", reason: "stale" }],
          skipped: [{ target: "kept", reason: "pinned" }],
          failures: [],
          warnings: [],
          summary: "cleaner plan",
        },
      ],
    });

    for (const argv of [
      ["storage", "gc", "--dry-run", "--json"],
      ["storage", "gc", "--json", "--dry-run"],
    ]) {
      const dryRun = await runStorage(cwd, argv);
      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.errors).toEqual([]);
      expect(dryRun.lines).toHaveLength(1);
      expect(JSON.parse(dryRun.lines[0] as string)).toMatchObject({
        schemaVersion: 1,
        dryRun: true,
        planned: [],
        applied: [],
        failures: [],
        cleaners: [
          {
            ref: cleanerRef,
            outcome: "ok",
            mode: "plan",
            summary: "cleaner plan",
          },
        ],
      });
    }
    await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();

    const apply = await runStorage(cwd, ["storage", "gc", "--json"]);
    expect(apply.exitCode).toBe(0);
    expect(apply.errors).toEqual([]);
    expect(apply.lines).toHaveLength(1);
    expect(JSON.parse(apply.lines[0] as string)).toMatchObject({
      schemaVersion: 1,
      dryRun: false,
      planned: [],
      applied: [],
      failures: [],
      cleaners: [
        {
          ref: cleanerRef,
          outcome: "ok",
          mode: "apply",
          summary: "cleaner apply",
        },
      ],
    });
    await expect(readStorageLifecycleState(cwd)).resolves.toMatchObject({
      lastOutcome: "explicit-gc",
      failures: 0,
      cleaners: {
        [cleanerRef]: {
          outcome: "ok",
          actions: 1,
          skipped: 1,
          failures: 0,
          warnings: 0,
        },
      },
    });
  });

  it("emits one machine JSON payload on lock contention with quiet stderr", async ({ task }) => {
    const cwd = await setupStorageProject(task, "machine-gc-lock-contended");
    await writeLifecycleConfig(cwd, { enabled: true, archiveAfter: "1d", deleteAfter: false });
    await writeTerminalRun(
      join(cwd, "runs"),
      "locked-run",
      new Date(Date.now() - 2 * DAY_MS).toISOString(),
    );
    await expect(
      writeStorageLifecycleLock(cwd, {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        nonce: "held-machine-gc",
      }),
    ).resolves.toBe(true);

    const result = await runStorage(cwd, ["storage", "gc", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.lines).toHaveLength(1);
    expect(JSON.parse(result.lines[0] as string)).toEqual({
      schemaVersion: 1,
      dryRun: false,
      skipped: "locked",
      planned: [],
      applied: [],
      failures: [],
      warnings: [],
      cleaners: [],
    });
    await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();
  });

  it("reports invalid cleaner config as one machine error without running storage", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "machine-invalid-cleaner-config");
    await writeLifecycleConfig(cwd, {
      enabled: true,
      archiveAfter: false,
      deleteAfter: false,
      cleaners: [{ ref: cleanerRef, argv: ["--unsupported"] }],
    });

    for (const argv of [
      ["storage", "status", "--json"],
      ["storage", "gc", "--json"],
      ["storage", "gc", "--dry-run", "--json"],
    ]) {
      const result = await runStorage(cwd, argv);
      expect(result.exitCode).toBe(1);
      expect(result.lines).toEqual([]);
      expect(result.errors).toHaveLength(1);
      expect(JSON.parse(result.errors[0] as string)).toMatchObject({
        error: {
          code: "config_error",
          message: expect.stringMatching(
            /storage\.lifecycle\.cleaners\.0\.argv is not a supported cleaner field/,
          ),
        },
      });
    }
    await expect(readStorageLifecycleState(cwd)).resolves.toBeUndefined();
    await expect(stat(join(cwd, ".trailstep", ".storage-lifecycle.lock"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects unsupported storage --json combinations as machine usage errors", async ({
    task,
  }) => {
    const cwd = await setupStorageProject(task, "machine-gc-flag-errors");

    for (const argv of [
      ["storage", "restore", "--json"],
      ["storage", "status", "--bogus", "--json"],
      ["storage", "gc", "--json", "--bogus"],
      ["storage", "--json"],
    ]) {
      const result = await runStorage(cwd, argv);
      expect(result.exitCode).toBe(1);
      expect(result.lines).toEqual([]);
      expect(result.errors).toHaveLength(1);
      expect(JSON.parse(result.errors[0] as string)).toMatchObject({
        error: { code: "usage_error" },
      });
    }
  });
});

async function setupStorageProject(
  task: { readonly id: string },
  variant: string,
): Promise<string> {
  const cwd = resolve(join(TEST_ROOT, `${task.id}-${variant}`));
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(join(cwd, ".git"), { recursive: true });
  await mkdir(join(cwd, ".trailstep"), { recursive: true });
  return cwd;
}

async function writeLifecycleConfig(
  cwd: string,
  lifecycle: Record<string, unknown>,
): Promise<void> {
  await writeScopeLifecycleConfig("project", cwd, join(cwd, "home"), lifecycle);
}

async function writeScopeLifecycleConfig(
  scope: "global" | "project" | "local",
  cwd: string,
  homeDir: string,
  lifecycle: Record<string, unknown>,
): Promise<void> {
  const directory = scope === "global" ? join(homeDir, ".trailstep") : join(cwd, ".trailstep");
  const fileName = scope === "local" ? "config-local.json" : "config.json";
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, fileName),
    `${JSON.stringify({ storage: { lifecycle } }, null, 2)}\n`,
    "utf8",
  );
}

async function runStorage(
  cwd: string,
  argv: readonly string[],
  options: { readonly homeDir?: string } = {},
): Promise<{
  readonly exitCode: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}> {
  const lines: string[] = [];
  const errors: string[] = [];
  const exitCode = await main({
    cwd,
    homeDir: options.homeDir ?? join(cwd, "home"),
    env: { TRAILSTEP_RUNS_ROOT: "runs" },
    argv,
    prompts: undefined,
    io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
  });
  return { exitCode, lines, errors };
}
