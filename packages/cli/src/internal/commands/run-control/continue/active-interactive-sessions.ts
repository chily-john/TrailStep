import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, relative } from "node:path";

import { isReservedRunsRootEntry, readInteractiveSessionProtocol } from "@trailstep/core";

export interface ActiveInteractiveSessionSummary {
  readonly interactiveFile: string;
  readonly label: string;
}

type InteractiveSessionRecord = Record<string, unknown>;

export async function findActiveInteractiveSessions(
  runsRoot: string,
): Promise<readonly ActiveInteractiveSessionSummary[]> {
  const files = await findInteractiveFiles(runsRoot, { runsRoot: true });
  const sessions: ActiveInteractiveSessionSummary[] = [];

  for (const interactiveFile of files) {
    const protocol = await readInteractiveProtocol(interactiveFile);
    if (protocol?.status !== "active") {
      continue;
    }

    sessions.push({
      interactiveFile,
      label: formatSessionLabel(runsRoot, interactiveFile, protocol),
    });
  }

  return sessions.sort((left, right) => left.label.localeCompare(right.label));
}

async function findInteractiveFiles(
  dir: string,
  options: { readonly runsRoot: boolean } = { runsRoot: false },
): Promise<readonly string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const files: string[] = [];
  for (const entry of entries) {
    if (options.runsRoot && isReservedRunsRootEntry(entry.name)) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findInteractiveFiles(path)));
    } else if (entry.isFile() && entry.name === "interactive.json") {
      files.push(path);
    }
  }
  return files;
}

async function readInteractiveProtocol(
  path: string,
): Promise<InteractiveSessionRecord | undefined> {
  const read = await readInteractiveSessionProtocol(path);
  return read.status === "ok" ? read.protocol : undefined;
}

function formatSessionLabel(
  runsRoot: string,
  interactiveFile: string,
  protocol: InteractiveSessionRecord,
): string {
  const runId =
    typeof protocol.runDir === "string"
      ? basename(protocol.runDir)
      : inferRunId(runsRoot, interactiveFile);
  const stepId = typeof protocol.stepId === "string" ? protocol.stepId : "unknown";
  const artifactStepId =
    typeof protocol.artifactStepId === "string" ? protocol.artifactStepId : "unknown";
  const outputMode = typeof protocol.outputMode === "string" ? protocol.outputMode : "unknown";
  return `run ${runId} | step ${stepId} | artifact ${artifactStepId} | mode ${outputMode}`;
}

function inferRunId(runsRoot: string, interactiveFile: string): string {
  const parts = relative(runsRoot, interactiveFile).split(/[\\/]/u);
  return parts[0] ?? "unknown";
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
