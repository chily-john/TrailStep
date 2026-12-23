import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import { createRunDirectory } from "./create-run-directory.js";
import { appendEvent, readRunEvents, readRunEventsSince } from "./event-log.js";

describe("run event log", () => {
  it("appendEvent appends newline-delimited events without rewriting previous lines", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "event-run" });

    await appendEvent(runDir, {
      id: "event-1",
      runId: "event-run",
      workflowId: "append-workflow",
      type: "workflow.started",
      timestamp: "2026-01-01T00:00:00.000Z",
      schemaVersion: "v0",
      payload: { input: { value: 1 } },
    });
    await appendEvent(runDir, {
      id: "event-2",
      runId: "event-run",
      workflowId: "append-workflow",
      type: "workflow.completed",
      timestamp: "2026-01-01T00:00:01.000Z",
      schemaVersion: "v0",
      payload: { output: { value: 2 } },
    });

    const lines = (await readFile(join(runDir, "events.jsonl"), "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line) as { readonly id: string })).toEqual([
      expect.objectContaining({ id: "event-1" }),
      expect.objectContaining({ id: "event-2" }),
    ]);
  });

  it("readRunEvents ignores one unparseable trailing line", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "partial-run" });

    await appendEvent(runDir, {
      id: "event-1",
      runId: "partial-run",
      workflowId: "partial-workflow",
      type: "workflow.started",
      timestamp: "2026-01-01T00:00:00.000Z",
      schemaVersion: "v0",
      payload: { input: { value: 1 } },
    });
    await writeFile(
      join(runDir, "events.jsonl"),
      '{"id":"event-1","runId":"partial-run","workflowId":"partial-workflow","type":"workflow.started","timestamp":"2026-01-01T00:00:00.000Z","schemaVersion":"v0","payload":{"input":{"value":1}}}\n{"partial"',
      "utf8",
    );

    await expect(readRunEvents(runDir)).resolves.toEqual([
      expect.objectContaining({ id: "event-1", type: "workflow.started" }),
    ]);
  });

  it("separates a torn trailing line before appending the next event", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "torn-tail-run" });
    const first = makeEvent("workflow.started");
    const second = { ...makeEvent("step.started"), id: "evt_after_torn" };
    await writeFile(join(runDir, "events.jsonl"), `${JSON.stringify(first)}\n{"id":"torn"`, "utf8");

    await appendEvent(runDir, second);

    const raw = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(raw).toBe(`${JSON.stringify(first)}\n{"id":"torn"\n${JSON.stringify(second)}\n`);
    const events = await readRunEvents(runDir);
    expect(events.map((event) => event.id)).toEqual([first.id, second.id]);
  });

  it("separates a complete but unterminated trailing event before appending", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "unterminated-run" });
    const first = makeEvent("workflow.started");
    const second = { ...makeEvent("workflow.completed"), id: "evt_after_unterminated" };
    await writeFile(join(runDir, "events.jsonl"), JSON.stringify(first), "utf8");

    await appendEvent(runDir, second);

    const events = await readRunEvents(runDir);
    expect(events.map((event) => event.id)).toEqual([first.id, second.id]);
  });

  it("readRunEvents skips a torn middle line and returns the rest", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "torn-middle-run" });
    const first = makeEvent("workflow.started");
    const second = makeEvent("step.started");
    const third = makeEvent("workflow.completed");
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(first)}\n{"id":"e2","type":"step.sta\n${JSON.stringify(second)}\n${JSON.stringify(third)}\n`,
      "utf8",
    );

    const reported: string[] = [];
    const events = await readRunEvents(runDir, {
      report: (message) => reported.push(message),
    });

    expect(events.map((event) => event.id)).toEqual([first.id, second.id, third.id]);
    expect(reported).toHaveLength(1);
    expect(reported.join("\n")).toContain("line 2");
  });

  it("readRunEvents skips a line that parses as JSON but is not event-shaped", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "non-event-line-run" });
    const first = makeEvent("workflow.started");
    const second = makeEvent("workflow.completed");
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(first)}\n{"hello":"world"}\n${JSON.stringify(second)}\n`,
      "utf8",
    );

    const reported: string[] = [];
    const events = await readRunEvents(runDir, {
      report: (message) => reported.push(message),
    });

    expect(events.map((event) => event.id)).toEqual([first.id, second.id]);
    expect(reported.join("\n")).toContain("Unexpected event shape");
  });

  it("readRunEvents still throws resume_target_not_found when the trail is missing", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const missingRunDir = join(cwd, "missing-run");

    await expect(readRunEvents(missingRunDir)).rejects.toMatchObject({
      failure: {
        code: "resume_target_not_found",
        details: { runDir: missingRunDir, causeCode: "ENOENT" },
      },
    });
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symlinked events.jsonl that escapes the run directory",
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
      const { runDir } = await createRunDirectory({ cwd, runName: "symlink-events-run" });
      const outside = join(cwd, "outside-events.jsonl");
      await writeFile(
        outside,
        `${JSON.stringify({ ...makeEvent("workflow.started"), payload: { marker: "OUTSIDE" } })}\n`,
        "utf8",
      );
      const eventsPath = join(runDir, "events.jsonl");
      await rm(eventsPath, { force: true });
      await symlink(outside, eventsPath, "file");

      await expect(readRunEvents(runDir)).rejects.toMatchObject({
        failure: { code: "run_name_reserved" },
      });
      await expect(readRunEventsSince(eventsPath, 0)).rejects.toMatchObject({
        failure: { code: "run_name_reserved" },
      });
    },
  );

  it("accepts unknown and legacy event lines without rejecting them (D5 leniency)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "legacy-event-run" });
    const legacyLine = JSON.stringify({
      id: "evt_legacy",
      type: "legacy.runAnnotation",
      timestamp: "2026-01-01T00:00:00.000Z",
      payload: { legacyField: true },
    });
    const known = makeEvent("step.started");
    const eventsFile = join(runDir, "events.jsonl");
    await writeFile(eventsFile, `${legacyLine}\n${JSON.stringify(known)}\n`, "utf8");

    const reports: string[] = [];
    const all = await readRunEvents(runDir, { report: (message) => reports.push(message) });
    expect(all.map((entry) => entry.id)).toEqual(["evt_legacy", known.id]);
    expect(all[0]?.type).toBe("legacy.runAnnotation");
    expect(reports).toEqual([]);

    const since = await readRunEventsSince(eventsFile, 0);
    expect(since.entries.map((entry) => entry.event.id)).toEqual(["evt_legacy", known.id]);
    expect(since.entries[0]?.event.type).toBe("legacy.runAnnotation");
  });

  it("readRunEvents works with no options argument", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "no-options-run" });
    const event = makeEvent("workflow.started");
    await appendEvent(runDir, event);

    await expect(readRunEvents(runDir)).resolves.toEqual([event]);
  });

  it("serializes concurrent appendEvent calls into a fully parseable trail", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const { runDir } = await createRunDirectory({ cwd, runName: "concurrent-append-run" });
    const events = Array.from({ length: 50 }, (_, index) => ({
      ...makeEvent("step.progress"),
      id: `evt_concurrent_${index}`,
      payload: { big: "x".repeat(100_000) },
    }));

    await Promise.all(events.map((event) => appendEvent(runDir, event)));

    const trail = await readFile(join(runDir, "events.jsonl"), "utf8");
    expect(trail.split("\n").filter((line) => line.length > 0)).toHaveLength(50);

    const readBack = await readRunEvents(runDir);
    expect(readBack.map((event) => event.id)).toEqual(events.map((event) => event.id));
  });

  it("readRunEventsSince returns complete event lines and advances the cursor", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const eventsFile = join(cwd, "events.jsonl");
    const firstEvent = makeEvent("workflow.started");
    const secondEvent = makeEvent("step.started");
    const expectedContents = `${JSON.stringify(firstEvent)}\n${JSON.stringify(secondEvent)}\n`;
    await writeFile(eventsFile, expectedContents, "utf8");

    const first = await readRunEventsSince(eventsFile, 0);
    expect(first.entries.map((entry) => entry.event.type)).toEqual([
      "workflow.started",
      "step.started",
    ]);
    expect(first.offset).toBe(Buffer.byteLength(expectedContents, "utf8"));

    const second = await readRunEventsSince(eventsFile, first.offset);
    expect(second.entries).toEqual([]);
    expect(second.offset).toBe(first.offset);
  });

  it("readRunEventsSince short-circuits when the trail has not grown", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const eventsFile = join(cwd, "events.jsonl");
    const contents = `${JSON.stringify(makeEvent("workflow.started"))}\n`;
    await writeFile(eventsFile, contents, "utf8");

    const size = Buffer.byteLength(contents, "utf8");
    const read = await readRunEventsSince(eventsFile, size);

    // No new bytes: nothing to parse and no full-file text, which is the
    // observable contract that keeps a 50 ms long-poll off the whole trail.
    expect(read.entries).toEqual([]);
    expect(read.offset).toBe(size);
    expect(read.text).toBe("");
  });

  it("readRunEventsSince restarts from 0 when the cursor is past the file size", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const eventsFile = join(cwd, "events.jsonl");
    const contents = `${JSON.stringify(makeEvent("workflow.started"))}\n`;
    await writeFile(eventsFile, contents, "utf8");

    const read = await readRunEventsSince(eventsFile, 10_000);

    expect(read.entries.map((entry) => entry.event.type)).toEqual(["workflow.started"]);
    expect(read.offset).toBe(Buffer.byteLength(contents, "utf8"));
  });

  it("readRunEventsSince leaves a partial trailing line for the next read", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const eventsFile = join(cwd, "events.jsonl");
    const firstEvent = makeEvent("workflow.started");
    await writeFile(eventsFile, `${JSON.stringify(firstEvent)}\n{"partial"`, "utf8");

    const read = await readRunEventsSince(eventsFile, 0);
    expect(read.entries.map((entry) => entry.event.type)).toEqual(["workflow.started"]);
    expect(read.offset).toBe(Buffer.byteLength(`${JSON.stringify(firstEvent)}\n`, "utf8"));
  });

  it("uses one shared event-line guard and no local event-like copies", async () => {
    const coreSrc = fileURLToPath(new URL("../../..", import.meta.url));
    const files = (await productionTypeScriptFiles(coreSrc)).sort();
    const eventLikeDefinitions: string[] = [];
    const storageEventDefinitions: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      if (/\bfunction\s+isEventLike\s*\(/u.test(source)) {
        eventLikeDefinitions.push(toPosixPath(relative(coreSrc, file)));
      }
      if (/\bfunction\s+isStorageEvent\s*\(/u.test(source)) {
        storageEventDefinitions.push(toPosixPath(relative(coreSrc, file)));
      }
    }

    expect(eventLikeDefinitions).toEqual(["internal/run-store/event-line.ts"]);
    expect(storageEventDefinitions).toEqual([]);

    const sharedGuard = await readFile(
      join(coreSrc, "internal", "run-store", "event-line.ts"),
      "utf8",
    );
    expect(sharedGuard).toContain("export function parseEventLine");

    const readers = [
      "internal/run-store/artifacts/event-log.ts",
      "internal/run-store/events/bounded-readers.ts",
      "internal/run-store/events/tail.ts",
      "internal/run-store/lifecycle/storage/eligibility.ts",
    ];
    for (const reader of readers) {
      const source = await readFile(join(coreSrc, reader), "utf8");
      const expectedImport = reader.includes("/lifecycle/storage/")
        ? 'from "../../run-store.js"'
        : 'from "../run-store.js"';
      expect(source, reader).toContain(expectedImport);
      expect(source, reader).toContain("parseEventLine");
      expect(source, reader).not.toMatch(/\bfunction\s+isEventLike\s*\(/u);
    }
  });

  it("readRunEventsSince reports and skips malformed or non-event lines", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-run-storage-"));
    const eventsFile = join(cwd, "events.jsonl");
    await writeFile(
      eventsFile,
      `${JSON.stringify(makeEvent("workflow.started"))}\n${JSON.stringify({ hello: "world" })}\n{not json}\n${JSON.stringify(makeEvent("step.started"))}\n`,
      "utf8",
    );

    const errors: string[] = [];
    const read = await readRunEventsSince(eventsFile, 0, {
      report: (message) => errors.push(message),
    });

    expect(read.entries.map((entry) => entry.event.type)).toEqual([
      "workflow.started",
      "step.started",
    ]);
    expect(errors.join("\n")).toContain("Unexpected event shape");
    expect(errors.join("\n")).toContain("Unable to parse event JSONL");
  });
});

async function productionTypeScriptFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await productionTypeScriptFiles(path)));
      continue;
    }
    if (
      entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test-support.ts")
    ) {
      files.push(path);
    }
  }
  return files;
}

function toPosixPath(value: string): string {
  return value.split(sep).join("/");
}

function makeEvent(type: Event["type"]): Event {
  return {
    id: `evt_${type}`,
    runId: "run-storage-test",
    workflowId: "workflow-storage-test",
    type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: {},
  };
}
