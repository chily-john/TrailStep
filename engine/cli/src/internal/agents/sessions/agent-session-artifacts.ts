import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";

import {
  type AgentSessionArtifacts,
  type AgentSessionRecord,
  trailstepSessionDir,
  trailstepSessionLaunchPromptPath,
  trailstepSessionRecordPath,
  trailstepSessionsDir,
  writeAgentSessionRecordArtifact,
} from "@trailstep/core";

import { isNodeError } from "../../project/config/config.js";

export type { AgentSessionArtifacts, AgentSessionRecord } from "@trailstep/core";

export async function createAgentSessionArtifacts(options: {
  readonly cwd: string;
  readonly now?: () => Date;
  readonly randomSuffix?: () => string;
}): Promise<AgentSessionArtifacts> {
  const createdAt = options.now?.() ?? new Date();
  const timestamp = formatSessionTimestamp(createdAt);
  const sessionsRoot = trailstepSessionsDir(options.cwd);
  await mkdir(sessionsRoot, { recursive: true });

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const suffix = options.randomSuffix?.() ?? randomBytes(3).toString("hex");
    const id = `session-${timestamp}-${suffix}`;
    const dir = trailstepSessionDir(options.cwd, id);

    try {
      await mkdir(dir, { recursive: false });
      return {
        id,
        dir,
        sessionJsonPath: trailstepSessionRecordPath(options.cwd, id),
        launchPromptPath: trailstepSessionLaunchPromptPath(options.cwd, id),
      };
    } catch (error) {
      if (isNodeError(error) && error.code === "EEXIST") {
        continue;
      }
      throw error;
    }
  }

  throw new Error(
    "Unable to allocate a unique TrailStep agent session directory after 10 attempts.",
  );
}

export async function writeAgentSessionRecord(record: AgentSessionRecord): Promise<void> {
  await writeAgentSessionRecordArtifact(record.paths.sessionJson, record);
}

export async function writeAgentSessionLaunchPrompt(options: {
  readonly path: string;
  readonly prompt: string;
}): Promise<void> {
  await writeFile(options.path, options.prompt, "utf8");
}

function formatSessionTimestamp(date: Date): string {
  const compact = date
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "");
  return `${compact.slice(0, 8)}-${compact.slice(9)}`;
}
