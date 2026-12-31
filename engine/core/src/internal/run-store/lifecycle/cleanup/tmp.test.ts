import { lstat, mkdir, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { list as listTarEntries } from "tar";
import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../../test/fixtures/isolated.test-support.js";
import {
  setEntryMtime,
  writeActiveRun,
  writeLiveLock,
  writeTerminalRun,
} from "../../../../../test/fixtures/lifecycle.test-support.js";
import {
  trailstepTmpArchiveDir,
  trailstepTmpDir,
} from "../../../../contracts/trailstep/storage/storage.js";
import { applyStorageLifecycle, pinRun, planStorageLifecycle } from "../lifecycle.js";
import { applyTmpArchiveAction, applyTmpDeleteHotAction, tmpArchiveFileName } from "./tmp.js";

const TEST_ROOT = tmpDir("trailstep-storage-s2-tests-");

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-02-01T00:00:00.000Z");
const RUN_POLICY_OFF = {
  enabled: true,
  archiveAfterDays: false as const,
  deleteAfterDays: false as const,
};

async function setup(taskId: string) {
  const cwd = join(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true });
  const trailstepRoot = join(cwd, ".trailstep");
  const runsRoot = join(trailstepRoot, "runs");
  await mkdir(runsRoot, { recursive: true });
  return { cwd, trailstepRoot, runsRoot, tmpDir: trailstepTmpDir(cwd) };
}

async function writeTmpEntry(
  tmpDir: string,
  name: string,
  oldMs: number,
  content = "data",
): Promise<string> {
  const dir = join(tmpDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "file.txt"), content, "utf8");
  await setEntryMtime(dir, new Date(NOW.getTime() - oldMs));
  return dir;
}

