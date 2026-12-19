import type {
  ProviderHygieneArgs,
  ProviderHygieneDimensionDescriptor,
  ProviderHygienePlaceholder,
  ResolvedAgentExecutionConfig,
  TrailStepProviderHygieneCapability,
  TrailStepProviderHygieneManifest,
} from "../../../contracts/agents/agents.types.js";
import { hygieneCapabilityKey, PROVIDER_HYGIENE_DIMENSIONS } from "./hygiene-vocabulary.js";

/**
 * Maps a resolved execution block through a provider's hygiene capability
 * mapping into argv fragments for the `{{tools}}`, `{{skills}}`,
 * `{{mcpArgs}}`, `{{extensionsArgs}}`, and `{{contextFilesArgs}}` template
 * variables. Returns no args when either side is absent, which keeps
 * omitted `execution` (or a hygiene-less manifest) byte-for-byte identical
 * to previous provider invocations.
 *
 * Rules: an explicit tools allowlist renders `flag value`; `'*'` renders
 * nothing (already the provider default). Skills and extensions render
 * their suppression flag (`disableFlag ?? flag`) when the list is empty
 * and per-item `enableFlag`/`flag` entries when non-empty — the enable
 * spelling is only trusted when the capability also declares a distinct
 * `disableFlag` (otherwise a lone `flag` is the suppression flag); nothing
 * is rendered when the capability cannot express the request. `mcp: false`
 * and any non-`true` contextFiles value render their restriction flag.
 * Capabilities with `supported: false` render nothing; their `reason`
 * documents the gap.
 */
export function buildProviderHygieneArgs(options: {
  readonly execution?: ResolvedAgentExecutionConfig;
  readonly hygiene?: TrailStepProviderHygieneManifest;
}): ProviderHygieneArgs {
  const { execution, hygiene } = options;
  if (execution === undefined || hygiene === undefined) {
    return {};
  }

  const args: Partial<Record<ProviderHygienePlaceholder, readonly string[]>> = {};
  for (const dimension of PROVIDER_HYGIENE_DIMENSIONS) {
    const capability = hygiene[hygieneCapabilityKey(hygiene, dimension)];
    const rendered = renderHygieneDimension(dimension, capability, execution);
    if (rendered !== undefined) {
      args[dimension.placeholder] = rendered;
    }
  }
  return args;
}

function renderHygieneDimension(
  dimension: ProviderHygieneDimensionDescriptor,
  capability: TrailStepProviderHygieneCapability | undefined,
  execution: ResolvedAgentExecutionConfig,
): readonly string[] | undefined {
  switch (dimension.render) {
    case "tools-allowlist": {
      const flag = restrictionFlag(capability);
      const tools = execution[dimension.field];
      if (Array.isArray(tools) && flag !== undefined) {
        return [...splitFlag(flag), tools.join(",")];
      }
      return undefined;
    }
    case "list":
      return listCapabilityArgs(capability, execution[dimension.field]);
    case "boolean-suppression": {
      const flag = restrictionFlag(capability);
      if (!execution[dimension.field] && flag !== undefined) {
        return splitFlag(flag);
      }
      return undefined;
    }
    case "context-files-suppression": {
      const flag = restrictionFlag(capability);
      // No provider CLI exposes a project-only flag (pi --no-context-files
      // disables all discovery), so both 'project-only' and false render the
      // suppression flag. Conservative: lean delegates stay minimal.
      if (execution[dimension.field] !== true && flag !== undefined) {
        return splitFlag(flag);
      }
      return undefined;
    }
  }
}

function restrictionFlag(
  capability: TrailStepProviderHygieneCapability | undefined,
): string | undefined {
  if (capability === undefined || capability.supported === false) {
    return undefined;
  }
  return capability.disableFlag ?? capability.flag;
}

function listCapabilityArgs(
  capability: TrailStepProviderHygieneCapability | undefined,
  items: readonly string[],
): string[] | undefined {
  if (capability === undefined || capability.supported === false) {
    return undefined;
  }

  if (items.length === 0) {
    const flag = restrictionFlag(capability);
    return flag === undefined ? undefined : splitFlag(flag);
  }

  // A distinct `disableFlag` disambiguates `flag` as the per-item enable
  // flag (card convention: `{ flag: "--skill", disableFlag: "--no-skills" }`).
  // A lone `flag` is the suppression flag (provider-package convention) and
  // cannot express specific items — render nothing rather than suppress them.
  const enableFlag =
    capability.enableFlag ?? (capability.disableFlag === undefined ? undefined : capability.flag);
  if (enableFlag === undefined) {
    return undefined;
  }
  return items.flatMap((item) => [...splitFlag(enableFlag), item]);
}

function splitFlag(flag: string): string[] {
  return flag.split(/\s+/u).filter(Boolean);
}
