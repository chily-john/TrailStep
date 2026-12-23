import { lstat, mkdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  setEntryMtime,
  setTreeMtime,
  writeTerminalRun,
} from "../../../../../test/fixtures/lifecycle.test-support.js";
import {
  type AgentSessionRecord,
  serializeWatchCursorRecord,
  trailstepMcpDir,
  trailstepSessionDir,
  trailstepSessionRecordPath,
  trailstepSessionsDir,
  trailstepTmpArchiveDir,
  trailstepTmpDir,
  trailstepTmpReclaimedDir,
} from "../../../../contracts/trailstep/trailstep.js";
import { writeAgentSessionRecordArtifact } from "../../artifacts/artifacts.js";
import {
  applyStorageLifecycle,
  planStorageLifecycle,
  readStorageLifecycleStatus,
} from "../lifecycle.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-02-01T00:00:00.000Z");

interface Fixture {
  readonly cwd: string;
  readonly trailstepRoot: string;
  readonly runsRoot: string;
  readonly sessionDir: string;
}

async function seedFixture(taskId: string): Promise<Fixture> {
  const cwd = join("node_modules", ".tmp-trailstep-storage-s2-tests", taskId);
  await rm(cwd, { recursive: true, force: true });
  const trailstepRoot = join(cwd, ".trailstep");
  const runsRoot = join(trailstepRoot, "runs");
  await mkdir(runsRoot, { recursive: true });

  await writeTerminalRun(
    runsRoot,
    "old-terminal",
    "workflow-a",
    new Date(NOW.getTime() - 10 * DAY_MS).toISOString(),
  );

  const tmpDir = trailstepTmpDir(cwd);
  await mkdir(join(tmpDir, "project"), { recursive: true });
  await writeFile(join(tmpDir, "project", "scratch.txt"), "tmp", "utf8");
  await setEntryMtime(join(tmpDir, "project"), new Date(NOW.getTime() - 2 * DAY_MS));
  const reclaimedEntry = join(trailstepTmpReclaimedDir(cwd), "20260101T000000Z-arch");
  await mkdir(reclaimedEntry, { recursive: true });
  await writeFile(join(reclaimedEntry, "old.txt"), "old", "utf8");
  await setEntryMtime(reclaimedEntry, new Date(NOW.getTime() - 3 * DAY_MS));
  await mkdir(trailstepTmpArchiveDir(cwd), { recursive: true });
  const archived = join(trailstepTmpArchiveDir(cwd), "old.tar.gz");
  await writeFile(archived, "placeholder", "utf8");
  await utimes(
    archived,
    new Date(NOW.getTime() - 3 * DAY_MS),
    new Date(NOW.getTime() - 3 * DAY_MS),
  );

  const mcpDir = trailstepMcpDir(cwd);
  await mkdir(join(mcpDir, ".cursor"), { recursive: true });
  await writeFile(
    join(mcpDir, "trst_stale.json"),
    JSON.stringify({ generatedBy: "trailstep" }),
    "utf8",
  );
  await writeFile(
    join(mcpDir, ".cursor", "old-terminal.json"),
    serializeWatchCursorRecord("old-terminal", 1),
    "utf8",
  );

  const sessionsDir = trailstepSessionsDir(cwd);
  await mkdir(sessionsDir, { recursive: true });
  const sessionId = "session-old";
  const sessionDir = trailstepSessionDir(cwd, sessionId);
  await mkdir(sessionDir, { recursive: true });
  const record: AgentSessionRecord = {
    id: sessionId,
    createdAt: new Date(NOW.getTime() - 50 * DAY_MS).toISOString(),
    requestedName: null,
    resolvedTarget: { provider: "claude" },
    provider: "claude",
    launch: { backend: "built-in-provider", mode: "inherited-stdio" },
    paths: {
      sessionJson: trailstepSessionRecordPath(cwd, sessionId),
      launchPrompt: join(sessionDir, "launch-prompt.md"),
    },
    status: "completed",
    completedAt: new Date(NOW.getTime() - 40 * DAY_MS).toISOString(),
  };
  await writeAgentSessionRecordArtifact(trailstepSessionRecordPath(cwd, sessionId), record);

  const stray = join(trailstepRoot, "legacy-arch");
  await mkdir(stray, { recursive: true });
  await writeFile(join(stray, "old.txt"), "stray", "utf8");
  await setTreeMtime(stray, new Date(NOW.getTime() - 2 * HOUR_MS));

  return { cwd, trailstepRoot, runsRoot, sessionDir };
}

const POLICY = {
  enabled: true,
  archiveAfterDays: 1,
  deleteAfterDays: false as const,
  tmpRetention: { archiveAfterDays: 1, deleteAfterDays: false as const },
};

