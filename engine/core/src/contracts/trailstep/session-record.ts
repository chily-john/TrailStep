import { writeFile } from "node:fs/promises";

import { isPlainObject } from "../../json/json.js";
import type { TrailStepAgentTarget } from "../agents/agents.types.js";
import type { ManagedSessionPromptInjectionMode } from "../process/process.types.js";

/**
 * Shared TrailStep managed agent-session record shape, parser and serializer.
 *
 * The CLI session writer and the core storage lifecycle sweep both consume this
 * one definition; the on-disk `session.json` format is unchanged.
 */
export interface AgentSessionArtifacts {
  readonly id: string;
  readonly dir: string;
  readonly sessionJsonPath: string;
  readonly launchPromptPath: string;
}

export type AgentSessionStatus = "launching" | "completed" | "failed";

export interface AgentSessionRecord {
  readonly id: string;
  readonly createdAt: string;
  readonly requestedName: string | null;
  readonly resolvedTarget: TrailStepAgentTarget;
  readonly provider: string;
  readonly launch: {
    readonly backend: "built-in-provider" | "custom-provider";
    readonly mode: "inherited-stdio";
    readonly promptInjectionMode?: ManagedSessionPromptInjectionMode;
  };
  readonly paths: {
    readonly sessionJson: string;
    readonly launchPrompt: string;
  };
  readonly status: AgentSessionStatus;
  readonly exitCode?: number;
  readonly completedAt?: string;
  readonly failedAt?: string;
  readonly failure?: {
    readonly message: string;
    readonly code?: string;
  };
}

export type AgentSessionParseResult =
  | { readonly ok: true; readonly record: AgentSessionRecord }
  | { readonly ok: false; readonly reason: string };

const PROMPT_INJECTION_MODES: ReadonlySet<string> = new Set([
  "hidden-system-prompt-file",
  "visible-prompt-file",
  "visible-inline-prompt",
]);

export function parseAgentSessionRecord(value: unknown): AgentSessionParseResult {
  if (!isPlainObject(value)) {
    return { ok: false, reason: "session record is not a JSON object." };
  }
  if (typeof value.id !== "string" || value.id.length === 0) {
    return { ok: false, reason: "session record id must be a non-empty string." };
  }
  if (typeof value.createdAt !== "string") {
    return { ok: false, reason: "session record createdAt must be a string." };
  }
  if (value.requestedName !== null && typeof value.requestedName !== "string") {
    return { ok: false, reason: "session record requestedName must be a string or null." };
  }
  if (!isPlainObject(value.resolvedTarget) || typeof value.resolvedTarget.provider !== "string") {
    return { ok: false, reason: "session record resolvedTarget must name a provider." };
  }
  if (typeof value.provider !== "string" || value.provider.length === 0) {
    return { ok: false, reason: "session record provider must be a non-empty string." };
  }
  if (!isPlainObject(value.launch)) {
    return { ok: false, reason: "session record launch must be an object." };
  }
  const backend = value.launch.backend;
  if (backend !== "built-in-provider" && backend !== "custom-provider") {
    return { ok: false, reason: "session record launch backend is invalid." };
  }
  if (value.launch.mode !== "inherited-stdio") {
    return { ok: false, reason: "session record launch mode is invalid." };
  }
  const promptInjectionMode = value.launch.promptInjectionMode;
  if (
    promptInjectionMode !== undefined &&
    (typeof promptInjectionMode !== "string" || !PROMPT_INJECTION_MODES.has(promptInjectionMode))
  ) {
    return { ok: false, reason: "session record launch promptInjectionMode is invalid." };
  }
  if (!isPlainObject(value.paths)) {
    return { ok: false, reason: "session record paths must be an object." };
  }
  if (typeof value.paths.sessionJson !== "string" || typeof value.paths.launchPrompt !== "string") {
    return { ok: false, reason: "session record paths must name sessionJson and launchPrompt." };
  }
  if (value.status !== "launching" && value.status !== "completed" && value.status !== "failed") {
    return { ok: false, reason: "session record status is invalid." };
  }
  if (value.exitCode !== undefined && typeof value.exitCode !== "number") {
    return { ok: false, reason: "session record exitCode must be a number when present." };
  }
  if (value.completedAt !== undefined && typeof value.completedAt !== "string") {
    return { ok: false, reason: "session record completedAt must be a string when present." };
  }
  if (value.failedAt !== undefined && typeof value.failedAt !== "string") {
    return { ok: false, reason: "session record failedAt must be a string when present." };
  }
  let failure: AgentSessionRecord["failure"];
  if (value.failure !== undefined) {
    if (!isPlainObject(value.failure) || typeof value.failure.message !== "string") {
      return { ok: false, reason: "session record failure must carry a message string." };
    }
    if (value.failure.code !== undefined && typeof value.failure.code !== "string") {
      return { ok: false, reason: "session record failure code must be a string when present." };
    }
    failure = {
      message: value.failure.message,
      ...(typeof value.failure.code === "string" ? { code: value.failure.code } : {}),
    };
  }

  const resolvedTarget: TrailStepAgentTarget = {
    provider: value.resolvedTarget.provider,
    ...(typeof value.resolvedTarget.model === "string"
      ? { model: value.resolvedTarget.model }
      : {}),
    ...(typeof value.resolvedTarget.thinking === "string"
      ? { thinking: value.resolvedTarget.thinking as TrailStepAgentTarget["thinking"] }
      : {}),
    ...(Array.isArray(value.resolvedTarget.args) &&
    value.resolvedTarget.args.every((entry) => typeof entry === "string")
      ? { args: value.resolvedTarget.args as readonly string[] }
      : {}),
    ...(value.resolvedTarget.permissionMode === "bypass" ||
    value.resolvedTarget.permissionMode === "prompt"
      ? { permissionMode: value.resolvedTarget.permissionMode }
      : {}),
  };
  const record: AgentSessionRecord = {
    id: value.id,
    createdAt: value.createdAt,
    requestedName: value.requestedName,
    resolvedTarget,
    provider: value.provider,
    launch: {
      backend,
      mode: "inherited-stdio",
      ...(promptInjectionMode === undefined
        ? {}
        : { promptInjectionMode: promptInjectionMode as ManagedSessionPromptInjectionMode }),
    },
    paths: {
      sessionJson: value.paths.sessionJson,
      launchPrompt: value.paths.launchPrompt,
    },
    status: value.status,
    ...(value.exitCode === undefined ? {} : { exitCode: value.exitCode }),
    ...(value.completedAt === undefined ? {} : { completedAt: value.completedAt }),
    ...(value.failedAt === undefined ? {} : { failedAt: value.failedAt }),
    ...(failure === undefined ? {} : { failure }),
  };
  return { ok: true, record };
}

export function parseAgentSessionRecordText(text: string): AgentSessionParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "session record is not valid JSON." };
  }
  return parseAgentSessionRecord(parsed);
}

export function serializeAgentSessionRecord(record: AgentSessionRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

export async function writeAgentSessionRecordArtifact(
  filePath: string,
  record: AgentSessionRecord,
): Promise<void> {
  await writeFile(filePath, serializeAgentSessionRecord(record), "utf8");
}
