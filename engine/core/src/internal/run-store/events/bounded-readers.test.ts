import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import {
  readBoundedTextFile,
  readRunEventsBounded,
  scanRunEventsBounded,
} from "./bounded-readers.js";

async function tempEventsFile(lines: readonly string[]): Promise<{
  readonly dir: string;
  readonly eventsFile: string;
  readonly text: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), "trailstep-bounded-reader-"));
  const eventsFile = join(dir, "events.jsonl");
  const text = lines.join("\n");
  await writeFile(eventsFile, `${text}\n`, "utf8");
  return { dir, eventsFile, text };
}

function event(index: number, payload: Record<string, unknown> = {}): Event {
  return {
    id: `evt_${index}`,
    runId: "run-1",
    workflowId: "workflow-1",
    type: "step.progress",
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload,
  };
}

describe("bounded event readers", () => {
  it("stats first and stops at the byte budget instead of reading the whole trail", async () => {
    const lines = Array.from({ length: 100 }, (_, index) =>
      JSON.stringify(event(index, { body: "x".repeat(1024) })),
    );
    const { eventsFile, text } = await tempEventsFile(lines);

    const scan = await scanRunEventsBounded({
      eventsFile,
      maxBytes: 2048,
      maxLineBytes: 4096,
      maxEvents: 1000,
    });

    expect(scan.fileSize).toBe(Buffer.byteLength(`${text}\n`, "utf8"));
    expect(scan.fileSize).toBeGreaterThan(2048);
    expect(scan.bytesRead).toBe(2048);
    expect(scan.complete).toBe(false);
    expect(scan.coverage).toBe("partial");
    expect(scan.nextOffset).toBeLessThan(scan.fileSize);
    expect(scan.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
  });

  it("streams a line that spans multiple underlying chunks", async () => {
    const large = "y".repeat(100 * 1024);
    const { eventsFile, text } = await tempEventsFile([
      JSON.stringify(event(1, { body: large })),
      JSON.stringify(event(2)),
    ]);

    const scan = await readRunEventsBounded({
      eventsFile,
      maxBytes: Buffer.byteLength(`${text}\n`, "utf8") + 1,
      maxLineBytes: 200 * 1024,
      maxEvents: 100,
    });

    expect(scan.complete).toBe(true);
    expect(scan.coverage).toBe("complete");
    expect(scan.events.map((entry) => entry.id)).toEqual(["evt_1", "evt_2"]);
  });

  it("retains only matching events so listing memory stays flat", async () => {
    const lines = Array.from({ length: 1000 }, (_, index) => JSON.stringify(event(index)));
    const { eventsFile, text } = await tempEventsFile(lines);

    const scan = await scanRunEventsBounded({
      eventsFile,
      maxBytes: Buffer.byteLength(`${text}\n`, "utf8"),
      maxLineBytes: 4096,
      maxEvents: 2000,
      retain: (entry) => entry.id === "evt_999",
    });

    expect(scan.complete).toBe(true);
    expect(scan.scannedEvents).toBe(1000);
    expect(scan.events.map((entry) => entry.id)).toEqual(["evt_999"]);
    expect(scan.lastEvent?.id).toBe("evt_999");
  });

  it("reports malformed and non-event lines without throwing", async () => {
    const { eventsFile } = await tempEventsFile([
      JSON.stringify(event(1)),
      "{not-json}",
      JSON.stringify({ hello: "world" }),
      JSON.stringify(event(2)),
    ]);

    const scan = await readRunEventsBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      maxLineBytes: 4096,
      maxEvents: 100,
    });

    expect(scan.events.map((entry) => entry.id)).toEqual(["evt_1", "evt_2"]);
    expect(scan.malformedLines).toBe(2);
    expect(scan.diagnostics.map((diagnostic) => diagnostic.code)).toContain("malformed-record");
    expect(scan.coverage).toBe("partial");
  });

  it("reports a typed budget diagnostic for an aborted signal and an exhausted deadline", async () => {
    const { eventsFile } = await tempEventsFile([JSON.stringify(event(1))]);

    const aborted = await scanRunEventsBounded({
      eventsFile,
      maxBytes: 1024,
      maxLineBytes: 1024,
      maxEvents: 10,
      signal: AbortSignal.abort(),
    });
    expect(aborted.complete).toBe(false);
    expect(aborted.coverage).toBe("partial");
    expect(aborted.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["budget-exceeded"]);

    const expired = await scanRunEventsBounded({
      eventsFile,
      maxBytes: 1024,
      maxLineBytes: 1024,
      maxEvents: 10,
      deadlineMs: 0,
    });
    expect(expired.complete).toBe(false);
    expect(expired.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
  });

  it("accepts unknown and legacy event lines without a membership or payload registry (D5 leniency)", async () => {
    const legacyLine = JSON.stringify({
      id: "evt_legacy",
      type: "legacy.runAnnotation",
      timestamp: "2026-01-01T00:00:00.000Z",
      payload: { legacyField: true },
    });
    const { eventsFile } = await tempEventsFile([legacyLine, JSON.stringify(event(1))]);

    const scan = await readRunEventsBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      maxLineBytes: 4096,
      maxEvents: 100,
    });

    expect(scan.complete).toBe(true);
    expect(scan.coverage).toBe("complete");
    expect(scan.malformedLines).toBe(0);
    expect(scan.diagnostics).toEqual([]);
    expect(scan.events.map((entry) => entry.id)).toEqual(["evt_legacy", "evt_1"]);
    expect(scan.events[0]?.type).toBe("legacy.runAnnotation");
  });

  it("aborts a single line that exceeds the line budget instead of buffering it", async () => {
    const { eventsFile } = await tempEventsFile([
      JSON.stringify(event(1, { body: "z".repeat(20 * 1024) })),
    ]);

    const scan = await scanRunEventsBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      maxLineBytes: 4 * 1024,
      maxEvents: 10,
    });

    expect(scan.complete).toBe(false);
    expect(scan.scannedEvents).toBe(0);
    expect(scan.diagnostics.map((diagnostic) => diagnostic.code)).toContain("budget-exceeded");
  });

  const POSIX = process.platform !== "win32";

  it.skipIf(!POSIX)(
    "fails closed on a direct final-component symlink instead of following it",
    async () => {
      const { dir } = await tempEventsFile([]);
      const target = join(dir, "secret-target.jsonl");
      const link = join(dir, "link.jsonl");
      const canary = "CANARY-DIRECT-SYMLINK-TARGET";
      await writeFile(target, `${JSON.stringify(event(1, { message: canary }))}\n`, "utf8");
      await symlink(target, link);

      const read = await readBoundedTextFile(link, { maxBytes: 64 * 1024 });
      expect(read.status).toBe("unreadable");
      expect(read.text).toBe("");
      expect(read.bytesRead).toBe(0);
      expect(JSON.stringify(read)).not.toContain(canary);

      const scan = await scanRunEventsBounded({
        eventsFile: link,
        maxBytes: 64 * 1024,
        maxLineBytes: 4096,
        maxEvents: 100,
      });
      expect(scan.status).toBe("unreadable");
      expect(scan.events).toEqual([]);
      expect(scan.bytesRead).toBe(0);
      expect(scan.diagnostics).toEqual([
        { code: "unreadable-source", message: "The run event trail could not be read." },
      ]);
      expect(JSON.stringify(scan)).not.toContain(canary);
    },
  );

  it("distinguishes a missing path from a failed open", async () => {
    const { dir } = await tempEventsFile([JSON.stringify(event(1))]);
    const missing = join(dir, "missing.jsonl");
    const read = await readBoundedTextFile(missing, { maxBytes: 1024 });
    expect(read).toMatchObject({ status: "missing", text: "", bytesRead: 0, fileSize: 0 });
    const scan = await readRunEventsBounded({
      eventsFile: missing,
      maxBytes: 1024,
      maxLineBytes: 1024,
      maxEvents: 10,
    });
    expect(scan.status).toBe("missing");
    expect(scan.diagnostics).toEqual([
      { code: "missing-source", message: "The run event trail does not exist." },
    ]);
  });

  it.skipIf(!POSIX)("reports ELOOP as unreadable rather than missing", async () => {
    const { dir } = await tempEventsFile([JSON.stringify(event(1))]);
    const loop = join(dir, "loop.jsonl");
    await symlink("loop.jsonl", loop);
    const read = await readBoundedTextFile(loop, { maxBytes: 1024 });
    expect(read.status).toBe("unreadable");
    const scan = await readRunEventsBounded({
      eventsFile: loop,
      maxBytes: 1024,
      maxLineBytes: 1024,
      maxEvents: 10,
    });
    expect(scan.status).toBe("unreadable");
    expect(scan.diagnostics).toEqual([
      { code: "unreadable-source", message: "The run event trail could not be read." },
    ]);
  });

  it("preserves zero-length, zero-budget, truncation, and abort semantics", async () => {
    const { dir } = await tempEventsFile([]);
    const zero = join(dir, "zero.txt");
    await writeFile(zero, "", "utf8");

    const zeroRead = await readBoundedTextFile(zero, { maxBytes: 64 });
    expect(zeroRead).toEqual({
      status: "ok",
      text: "",
      bytesRead: 0,
      fileSize: 0,
      truncated: false,
      aborted: false,
    });
    const zeroScan = await scanRunEventsBounded({
      eventsFile: zero,
      maxBytes: 64,
      maxLineBytes: 64,
      maxEvents: 10,
    });
    expect(zeroScan.status).toBe("ok");
    expect(zeroScan.complete).toBe(true);
    expect(zeroScan.coverage).toBe("complete");
    expect(zeroScan.events).toEqual([]);
    expect(zeroScan.diagnostics).toEqual([]);

    const content = join(dir, "content.txt");
    await writeFile(content, "hello world", "utf8");
    expect(await readBoundedTextFile(content, { maxBytes: 0 })).toEqual({
      status: "ok",
      text: "",
      bytesRead: 0,
      fileSize: 11,
      truncated: true,
      aborted: false,
    });
    const zeroBudgetScan = await scanRunEventsBounded({
      eventsFile: content,
      maxBytes: 0,
      maxLineBytes: 64,
      maxEvents: 10,
    });
    expect(zeroBudgetScan.status).toBe("ok");
    expect(zeroBudgetScan.complete).toBe(false);
    expect(zeroBudgetScan.coverage).toBe("partial");
    expect(zeroBudgetScan.bytesRead).toBe(0);
    expect(zeroBudgetScan.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "budget-exceeded",
    ]);

    const truncated = await readBoundedTextFile(content, { maxBytes: 4 });
    expect(truncated).toEqual({
      status: "ok",
      text: "hell",
      bytesRead: 4,
      fileSize: 11,
      truncated: true,
      aborted: false,
    });

    const aborted = await readBoundedTextFile(content, {
      maxBytes: 64,
      signal: AbortSignal.abort(),
    });
    expect(aborted).toEqual({
      status: "ok",
      text: "",
      bytesRead: 0,
      fileSize: 11,
      truncated: true,
      aborted: true,
    });
  });
});
