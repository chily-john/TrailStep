/**
 * Test-only fixtures for the evidence flow suites. This module is not part of
 * the read path: it writes synthetic hot runs and archive manifests so the
 * read-only query flows have something to observe.
 */
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import type { Event } from "../../src/contracts/events/events.types.js";
import type { EvidenceSourceRef } from "../../src/contracts/evidence/evidence.js";

export const project = { kind: "explicit", key: "test/project" } as const;
let eventCounter = 0;

export function event(
  type: Event["type"],
  overrides: {
    readonly id?: string;
    readonly stepId?: string;
    readonly workflowId?: string;
    readonly timestamp?: string;
    readonly payload?: Record<string, unknown>;
  } = {},
): Event {
  eventCounter += 1;
  return {
    id: overrides.id ?? `evt_${eventCounter}_${type}`,
    runId: "run-1",
    workflowId: overrides.workflowId ?? "workflow-1",
    ...(overrides.stepId === undefined ? {} : { stepId: overrides.stepId }),
    type,
    timestamp: overrides.timestamp ?? "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: overrides.payload ?? {},
  };
}

export async function makeRunsRoot(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "trailstep-evidence-query-"));
}

export async function writeRun(
  runsRoot: string,
  runId: string,
  events: readonly Event[],
  options: {
    readonly track?: Record<string, unknown>;
    readonly artifacts?: Record<string, string>;
  } = {},
): Promise<string> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    events.length === 0 ? "" : `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    "utf8",
  );
  if (options.track !== undefined) {
    await writeFile(join(runDir, "track.json"), `${JSON.stringify(options.track)}\n`, "utf8");
  }
  for (const [artifactPath, content] of Object.entries(options.artifacts ?? {})) {
    const target = join(runDir, artifactPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return runDir;
}

export async function writeArchive(
  runsRoot: string,
  runId: string,
  manifest: Record<string, unknown>,
  payload: Buffer,
): Promise<{ readonly payloadPath: string; readonly manifestPath: string }> {
  const archiveDir = join(runsRoot, ".archive");
  await mkdir(archiveDir, { recursive: true });
  const payloadPath = join(archiveDir, `${runId}.tar.gz`);
  const manifestPath = join(archiveDir, `${runId}.manifest.json`);
  await writeFile(payloadPath, payload);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { payloadPath, manifestPath };
}

export async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const target = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(target);
      } else {
        files[relative(root, target)] = (await readFile(target)).toString("base64");
      }
    }
  }
  await visit(root);
  return files;
}

export function sourceRef(
  runId: string,
  selector: { artifactPath?: string; eventId?: string },
): EvidenceSourceRef {
  return {
    run: {
      project,
      runId,
      identityQuality: "explicit",
    },
    ...(selector.artifactPath === undefined
      ? { eventId: selector.eventId ?? "evt_missing" }
      : { artifactPath: selector.artifactPath }),
  };
}
