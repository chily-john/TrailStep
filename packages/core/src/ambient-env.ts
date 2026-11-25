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

export async function resolveCliCommandForSpawn(
  request: CliCommandSpawnRequest,
  options: ResolveCliCommandForSpawnOptions = {},
): Promise<ResolvedCliCommandSpawnRequest> {
  return await resolveCliCommandForSpawnInternal(
    request.env === undefined ? { ...request, env: process.env } : request,
    options,
  );
}
