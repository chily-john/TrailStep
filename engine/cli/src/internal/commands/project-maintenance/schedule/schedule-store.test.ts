import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../../command-contract/command-contract.js";
import {
  appendScheduleDefinition,
  readSchedulesDocument,
  removeScheduleDefinition,
  schedulesFilePath,
  writeSchedulesDocument,
} from "./schedule-store.js";

async function project(taskId: string): Promise<string> {
  const cwd = resolve(join("node_modules", ".tmp-trailstep-schedule-tests", taskId));
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await mkdir(cwd, { recursive: true });
  return cwd;
}

const definition = (id: string) => ({
  id,
  workflow: "./workflows/review.mjs",
  every: "1h",
  enabled: true,
  input: { family: "generalization", scope: "Inspect." },
});

describe("schedule store", () => {
  it("treats a missing file as empty without creating .mountain", async ({ task }) => {
    const cwd = await project(task.id);
    await expect(readSchedulesDocument(cwd)).resolves.toBeUndefined();
    expect(existsSync(join(cwd, ".mountain"))).toBe(false);
  });

  it("appends atomically, preserves order, and leaves no temp files", async ({ task }) => {
    const cwd = await project(task.id);
    await appendScheduleDefinition(cwd, definition("alpha"));
    const doc = await appendScheduleDefinition(cwd, definition("beta"));
    expect(doc.schedules.map((entry) => entry.id)).toEqual(["alpha", "beta"]);
    const contents = await readFile(schedulesFilePath(cwd), "utf8");
    expect(JSON.parse(contents)).toEqual({
      schemaVersion: 1,
      schedules: [definition("alpha"), definition("beta")],
    });
    expect(contents.endsWith("\n")).toBe(true);
    const entries = await readdir(join(cwd, ".mountain"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    await expect(readSchedulesDocument(cwd)).resolves.toMatchObject({
      schemaVersion: 1,
      schedules: [{ id: "alpha" }, { id: "beta" }],
    });
  });

  it("rejects duplicate ids and missing removals with typed errors", async ({ task }) => {
    const cwd = await project(task.id);
    await appendScheduleDefinition(cwd, definition("alpha"));
    await expect(appendScheduleDefinition(cwd, definition("alpha"))).rejects.toMatchObject({
      name: "CliCommandError",
      code: "schedule_exists",
    });
    await expect(removeScheduleDefinition(cwd, "missing")).rejects.toMatchObject({
      code: "schedule_not_found",
    });
    const removed = await removeScheduleDefinition(cwd, "alpha");
    expect(removed.schedules).toEqual([]);
    await expect(removeScheduleDefinition(cwd, "alpha")).rejects.toBeInstanceOf(CliCommandError);
  });

  it("removes one definition and preserves the rest", async ({ task }) => {
    const cwd = await project(task.id);
    await writeSchedulesDocument(cwd, {
      schemaVersion: 1,
      schedules: [definition("alpha"), definition("beta"), definition("gamma")],
    });
    const next = await removeScheduleDefinition(cwd, "beta");
    expect(next.schedules.map((entry) => entry.id)).toEqual(["alpha", "gamma"]);
    const persisted = await readSchedulesDocument(cwd);
    expect(persisted?.schedules.map((entry) => entry.id)).toEqual(["alpha", "gamma"]);
  });

  it("fails closed on malformed JSON and unsupported versions", async ({ task }) => {
    const cwd = await project(task.id);
    await mkdir(join(cwd, ".mountain"), { recursive: true });
    await writeFile(schedulesFilePath(cwd), "{not json", "utf8");
    await expect(readSchedulesDocument(cwd)).rejects.toMatchObject({ code: "schedules_invalid" });
    await writeFile(
      schedulesFilePath(cwd),
      JSON.stringify({ schemaVersion: 2, schedules: [] }),
      "utf8",
    );
    await expect(readSchedulesDocument(cwd)).rejects.toMatchObject({
      code: "schedules_unsupported_version",
    });
  });
});
