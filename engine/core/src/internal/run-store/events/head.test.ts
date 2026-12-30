import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import { readFirstEventBounded } from "./head.js";

function event(index: number, type: Event["type"], payload: Record<string, unknown> = {}): Event {
  return {
    id: `evt_${index}`,
    runId: "run-head",
    workflowId: "workflow-head",
    type,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    schemaVersion: "v0",
    payload,
  };
}

async function writeTrail(contents: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "trailstep-head-"));
  const eventsFile = join(dir, "events.jsonl");
  await writeFile(eventsFile, contents, "utf8");
  return eventsFile;
}

describe("readFirstEventBounded", () => {
  it("reads only the first event line and ignores later events", async () => {
    const eventsFile = await writeTrail(
      `${[event(0, "workflow.started"), event(1, "workflow.completed", { output: {} })]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );

    const read = await readFirstEventBounded({ eventsFile, maxBytes: 64 * 1024 });

    expect(read.status).toBe("ok");
    expect(read.complete).toBe(true);
    expect(read.event?.id).toBe("evt_0");
    expect(read.event?.type).toBe("workflow.started");
    expect(read.bytesRead).toBeGreaterThan(0);
  });

  it("parses a sole event line without a trailing newline", async () => {
    const eventsFile = await writeTrail(JSON.stringify(event(0, "workflow.started")));

    const read = await readFirstEventBounded({ eventsFile, maxBytes: 64 * 1024 });

    expect(read.status).toBe("ok");
    expect(read.event?.type).toBe("workflow.started");
  });

  it("returns missing for a missing file and no event for an empty file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-head-missing-"));
    const missing = await readFirstEventBounded({
      eventsFile: join(dir, "events.jsonl"),
      maxBytes: 64 * 1024,
    });
    expect(missing.status).toBe("missing");
    expect(missing.event).toBeUndefined();

    const empty = await readFirstEventBounded({
      eventsFile: await writeTrail(""),
      maxBytes: 64 * 1024,
    });
    expect(empty.status).toBe("ok");
    expect(empty.event).toBeUndefined();
  });

  it("returns no event when the first line exceeds the byte budget, never scanning onward", async () => {
    const eventsFile = await writeTrail(
      `${JSON.stringify(event(0, "workflow.started", { padding: "x".repeat(2000) }))}\n${JSON.stringify(event(1, "workflow.completed", { output: {} }))}\n`,
    );

    const read = await readFirstEventBounded({ eventsFile, maxBytes: 512 });

    expect(read.status).toBe("ok");
    expect(read.complete).toBe(false);
    expect(read.event).toBeUndefined();
    expect(read.bytesRead).toBeLessThanOrEqual(512);
  });

  it("returns no event when the first line is malformed even if a later line is valid", async () => {
    const eventsFile = await writeTrail(
      `{not json\n${JSON.stringify(event(1, "workflow.started"))}\n`,
    );

    const read = await readFirstEventBounded({ eventsFile, maxBytes: 64 * 1024 });

    expect(read.status).toBe("ok");
    expect(read.event).toBeUndefined();
  });

  it("returns no event when aborted before reading", async () => {
    const eventsFile = await writeTrail(`${JSON.stringify(event(0, "workflow.started"))}\n`);

    const read = await readFirstEventBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      signal: AbortSignal.abort(),
    });

    expect(read.event).toBeUndefined();
  });
});
