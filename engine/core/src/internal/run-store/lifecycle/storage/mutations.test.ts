import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { tmpDir } from "../../../../../test/fixtures/isolated.test-support.js";
import { writeTerminalRun } from "../../../../../test/fixtures/lifecycle.test-support.js";
import {
  applyStorageLifecycle,
  archiveRun,
  deleteArchivedRun,
  deleteRun,
  pinRun,
  restoreArchivedRun,
  unpinRun,
} from "../lifecycle.js";

const TEST_ROOT = tmpDir("trailstep-storage-lifecycle-tests-");

describe("storage mutations", () => {
  it("rejects pin and unpin for archived or missing runs", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "archived-run", "workflow-a", "2026-01-01T00:00:00.000Z");
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });

    await expect(pinRun({ runsRoot, runId: "archived-run" })).rejects.toThrow(
      "archived; restore it before pinning",
    );
    await expect(unpinRun({ runsRoot, runId: "archived-run" })).rejects.toThrow(
      "archived; restore it before unpinning",
    );
    await expect(pinRun({ runsRoot, runId: "missing-run" })).rejects.toThrow("does not exist");
  });

  it("deletes archived runs but protects pinned hot runs", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await writeTerminalRun(runsRoot, "archived-delete", "workflow-a", "2026-01-01T00:00:00.000Z");
    await writeTerminalRun(runsRoot, "hot-pinned", "workflow-a", "2026-01-01T00:00:00.000Z");
    await pinRun({ runsRoot, runId: "hot-pinned" });
    await applyStorageLifecycle({
      cwd,
      runsRoot,
      policy: { enabled: true, archiveAfterDays: 1 },
      now: new Date("2026-01-03T00:00:00.000Z"),
    });

    await expect(deleteRun({ runsRoot, runId: "hot-pinned" })).rejects.toThrow(
      "pinned and cannot be deleted",
    );
    await deleteRun({ runsRoot, runId: "archived-delete" });

    await expect(stat(join(runsRoot, ".archive", "archived-delete.tar.gz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(join(runsRoot, ".archive", "archived-delete.manifest.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses reserved names in every name-addressed storage operation", async ({ task }) => {
    const cwd = join(TEST_ROOT, task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await rm(cwd, { recursive: true, force: true });
    await mkdir(join(runsRoot, ".staging"), { recursive: true });
    await writeFile(join(runsRoot, ".staging", "keep.txt"), "staged", "utf8");
    await mkdir(join(runsRoot, ".archive"), { recursive: true });
    await writeFile(join(runsRoot, ".archive", "keep.txt"), "archived", "utf8");

    const operations = [
      () => archiveRun({ runsRoot, runId: ".staging" }),
      () => restoreArchivedRun({ runsRoot, runId: ".staging" }),
      () => pinRun({ runsRoot, runId: ".staging" }),
      () => unpinRun({ runsRoot, runId: ".staging" }),
      () => deleteRun({ runsRoot, runId: ".staging" }),
      () => deleteArchivedRun({ runsRoot, runId: ".archive" }),
      () => deleteRun({ runsRoot, runId: ".Archive" }),
      // Windows ignores trailing dots/spaces, so these must not alias the
      // reserved entries either.
      () => deleteRun({ runsRoot, runId: ".staging." }),
      () => deleteRun({ runsRoot, runId: ".staging " }),
      () => archiveRun({ runsRoot, runId: ".archive." }),
      () => deleteArchivedRun({ runsRoot, runId: ".archive " }),
      // Dot/space aliases of the runs root or its parent must never reach rm.
      () => deleteRun({ runsRoot, runId: "..." }),
      () => deleteRun({ runsRoot, runId: ".. " }),
      () => archiveRun({ runsRoot, runId: ". " }),
      () => deleteArchivedRun({ runsRoot, runId: ".." }),
    ];

    for (const operation of operations) {
      await expect(operation()).rejects.toMatchObject({
        message: expect.stringMatching(/reserved for TrailStep storage infrastructure/u),
        failure: { code: "run_name_reserved" },
      });
    }

    await expect(readFile(join(runsRoot, ".staging", "keep.txt"), "utf8")).resolves.toBe("staged");
    await expect(readFile(join(runsRoot, ".archive", "keep.txt"), "utf8")).resolves.toBe(
      "archived",
    );
  });
});
