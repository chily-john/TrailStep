import type { TrailStepAgentTarget, TrailStepConfig } from "@trailstep/core";

import { isOfficialProviderId } from "../../packages/providers/providers.js";

type AgentSessionResolutionKind =
  | "default-agent"
  | "configured-agent"
  | "built-in-provider"
  | "custom-provider";

export interface ResolvedAgentSessionTarget {
  readonly requestedName?: string;
  readonly resolutionKind: AgentSessionResolutionKind;
  readonly agentName?: string;
  readonly target: TrailStepAgentTarget;
  readonly providerName: string;
}

export class AgentSessionTargetResolutionError extends Error {
  readonly code:
    | "default-agent-missing"
    | "configured-agent-empty"
    | "target-not-openable"
    | "custom-provider-interactive-unsupported";

  constructor(
    message: string,
    code:
      | "default-agent-missing"
      | "configured-agent-empty"
      | "target-not-openable"
      | "custom-provider-interactive-unsupported",
  ) {
    super(message);
    this.code = code;
    this.name = "AgentSessionTargetResolutionError";
  }
}

export function resolveAgentSessionTarget(options: {
  readonly config: TrailStepConfig | undefined;
  readonly requestedName?: string;
}): ResolvedAgentSessionTarget {
  const { config, requestedName } = options;

  if (requestedName === undefined) {
    const target = config?.agents.default?.[0];
    if (!target) {
      throw new AgentSessionTargetResolutionError(
        "No default agent is configured. Run `trailstep init` or `trailstep agents` to configure agents.default before using `trailstep open`.",
        "default-agent-missing",
      );
    }

    return {
      resolutionKind: "default-agent",
      agentName: "default",
      target,
      providerName: target.provider,
    };
  }

  const configuredAgents = config?.agents;
  const configuredAgent =
    configuredAgents !== undefined && Object.hasOwn(configuredAgents, requestedName)
      ? configuredAgents[requestedName]
      : undefined;
  if (configuredAgent !== undefined) {
    const target = configuredAgent[0];
    if (!target) {
      throw new AgentSessionTargetResolutionError(
        `Configured agent '${requestedName}' has no targets. Add at least one target before using \`trailstep open ${requestedName}\`.`,
        "configured-agent-empty",
      );
    }

    // MVP assumption: explicit configured agent names win over provider shortcuts when both exist.
    return {
      requestedName,
      resolutionKind: "configured-agent",
      agentName: requestedName,
      target,
      providerName: target.provider,
    };
  }

  if (isOfficialProviderId(requestedName)) {
    return {
      requestedName,
      resolutionKind: "built-in-provider",
      target: { provider: requestedName },
      providerName: requestedName,
    };
  }

  const registeredProviders = config?.providers;
  const registeredProvider =
    registeredProviders !== undefined && Object.hasOwn(registeredProviders, requestedName)
      ? registeredProviders[requestedName]
      : undefined;
  if (registeredProvider !== undefined) {
    const interactive = registeredProvider.manifest.interactive;
    if (!interactive.supported || interactive.command === undefined) {
      const reason = interactive.reason === undefined ? "" : ` (${interactive.reason})`;
      throw new AgentSessionTargetResolutionError(
        `Provider '${requestedName}' is registered but is not openable because it does not support interactive sessions${reason}.`,
        "custom-provider-interactive-unsupported",
      );
    }

    return {
      requestedName,
      resolutionKind: "custom-provider",
      target: { provider: requestedName },
      providerName: requestedName,
    };
  }

  const customProviders = config?.customProviders;
  const customProvider =
    customProviders !== undefined && Object.hasOwn(customProviders, requestedName)
      ? customProviders[requestedName]
      : undefined;
  if (customProvider !== undefined) {
    if (!customProvider.interactiveArgs) {
      throw new AgentSessionTargetResolutionError(
        `Custom provider '${requestedName}' is not openable because customProviders.${requestedName}.interactiveArgs is not declared.`,
        "custom-provider-interactive-unsupported",
      );
    }

    return {
      requestedName,
      resolutionKind: "custom-provider",
      target: { provider: requestedName },
      providerName: requestedName,
    };
  }

  throw new AgentSessionTargetResolutionError(
    `No openable agent or provider named '${requestedName}' was found. Use a configured agent name, official provider name, or registered provider with interactive support.`,
    "target-not-openable",
  );
}
