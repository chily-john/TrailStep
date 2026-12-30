import {
  lstat,
  lutimes,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../../test/fixtures/isolated.test-support.js";
import {
  setEntryMtime,
  setTreeMtime,
} from "../../../../../test/fixtures/lifecycle.test-support.js";
import { applyStorageLifecycle, planStorageLifecycle } from "../lifecycle.js";
import { applyReclaimAction, planReclaimActions } from "./reclaim.js";

const TEST_ROOT = tmpDir("trailstep-storage-s2-tests-");

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-02-01T00:00:00.000Z");
const REGISTERED = [
  ".gitignore",
  "config.json",
  "config-local.json",
  "runs",
  "tmp",
  "sessions",
  "worktrees",
  "mcp",
  ".storage-lifecycle.json",
  ".storage-lifecycle.lock",
] as const;

async function setup(taskId: string) {
  const cwd = join(TEST_ROOT, taskId);
  await rm(cwd, { recursive: true, force: true });
  const trailstepRoot = join(cwd, ".trailstep");
  await mkdir(trailstepRoot, { recursive: true });
  return { cwd, trailstepRoot };
}

async function makeEntry(root: string, name: string, ageMs: number): Promise<string> {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "content.txt"), name, "utf8");
  await setTreeMtime(path, new Date(NOW.getTime() - ageMs));
  return path;
}