describe("one storage lifecycle plan/apply path for all action classes", () => {
  it("reports status counts and pending actions, keeps dry-run non-mutating, and applies the identical action list", async ({
    task,
  }) => {
    const { cwd, trailstepRoot, runsRoot, sessionDir } = await seedFixture(task.id);
    // Cursor references a hot run, so it stays until the run archive happens in
    // this same sweep; the run exists at plan time and the cursor is not stale.
    const status = await readStorageLifecycleStatus({
      cwd,
      runsRoot,
      policy: POLICY,
      now: NOW,
    });
    expect(status).toMatchObject({
      runsRoot,
      enabled: true,
      hotRuns: 1,
      archivedRuns: 0,
      pinnedRuns: [],
      tmpHotEntries: 1,
      tmpArchivedEntries: 1,
      reclaimedEntries: 1,
      pendingActions: 6,
      pendingActionBreakdown: {
        archive: 1,
        "tmp-archive": 2,
        reclaim: 1,
        "mcp-delete-tool-json": 1,
        "session-delete": 1,
      },
    });

    const planned = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: POLICY,
      now: NOW,
    });
    expect(planned).toHaveLength(6);
    expect(planned.map((action) => `${action.action}:${action.target}`)).toEqual(
      expect.arrayContaining([
        "archive:old-terminal",
        "tmp-archive:project",
        "tmp-archive:reclaimed/20260101T000000Z-arch",
        "reclaim:legacy-arch",
        "mcp-delete-tool-json:trst_stale.json",
        "session-delete:session-old",
      ]),
    );

    const dryRun = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: POLICY,
      now: NOW,
      dryRun: true,
    });
    expect(dryRun.planned).toEqual(planned);
    expect(dryRun.applied).toEqual([]);
    expect(dryRun.failures).toEqual([]);
    await expect(lstat(join(runsRoot, "old-terminal"))).resolves.toBeDefined();
    await expect(lstat(join(trailstepTmpDir(cwd), "project"))).resolves.toBeDefined();
    await expect(lstat(sessionDir)).resolves.toBeDefined();

    const applied = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: POLICY,
      now: NOW,
    });
    expect(applied.planned).toEqual(planned);
    expect(applied.failures).toEqual([]);
    expect(applied.applied).toEqual(planned);

    await expect(stat(join(runsRoot, "old-terminal"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(join(runsRoot, ".archive", "old-terminal.manifest.json")),
    ).resolves.toBeDefined();
    await expect(lstat(join(trailstepTmpDir(cwd), "project"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(trailstepTmpArchiveDir(cwd), "project.tar.gz"))).resolves.toBeDefined();
    await expect(
      lstat(join(trailstepTmpArchiveDir(cwd), "reclaimed%2F20260101T000000Z-arch.tar.gz")),
    ).resolves.toBeDefined();
    await expect(lstat(sessionDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(trailstepMcpDir(cwd), "trst_stale.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // The cursor referenced a hot run that this same sweep archived; cursor
    // staleness is evaluated before mutation, so it survives this pass.
    await expect(
      lstat(join(trailstepMcpDir(cwd), ".cursor", "old-terminal.json")),
    ).resolves.toBeDefined();
    await expect(lstat(join(trailstepRoot, "legacy-arch"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      lstat(join(trailstepTmpReclaimedDir(cwd), "20260201T000000Z-legacy-arch")),
    ).resolves.toBeDefined();
    // Archived tmp entries are untouched when deleteAfter is opted out.
    await expect(lstat(join(trailstepTmpArchiveDir(cwd), "old.tar.gz"))).resolves.toBeDefined();
  });

  it("returns no cleanup actions for any class when the global lifecycle is disabled", async ({
    task,
  }) => {
    const { cwd, runsRoot } = await seedFixture(task.id);
    const disabled = { ...POLICY, enabled: false };
    const disabledStatus = await readStorageLifecycleStatus({
      cwd,
      runsRoot,
      policy: disabled,
      now: NOW,
    });
    expect(disabledStatus.enabled).toBe(false);
    expect(disabledStatus.pendingActions).toBe(0);
    expect(disabledStatus.pendingActionBreakdown).toEqual({});

    const planned = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy: disabled,
      now: NOW,
    });
    expect(planned).toEqual([]);
    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: disabled,
      now: NOW,
    });
    expect(result.planned).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(result.failures).toEqual([]);
    await expect(lstat(join(runsRoot, "old-terminal"))).resolves.toBeDefined();
    await expect(lstat(join(trailstepTmpDir(cwd), "project"))).resolves.toBeDefined();
    await expect(lstat(join(trailstepMcpDir(cwd), "trst_stale.json"))).resolves.toBeDefined();
  });

  it("resolves custom projectRoot/trailstepRoot and runsRoot options", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-storage-s2-tests", `${task.id}-default`);
    const projectRoot = join(
      "node_modules",
      ".tmp-trailstep-storage-s2-tests",
      `${task.id}-project`,
    );
    const customTrailstepRoot = join(projectRoot, "custom-state");
    const customRunsRoot = join(projectRoot, "custom-runs");
    await rm(cwd, { recursive: true, force: true });
    await rm(projectRoot, { recursive: true, force: true });
    await mkdir(join(customTrailstepRoot, "tmp", "orphan"), { recursive: true });
    await writeFile(join(customTrailstepRoot, "tmp", "orphan", "data.txt"), "custom", "utf8");
    await setEntryMtime(
      join(customTrailstepRoot, "tmp", "orphan"),
      new Date(NOW.getTime() - 2 * DAY_MS),
    );
    await mkdir(customRunsRoot, { recursive: true });

    const planned = await planStorageLifecycle({
      cwd,
      projectRoot,
      trailstepRoot: customTrailstepRoot,
      runsRoot: customRunsRoot,
      policy: {
        enabled: true,
        archiveAfterDays: false,
        deleteAfterDays: false,
        tmpRetention: { archiveAfterDays: 1, deleteAfterDays: false },
      },
      now: NOW,
    });
    expect(planned.map((action) => `${action.action}:${action.target}`)).toEqual([
      "tmp-archive:orphan",
    ]);
    const result = await applyStorageLifecycle({
      cwd,
      projectRoot,
      trailstepRoot: customTrailstepRoot,
      runsRoot: customRunsRoot,
      policy: {
        enabled: true,
        archiveAfterDays: false,
        deleteAfterDays: false,
        tmpRetention: { archiveAfterDays: 1, deleteAfterDays: false },
      },
      now: NOW,
    });
    expect(result.failures).toEqual([]);
    await expect(
      lstat(join(customTrailstepRoot, "tmp", ".archive", "orphan.tar.gz")),
    ).resolves.toBeDefined();
  });
});
