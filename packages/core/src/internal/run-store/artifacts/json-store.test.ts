import { mkdir, mkdtemp, open, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createRunDirectory } from "./create-run-directory.js";
import {
  atomicWriteJson,
  readJsonStateArtifact,
  readRunState,
  writeJsonStateArtifact,
  writeRunState,
} from "./json-store.js";

describe("run JSON store", () => {
  it("persists run state as state.json and reads it from a second helper call", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "state-run" });

    await expect(readRunState(runDir)).resolves.toEqual({});

    await writeRunState(runDir, { count: { value: 1 } });

    await expect(readRunState(runDir)).resolves.toEqual({ count: { value: 1 } });
    await expect(readFile(join(runDir, "state.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ count: { value: 1 } }, null, 2)}\n`,
    );
  });

  it("atomicWriteJson leaves no *.tmp file behind on success", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-core-atomic-"));
    const target = join(dir, "state.json");

    await atomicWriteJson(target, { hello: "world", nested: { n: 1 } });

    await expect(readFile(target, "utf8")).resolves.toBe(
      `${JSON.stringify({ hello: "world", nested: { n: 1 } }, null, 2)}\n`,
    );
    expect((await readdir(dir)).filter((file) => file.endsWith(".tmp"))).toEqual([]);
  });

  it("atomicWriteJson rejects and removes its tmp file when the rename cannot complete", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-core-atomic-"));
    const target = join(dir, "blocked.json");
    // Occupy the target with a directory so the final same-directory rename
    // must fail after the tmp file has already been written.
    await mkdir(target);

    await expect(atomicWriteJson(target, { a: 1 })).rejects.toBeInstanceOf(Error);

    expect((await readdir(dir)).filter((file) => file.includes(".tmp"))).toEqual([]);
  });

  it("writeJsonStateArtifact round-trips through readJsonStateArtifact without tmp residue", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-core-atomic-"));
    const target = join(dir, "state.json");
    const state = { count: { value: 3 }, flag: true, list: [1, "two"] };

    await writeJsonStateArtifact(target, state);

    await expect(readJsonStateArtifact(target)).resolves.toEqual(state);
    await expect(readJsonStateArtifact(join(dir, "missing.json"))).resolves.toEqual({});
    expect((await readdir(dir)).filter((file) => file.includes(".tmp"))).toEqual([]);
  });

  it("atomicWriteJson serializes concurrent writes to one target and leaves no tmp files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-core-atomic-"));
    const target = join(dir, "track.json");
    await atomicWriteJson(target, { writer: 0 });

    // Overlapping replace-renames of one target fail with EPERM on Windows;
    // the writes must be serialized so every caller succeeds and exactly one
    // complete document remains.
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => atomicWriteJson(target, { writer: index + 1 })),
    );

    await expect(readJsonStateArtifact(target)).resolves.toEqual({
      writer: expect.any(Number),
    });
    expect((await readdir(dir)).filter((file) => file.includes(".tmp"))).toEqual([]);
  });

  it("atomicWriteJson succeeds while a reader briefly holds the target open", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-core-atomic-open-"));
    const target = join(dir, "answer.json");
    await atomicWriteJson(target, { round: 0 });

    // On Windows a replace-rename fails with EPERM while any other handle has
    // the target open. The runtime's wait poller and the dashboard both read
    // the answer file while it is being written, so the write has to survive a
    // concurrent reader instead of failing the whole command.
    const handle = await open(target, "r");
    const write = atomicWriteJson(target, { round: 1 });
    // The reader releases the file once its read completes.
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    await handle.close();

    await expect(write).resolves.toBeUndefined();
    await expect(readJsonStateArtifact(target)).resolves.toEqual({ round: 1 });
    expect((await readdir(dir)).filter((file) => file.includes(".tmp"))).toEqual([]);
  });
});