describe("stray TrailStep reclaim lifecycle actions", () => {
  it("never moves registered entries, moves only entries older than the 1h grace window, and logs unique destinations", async ({
    task,
  }) => {
    const { cwd, trailstepRoot } = await setup(task.id);
    for (const registered of REGISTERED) {
      if (registered === "tmp") {
        await mkdir(join(trailstepRoot, registered), { recursive: true });
      } else if (registered.includes(".") && !registered.startsWith(".")) {
        await writeFile(join(trailstepRoot, registered), "{}\n", "utf8");
      } else {
        await mkdir(join(trailstepRoot, registered), { recursive: true });
        await writeFile(join(trailstepRoot, registered, "keep.txt"), "keep", "utf8");
      }
      await setTreeMtime(join(trailstepRoot, registered), new Date(NOW.getTime() - 5 * HOUR_MS));
    }
    const oldPath = await makeEntry(trailstepRoot, "legacy-arch", 2 * HOUR_MS);
    const freshPath = await makeEntry(trailstepRoot, "active-writer", 30 * 60 * 1000);
    const workOrders = await makeEntry(trailstepRoot, "work-orders", 2 * HOUR_MS);

    const planned = await planReclaimActions({ trailstepRoot, now: NOW });
    expect(planned.actions.map((action) => `${action.action}:${action.target}`).sort()).toEqual([
      "reclaim:legacy-arch",
      "reclaim:work-orders",
    ]);
    const legacyAction = planned.actions.find((action) => action.target === "legacy-arch");
    expect(legacyAction?.destinationPath).toBe(
      join(trailstepRoot, "tmp", "reclaimed", "20260201T000000Z-legacy-arch"),
    );

    const result = await applyStorageLifecycle({
      cwd,
      trailstepRoot,
      runsRoot: join(trailstepRoot, "runs"),
      now: NOW,
      policy: { enabled: true, archiveAfterDays: false, deleteAfterDays: false },
    });
    expect(result.failures).toEqual([]);
    expect(result.applied.map((action) => `${action.action}:${action.target}`).sort()).toEqual([
      "reclaim:legacy-arch",
      "reclaim:work-orders",
    ]);
    await expect(lstat(oldPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(workOrders)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await readFile(
        join(trailstepRoot, "tmp", "reclaimed", "20260201T000000Z-legacy-arch", "content.txt"),
        "utf8",
      ),
    ).toBe("legacy-arch");
    await expect(lstat(freshPath)).resolves.toBeDefined();
    for (const registered of REGISTERED) {
      await expect(lstat(join(trailstepRoot, registered))).resolves.toBeDefined();
    }
  });

  it("computes newest mtime recursively without following symlinks", async ({ task }) => {
    const { cwd, trailstepRoot } = await setup(task.id);
    const outside = join(cwd, "outside-target.txt");
    await writeFile(outside, "recent target", "utf8");
    const recentChildDir = join(trailstepRoot, "nested-recent");
    await mkdir(recentChildDir, { recursive: true });
    await writeFile(join(recentChildDir, "fresh.txt"), "fresh", "utf8");
    await setEntryMtime(recentChildDir, new Date(NOW.getTime() - 3 * HOUR_MS));
    await setEntryMtime(
      join(recentChildDir, "fresh.txt"),
      new Date(NOW.getTime() - 10 * 60 * 1000),
    );

    const linkEntry = join(trailstepRoot, "link-old");
    await mkdir(linkEntry, { recursive: true });
    await symlink(outside, join(linkEntry, "escape-link"));
    const old = new Date(NOW.getTime() - 3 * HOUR_MS);
    await lutimes(join(linkEntry, "escape-link"), old, old);
    await utimes(linkEntry, old, old);

    const actions = await planStorageLifecycle({
      cwd,
      runsRoot: join(trailstepRoot, "runs"),
      now: NOW,
      policy: { enabled: true, archiveAfterDays: false, deleteAfterDays: false },
    });
    const reclaimActions = actions
      .filter((action) => action.action === "reclaim")
      .map((action) => action.target);
    expect(reclaimActions).toEqual(["link-old"]);
    expect(reclaimActions).not.toContain("nested-recent");

    await applyStorageLifecycle({
      cwd,
      runsRoot: join(trailstepRoot, "runs"),
      now: NOW,
      policy: { enabled: true, archiveAfterDays: false, deleteAfterDays: false },
    });
    // The symlink was moved with its entry; its target remained untouched.
    await expect(lstat(join(linkEntry, "escape-link"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(outside)).resolves.toBeDefined();
    await expect(
      lstat(join(trailstepRoot, "tmp", "reclaimed", "20260201T000000Z-link-old", "escape-link")),
    ).resolves.toBeDefined();
  });

  it("chooses a collision-free destination and never overwrites an existing reclaimed entry", async ({
    task,
  }) => {
    const { cwd, trailstepRoot } = await setup(task.id);
    await makeEntry(trailstepRoot, "legacy-dir", 2 * HOUR_MS);
    const existing = join(trailstepRoot, "tmp", "reclaimed", "20260201T000000Z-legacy-dir");
    await mkdir(existing, { recursive: true });
    await writeFile(join(existing, "existing.txt"), "keep-existing", "utf8");

    const planned = await planReclaimActions({ trailstepRoot, now: NOW });
    expect(planned.actions).toHaveLength(1);
    expect(planned.actions[0]?.destinationPath).toBe(
      join(trailstepRoot, "tmp", "reclaimed", "20260201T000000Z-legacy-dir-2"),
    );

    const result = await applyStorageLifecycle({
      cwd,
      runsRoot: join(trailstepRoot, "runs"),
      now: NOW,
      policy: { enabled: true, archiveAfterDays: false, deleteAfterDays: false },
    });
    expect(result.failures).toEqual([]);
    expect(await readFile(join(existing, "existing.txt"), "utf8")).toBe("keep-existing");
    expect(
      await readFile(
        join(trailstepRoot, "tmp", "reclaimed", "20260201T000000Z-legacy-dir-2", "content.txt"),
        "utf8",
      ),
    ).toBe("legacy-dir");
  });

  it("reports a failed reclaim move without throwing", async ({ task }) => {
    const { trailstepRoot } = await setup(task.id);
    const source = await makeEntry(trailstepRoot, "vanished", 2 * HOUR_MS);
    const planned = await planReclaimActions({ trailstepRoot, now: NOW });
    const action = planned.actions.find((entry) => entry.target === "vanished");
    expect(action).toBeDefined();
    if (action === undefined) return;
    await rm(source, { recursive: true, force: true });
    await expect(applyReclaimAction(action, { trailstepRoot })).rejects.toMatchObject({
      message: expect.stringContaining("no longer exists"),
    });
    // A later planned move still applies through the same action list path.
    await makeEntry(trailstepRoot, "other", 2 * HOUR_MS);
    const applied = await applyStorageLifecycle({
      cwd: dirname(trailstepRoot),
      runsRoot: join(trailstepRoot, "runs"),
      now: NOW,
      policy: { enabled: true, archiveAfterDays: false, deleteAfterDays: false },
    });
    expect(applied.failures).toEqual([]);
    expect(applied.applied.map((entry) => entry.target)).toEqual(["other"]);
    expect(
      (await readdir(join(trailstepRoot, "tmp", "reclaimed"))).some((name) =>
        name.endsWith("-other"),
      ),
    ).toBe(true);
  });
  it("retries a unique destination suffix without overwriting when a collision appears after planning", async ({
    task,
  }) => {
    const { cwd, trailstepRoot } = await setup(task.id);
    await makeEntry(trailstepRoot, "legacy-dir", 2 * HOUR_MS);
    const planned = await planReclaimActions({ trailstepRoot, now: NOW });
    const action = planned.actions.find((entry) => entry.target === "legacy-dir");
    expect(action?.destinationPath).toBeDefined();
    if (action === undefined || action.destinationPath === undefined) return;
    const racedDestination = action.destinationPath;
    await mkdir(racedDestination, { recursive: true });
    await writeFile(join(racedDestination, "raced.txt"), "keep-raced", "utf8");

    await applyReclaimAction(action, { trailstepRoot });
    expect(await readFile(join(racedDestination, "raced.txt"), "utf8")).toBe("keep-raced");
    expect(await readFile(join(`${racedDestination}-2`, "content.txt"), "utf8")).toBe("legacy-dir");
    await expect(lstat(join(trailstepRoot, "legacy-dir"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const outside = join(cwd, "outside-reclaim-target");
    await mkdir(outside, { recursive: true });

    await makeEntry(trailstepRoot, "legacy-link", 2 * HOUR_MS);
    const linkPlan = await planReclaimActions({ trailstepRoot, now: NOW });
    const linkAction = linkPlan.actions.find((entry) => entry.target === "legacy-link");
    expect(linkAction?.destinationPath).toBeDefined();
    if (linkAction === undefined || linkAction.destinationPath === undefined) return;
    await symlink(outside, linkAction.destinationPath);
    await applyReclaimAction(linkAction, { trailstepRoot });
    expect(await readdir(outside)).toEqual([]);
    expect(await readFile(join(`${linkAction.destinationPath}-2`, "content.txt"), "utf8")).toBe(
      "legacy-link",
    );
  });
});
