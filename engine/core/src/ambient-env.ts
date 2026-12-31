/**
 * The package boundary for the ambient process environment (M-6).
 *
 * Nothing under `internal/` reads `process.env`; the public entry points below
 * default the additive optional `env` seam here so in-process consumers keep
 * inheriting the ambient environment. The CLI passes its own environment
 * explicitly at the application boundary.
 */
import type {
  AgentHeartbeat,
  LaunchInteractiveAgentTargetOptions,
  LaunchInteractiveAgentTargetResult,
  Result,
  RunWorkflowOptions,
  StartAgentHeartbeatOptions,
} from "./api/execution.js";
import {
  launchInteractiveAgentTarget as launchInteractiveAgentTargetInternal,
  runWorkflow as runWorkflowInternal,
  startAgentHeartbeat as startAgentHeartbeatInternal,
} from "./api/execution.js";
import type { PlainObject } from "./api/json.js";
import type {
  CliCommandSpawnRequest,
  ResolveCliCommandForSpawnOptions,
  ResolvedCliCommandSpawnRequest,
} from "./api/providers.js";
import { resolveCliCommandForSpawn as resolveCliCommandForSpawnInternal } from "./api/providers.js";
import type {
  ManagedCommandRequest,
  ManagedCommandResult,
  ManagedProcessHandle,
} from "./contracts/process/process.types.js";
import {
  runManagedCommand as runManagedCommandInternal,
  startManagedProcess as startManagedProcessInternal,
} from "./internal/execution/agents/agent-process/agent-process.js";

type ProcessEnvironment = Readonly<Record<string, string | undefined>>;

/** Defaults the optional seam to the ambient environment, never overriding a caller's value. */
function withAmbientEnv<T extends { readonly env?: ProcessEnvironment }>(options: T): T {
  return options.env === undefined ? { ...options, env: process.env } : options;
}

export async function runWorkflow<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunWorkflowOptions<TInput, TOutput>,
): Promise<Result<TOutput>> {
  return await runWorkflowInternal(withAmbientEnv(options));
}

export function startAgentHeartbeat(options: StartAgentHeartbeatOptions): AgentHeartbeat {
  return startAgentHeartbeatInternal(withAmbientEnv(options));
}

export async function launchInteractiveAgentTarget(
  options: LaunchInteractiveAgentTargetOptions,
): Promise<LaunchInteractiveAgentTargetResult> {
  return await launchInteractiveAgentTargetInternal(withAmbientEnv(options));
}

/**
 * Resolves the optional environment overlay over the ambient environment. An
 * undefined overlay inherits natively; an explicit `undefined` value removes
 * an inherited variable.
 */
function overlayAmbientEnv(
  overlay: Readonly<Record<string, string | undefined>> | undefined,
): ProcessEnvironment | undefined {
  if (overlay === undefined) {
    return undefined;
  }
  const merged: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(overlay)) {
    if (value === undefined) {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

export async function runManagedCommand(
  request: ManagedCommandRequest,
): Promise<ManagedCommandResult> {
  const env = overlayAmbientEnv(request.env);
  return await runManagedCommandInternal(env === undefined ? request : { ...request, env });
}

export function startManagedProcess(request: ManagedCommandRequest): ManagedProcessHandle {
  const env = overlayAmbientEnv(request.env);
  return startManagedProcessInternal(env === undefined ? request : { ...request, env });
}

export async function resolveCliCommandForSpawn(
  request: CliCommandSpawnRequest,
  options: ResolveCliCommandForSpawnOptions = {},
): Promise<ResolvedCliCommandSpawnRequest> {
  return await resolveCliCommandForSpawnInternal(
    request.env === undefined ? { ...request, env: process.env } : request,
    options,
  );
}