describe("tmp storage lifecycle actions", () => {
  it("archives old orphan/project/reclaimed entries with standard tar.gz, skips young and run-owner-protected entries, and deletes older reclaimed entries", async ({
    task,
  }) => {
    const { cwd, runsRoot, tmpDir } = await setup(task.id);
    await writeTmpEntry(tmpDir, "orphan-dir", 1.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "project", 1.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "reclaimed/20260101T000000Z-arch", 2.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "young-dir", 60 * 60 * 1000);
    await writeTmpEntry(tmpDir, "eligible-run", 1.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "gone-run", 1.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "live-run", 1.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "pinned-hot", 1.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "waiting-run", 1.5 * DAY_MS);
    await writeTerminalRun(runsRoot, "eligible-run", "wf", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(runsRoot, "live-run", "wf", "2026-01-01T00:00:00.000Z");
    await writeLiveLock(join(runsRoot, "live-run"), "live-run");
    await writeTerminalRun(runsRoot, "pinned-hot", "wf", "2026-01-01T00:00:00.000Z");
    await pinRun({ runsRoot, runId: "pinned-hot" });
    await writeActiveRun(runsRoot, "waiting-run", "wf", "2026-01-01T00:00:00.000Z");

    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const actions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
    });
    const tmpActions = actions
      .filter((action) => action.action.startsWith("tmp-"))
      .map((action) => `${action.action}:${action.target}`)
      .sort();
    expect(tmpActions).toEqual(
      [
        "tmp-archive:eligible-run",
        "tmp-archive:gone-run",
        "tmp-archive:orphan-dir",
        "tmp-archive:project",
        "tmp-delete-hot:reclaimed/20260101T000000Z-arch",
      ].sort(),
    );
  });

  it("archives with the shared tar.gz codec and preserves original entry age for later archived deletion", async ({
    task,
  }) => {
    const { cwd, runsRoot, tmpDir } = await setup(task.id);
    const sourceMtime = new Date(NOW.getTime() - 1.5 * DAY_MS);
    const sourceDir = await writeTmpEntry(tmpDir, "orphan-dir", 1.5 * DAY_MS, "hello-tar");
    await expect(stat(join(tmpDir, "orphan-dir", "file.txt"))).resolves.toBeDefined();

    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const result = await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: NOW,
    });
    expect(result.failures).toEqual([]);
    expect(result.applied.map((action) => `${action.action}:${action.target}`)).toEqual([
      "tmp-archive:orphan-dir",
    ]);
    await expect(lstat(sourceDir)).rejects.toMatchObject({ code: "ENOENT" });
    const archiveDir = trailstepTmpArchiveDir(cwd);
    const archivePath = join(archiveDir, "orphan-dir.tar.gz");
    const archiveStats = await stat(archivePath);
    expect(archiveStats.mtimeMs).toBeCloseTo(sourceMtime.getTime(), -2);
    const entries: string[] = [];
    await listTarEntries({
      file: archivePath,
      onReadEntry: (entry) => entries.push(entry.path),
    });
    expect(entries.sort()).toContain("file.txt");

    // At original age 2.5d the preserved archive age already exceeds the 2d
    // tmp deleteAfter; a 3d-from-archive creation rule would wrongly keep it.
    const nowLater = new Date(NOW.getTime() + 1.3 * DAY_MS);
    const laterActions = await planStorageLifecycle({
      cwd,
      runsRoot,
      policy,
      now: nowLater,
    });
    expect(laterActions.map((action) => `${action.action}:${action.target}`)).toContain(
      "tmp-delete-archive:orphan-dir.tar.gz",
    );
    await applyStorageLifecycle({ cwd, runsRoot, policy, now: nowLater });
    await expect(stat(archivePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("records a tmp archive failure, preserves the hot entry, and continues the sweep", async ({
    task,
  }) => {
    const { cwd, runsRoot, tmpDir } = await setup(task.id);
    const badDir = await writeTmpEntry(tmpDir, "bad-link", 1.5 * DAY_MS);
    await symlink("file.txt", join(badDir, "link.txt"));
    await setEntryMtime(badDir, new Date(NOW.getTime() - 1.5 * DAY_MS));
    await writeTmpEntry(tmpDir, "good-dir", 1.5 * DAY_MS);
    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: false as const },
    };

    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      action: "tmp-archive",
      target: "bad-link",
    });
    expect(result.failures[0]?.message).toMatch(/unsafe entry|symbolic link/u);
    expect(result.applied.map((action) => `${action.action}:${action.target}`)).toEqual([
      "tmp-archive:good-dir",
    ]);
    await expect(lstat(badDir)).resolves.toBeDefined();
    await expect(stat(join(trailstepTmpArchiveDir(cwd), "bad-link.tar.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(stat(join(trailstepTmpArchiveDir(cwd), "good-dir.tar.gz"))).resolves.toBeDefined();
    await expect(lstat(join(tmpDir, "good-dir"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("deletes expired archived tmp entries and honors tmp per-field opt-outs", async ({ task }) => {
    const { cwd, runsRoot, tmpDir } = await setup(task.id);
    const archiveDir = trailstepTmpArchiveDir(cwd);
    await mkdir(archiveDir, { recursive: true });
    const expiredArchive = join(archiveDir, "expired.tar.gz");
    await writeFile(expiredArchive, "placeholder", "utf8");
    const oldTime = new Date(NOW.getTime() - 2.5 * DAY_MS);
    await utimes(expiredArchive, oldTime, oldTime);
    await writeTmpEntry(tmpDir, "delete-only-entry", 2.5 * DAY_MS);
    await writeTmpEntry(tmpDir, "archive-only-entry", 1.5 * DAY_MS);

    const deleteOnly = await planStorageLifecycle({
      cwd,
      runsRoot,
      now: NOW,
      policy: {
        ...RUN_POLICY_OFF,
        tmpRetention: { archiveAfterDays: false as const, deleteAfterDays: 2 },
      },
    });
    expect(deleteOnly.map((action) => `${action.action}:${action.target}`).sort()).toEqual(
      ["tmp-delete-archive:expired.tar.gz", "tmp-delete-hot:delete-only-entry"].sort(),
    );
    expect(deleteOnly.map((action) => `${action.action}:${action.target}`).sort()).not.toContain(
      "tmp-archive:archive-only-entry",
    );

    const archiveOnly = await planStorageLifecycle({
      cwd,
      runsRoot,
      now: NOW,
      policy: {
        ...RUN_POLICY_OFF,
        tmpRetention: { archiveAfterDays: 1, deleteAfterDays: false as const },
      },
    });
    expect(archiveOnly.map((action) => `${action.action}:${action.target}`).sort()).toEqual([
      "tmp-archive:archive-only-entry",
      "tmp-archive:delete-only-entry",
    ]);
    expect(archiveOnly.map((action) => `${action.action}:${action.target}`)).not.toContain(
      "tmp-delete-archive:expired.tar.gz",
    );

    const applied = await applyStorageLifecycle({
      cwd,
      runsRoot,
      now: NOW,
      policy: {
        ...RUN_POLICY_OFF,
        tmpRetention: { archiveAfterDays: false as const, deleteAfterDays: 2 },
      },
    });
    expect(applied.failures).toEqual([]);
    await expect(stat(expiredArchive)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(tmpDir, "delete-only-entry"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(lstat(join(tmpDir, "archive-only-entry"))).resolves.toBeDefined();
    expect(tmpArchiveFileName("orphan-dir")).toBe("orphan-dir.tar.gz");
  });

  it("never sweeps tmp entries owned by an archived pinned run and encodes reclaimed archive names", async ({
    task,
  }) => {
    const { cwd, runsRoot, tmpDir } = await setup(task.id);
    await writeTmpEntry(tmpDir, "pinned-archived", 3 * DAY_MS);
    await writeTmpEntry(tmpDir, "reclaimed/20260101T000000Z-arch", 3 * DAY_MS);
    const archiveDir = join(runsRoot, ".archive");
    await mkdir(archiveDir, { recursive: true });
    await writeFile(
      join(archiveDir, "pinned-archived.manifest.json"),
      `${JSON.stringify({
        schemaVersion: 2,
        payloadFormat: "tar.gz",
        runId: "pinned-archived",
        pinned: true,
      })}\n`,
      "utf8",
    );

    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const actions = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(actions.map((action) => `${action.action}:${action.target}`).sort()).toEqual([
      "tmp-delete-hot:reclaimed/20260101T000000Z-arch",
    ]);

    const archiveName = tmpArchiveFileName("reclaimed/20260101T000000Z-arch");
    expect(archiveName).not.toContain("/");
    expect(archiveName).toContain("reclaimed%2F20260101T000000Z-arch");
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      now: NOW,
      policy: {
        ...RUN_POLICY_OFF,
        tmpRetention: { archiveAfterDays: false as const, deleteAfterDays: 2 },
      },
    });
    // The pinned archived run entry was preserved while the reclaimed entry was deleted.
    await expect(lstat(join(tmpDir, "pinned-archived"))).resolves.toBeDefined();
  });
  it("skips tmp cleanup when the tmp container is a symlink and never touches its target", async ({
    task,
  }) => {
    const { cwd, runsRoot, trailstepRoot } = await setup(task.id);
    const outside = join(cwd, "outside-tmp");
    const victimDir = join(outside, "victim-entry");
    await mkdir(victimDir, { recursive: true });
    await writeFile(join(victimDir, "file.txt"), "victim", "utf8");
    await setEntryMtime(victimDir, new Date(NOW.getTime() - 3 * DAY_MS));
    const outsideArchive = join(outside, ".archive");
    await mkdir(outsideArchive, { recursive: true });
    const victimArchive = join(outsideArchive, "victim.tar.gz");
    await writeFile(victimArchive, "victim-archive", "utf8");
    const oldTime = new Date(NOW.getTime() - 3 * DAY_MS);
    await utimes(victimArchive, oldTime, oldTime);
    await symlink(outside, join(trailstepRoot, "tmp"));

    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(planned.filter((action) => action.action.startsWith("tmp-"))).toEqual([]);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(result.applied.filter((action) => action.action.startsWith("tmp-"))).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("tmp cleanup") && warning.includes("symbolic link"),
      ),
    ).toBe(true);
    await expect(lstat(victimDir)).resolves.toBeDefined();
    await expect(lstat(victimArchive)).resolves.toBeDefined();
    expect(await readdir(outsideArchive)).toEqual(["victim.tar.gz"]);
  });

  it("skips tmp archive writes and archived deletes when tmp/.archive is a symlink", async ({
    task,
  }) => {
    const { cwd, runsRoot, tmpDir } = await setup(task.id);
    await mkdir(tmpDir, { recursive: true });
    const hot = await writeTmpEntry(tmpDir, "old-entry", 1.5 * DAY_MS);
    const outside = join(cwd, "outside-archive");
    await mkdir(outside, { recursive: true });
    const victimArchive = join(outside, "victim.tar.gz");
    await writeFile(victimArchive, "victim-archive", "utf8");
    const oldTime = new Date(NOW.getTime() - 3 * DAY_MS);
    await utimes(victimArchive, oldTime, oldTime);
    await symlink(outside, join(tmpDir, ".archive"));

    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(planned.filter((action) => action.action.startsWith("tmp-"))).toEqual([]);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(result.failures).toEqual([]);
    expect(result.applied.filter((action) => action.action.startsWith("tmp-"))).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("tmp archive cleanup") && warning.includes("symbolic link"),
      ),
    ).toBe(true);
    await expect(lstat(hot)).resolves.toBeDefined();
    await expect(lstat(victimArchive)).resolves.toBeDefined();
    expect(await readdir(outside)).toEqual(["victim.tar.gz"]);
  });

  it("skips reclaimed tmp and stray reclaim actions when tmp/reclaimed is a symlink", async ({
    task,
  }) => {
    const { cwd, runsRoot, trailstepRoot, tmpDir } = await setup(task.id);
    await mkdir(tmpDir, { recursive: true });
    const outside = join(cwd, "outside-reclaimed");
    const outsideVictim = join(outside, "victim-entry");
    await mkdir(outsideVictim, { recursive: true });
    await writeFile(join(outsideVictim, "file.txt"), "victim", "utf8");
    await setEntryMtime(outsideVictim, new Date(NOW.getTime() - 3 * DAY_MS));
    await symlink(outside, join(tmpDir, "reclaimed"));
    const stray = join(trailstepRoot, "legacy-arch");
    await mkdir(stray, { recursive: true });
    await writeFile(join(stray, "old.txt"), "stray", "utf8");
    await setEntryMtime(stray, new Date(NOW.getTime() - 2 * 60 * 60 * 1000));

    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(planned.filter((action) => action.action.startsWith("tmp-"))).toEqual([]);
    expect(planned.filter((action) => action.action === "reclaim")).toEqual([]);
    const result = await applyStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    expect(result.failures).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("reclaimed tmp cleanup") && warning.includes("symbolic link"),
      ),
    ).toBe(true);
    await expect(lstat(stray)).resolves.toBeDefined();
    await expect(lstat(outsideVictim)).resolves.toBeDefined();
    expect(await readdir(outside)).toEqual(["victim-entry"]);
  });

  it("revalidates tmp run-owner safety at apply time for archive and delete", async ({ task }) => {
    const { cwd, runsRoot, trailstepRoot, tmpDir } = await setup(task.id);
    const archiveEntry = await writeTmpEntry(tmpDir, "archive-run", 1.5 * DAY_MS);
    const deleteEntry = await writeTmpEntry(tmpDir, "delete-run", 2.5 * DAY_MS);
    await writeTerminalRun(runsRoot, "archive-run", "wf", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(runsRoot, "delete-run", "wf", "2026-01-01T00:00:00.000Z");
    const policy = {
      ...RUN_POLICY_OFF,
      tmpRetention: { archiveAfterDays: 1, deleteAfterDays: 2 },
    };
    const planned = await planStorageLifecycle({ cwd, runsRoot, policy, now: NOW });
    const archiveAction = planned.find(
      (action) => action.action === "tmp-archive" && action.target === "archive-run",
    );
    const deleteAction = planned.find(
      (action) => action.action === "tmp-delete-hot" && action.target === "delete-run",
    );
    expect(archiveAction).toBeDefined();
    expect(deleteAction).toBeDefined();
    if (archiveAction === undefined || deleteAction === undefined) return;

    await writeLiveLock(join(runsRoot, "archive-run"), "archive-run");
    await pinRun({ runsRoot, runId: "delete-run" });

    await expect(applyTmpArchiveAction(archiveAction, { trailstepRoot, runsRoot })).rejects.toThrow(
      /no longer safe/u,
    );
    await expect(
      applyTmpDeleteHotAction(deleteAction, { trailstepRoot, runsRoot }),
    ).rejects.toThrow(/no longer safe/u);
    await expect(lstat(archiveEntry)).resolves.toBeDefined();
    await expect(lstat(deleteEntry)).resolves.toBeDefined();
    await expect(
      stat(join(trailstepTmpArchiveDir(cwd), "archive-run.tar.gz")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
