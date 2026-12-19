import type {
  ProviderHygieneDimensionDescriptor,
  TrailStepProviderHygieneManifest,
} from "../../../contracts/agents/agents.types.js";

/**
 * The one narrow execution/hygiene vocabulary table. Every consumer - the
 * manifest parser, hygiene argv builder, execution-policy merge, and custom
 * provider placeholder renderer - iterates this list instead of hand-copying
 * the dimension names. Manifests themselves stay pure data.
 */
export const PROVIDER_HYGIENE_DIMENSIONS = [
  {
    field: "tools",
    capability: "tools",
    placeholder: "tools",
    render: "tools-allowlist",
  },
  {
    field: "skills",
    capability: "skills",
    placeholder: "skills",
    render: "list",
  },
  {
    field: "mcp",
    capability: "mcp",
    placeholder: "mcpArgs",
    render: "boolean-suppression",
  },
  {
    field: "extensions",
    capability: "extensions",
    placeholder: "extensionsArgs",
    render: "list",
  },
  {
    field: "contextFiles",
    capability: "contextFiles",
    manifestAlias: "contextSuppression",
    placeholder: "contextFilesArgs",
    render: "context-files-suppression",
  },
] as const satisfies readonly ProviderHygieneDimensionDescriptor[];

type HygieneCapabilitySource = Partial<Record<keyof TrailStepProviderHygieneManifest, unknown>>;

/**
 * Resolves the manifest key that supplies a dimension's capability: the
 * canonical capability key when present, otherwise the declared legacy alias
 * (if the dimension has one). Keeps the `contextFiles`/`contextSuppression`
 * fallback in one place for both parsing and argv building.
 */
export function hygieneCapabilityKey(
  source: HygieneCapabilitySource,
  descriptor: ProviderHygieneDimensionDescriptor,
): keyof TrailStepProviderHygieneManifest {
  if ("manifestAlias" in descriptor && source[descriptor.capability] === undefined) {
    return descriptor.manifestAlias;
  }
  return descriptor.capability;
}
