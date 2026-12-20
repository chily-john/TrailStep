/**
 * Provider manifest shapes: the serializable contract a provider package ships
 * and the config/runtime read. They live at rank 0 because the configuration
 * shape embeds a registration and execution must not import the provider band
 * to read a manifest; parsing and hygiene argv rendering stay in `providers/`.
 */

import type { ProviderEvidenceAdapterV1 } from "../evidence/evidence.js";
import type { AgentExecutionConfig } from "./agent-execution.types.js";
import type { WorkflowAgentThinking } from "./agent-role.types.js";

export interface TrailStepProviderRegistration {
  readonly source: TrailStepProviderSource;
  readonly manifest: TrailStepProviderManifest;
}

export type TrailStepProviderSource =
  | { readonly type: "local-manifest"; readonly path: string }
  | { readonly type: "legacy-custom-provider" }
  | {
      readonly type: "npm" | "github" | "local-package";
      readonly packageName: string;
      readonly spec: string;
      readonly resolvedVersion?: string;
    };

/**
 * ESM package contract for provider packages: export `trailstepProvider` from
 * the package root. Keep hook functions outside `manifest` so the manifest is
 * serializable and safe to persist.
 */
export interface TrailStepProviderPackageDefinition {
  readonly manifest: TrailStepProviderManifest;
  readonly hooks?: Record<string, unknown>;
  /**
   * Optional callable evidence capability. Exported beside the manifest and
   * hooks, never stored inside the serializable manifest. A3a loads and
   * validates it but does not wire it into the productive run path.
   */
  readonly evidence?: ProviderEvidenceAdapterV1;
}

export interface TrailStepProviderManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly displayName: string;
  readonly working: TrailStepProviderWorkingManifest;
  readonly interactive: TrailStepProviderInteractiveManifest;
  readonly model: TrailStepProviderModelManifest;
  readonly thinking: TrailStepProviderThinkingManifest;
  readonly env?: TrailStepProviderEnvironmentManifest;
  /**
   * Stored environment declarations (legacy top-level `environment` field in
   * persisted registrations). Preserved alongside `env` so the manifest
   * parser owns the full stored/parseable union.
   */
  readonly environment?: TrailStepProviderEnvironmentDeclarations;
  /**
   * Default working directory for the provider CLI, resolved relative to the
   * step execution cwd when relative. Legacy custom-provider entries are
   * normalised into this same manifest field at parse time.
   */
  readonly cwd?: string;
  /**
   * Optional capability mapping describing which CLI flags this provider
   * uses to render a step's lean execution context ({{tools}}, {{skills}},
   * {{mcpArgs}}, {{extensionsArgs}}, {{contextFilesArgs}} argv templates).
   * Unknown keys are ignored for forward/back-compat.
   */
  readonly hygiene?: TrailStepProviderHygieneManifest;
  readonly hooks?: TrailStepProviderHooksManifest;
}

export type TrailStepProviderPromptFileReferenceStyle = "at-prefixed-argument";

export interface TrailStepProviderPromptManifest {
  readonly kind: "prompt-file";
  readonly reference?: TrailStepProviderPromptFileReferenceStyle;
}

export type TrailStepProviderOutputStyle =
  | "provider-output-file"
  | "stdout-json-envelope"
  | "stdout-jsonl-transcript";

export interface TrailStepProviderOutputParsingManifest {
  readonly resultField?: string;
}

export interface TrailStepProviderOutputManifest {
  readonly style: TrailStepProviderOutputStyle;
  readonly parsing?: TrailStepProviderOutputParsingManifest;
}

export interface TrailStepProviderWorkingManifest {
  readonly supported: boolean;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly prompt?: TrailStepProviderPromptManifest;
  readonly output?: TrailStepProviderOutputManifest;
  readonly followUp?: TrailStepProviderFollowUpManifest;
}

export interface TrailStepProviderFollowUpManifest {
  readonly supported: boolean;
  readonly reason?: string;
  readonly sessionIdFlag?: string;
  readonly resumeArgs?: readonly string[];
}

export interface TrailStepProviderInteractiveManifest {
  readonly supported: boolean;
  readonly reason?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly requiresSystemPromptFile?: boolean;
  readonly systemPromptFileFlag?: string;
  readonly modelFlag?: string;
  readonly permissionBypassFlag?: string;
}

export interface TrailStepProviderEnvironmentDeclarations {
  readonly required?: readonly string[];
  readonly optional?: readonly string[];
}

export interface TrailStepProviderEnvironmentManifest
  extends TrailStepProviderEnvironmentDeclarations {
  /**
   * Literal environment values set on provider processes (over the inherited
   * environment). Legacy custom-provider `env` maps normalise into this field
   * at parse time so variable names such as `required` cannot collide with
   * the declaration fields above.
   */
  readonly values?: Readonly<Record<string, string>>;
}

export interface TrailStepProviderHookCapability {
  /** Whether the provider implements this hook. `false` disables it. */
  readonly supported: boolean;
  /** Optional marker naming where the hook implementation lives. */
  readonly source?: string;
  /** Why the hook is unsupported. Never executed. */
  readonly reason?: string;
}

export interface TrailStepProviderHooksManifest {
  readonly extractOutput?: TrailStepProviderHookCapability;
  readonly repairOutput?: TrailStepProviderHookCapability;
}

export interface TrailStepProviderModelDiscoveryManifest {
  readonly command: string;
  readonly args: readonly string[];
  readonly outputParser: string;
}

export interface TrailStepProviderModelManifest {
  readonly supported: boolean;
  readonly reason?: string;
  readonly flag?: string;
  readonly discovery?: TrailStepProviderModelDiscoveryManifest;
}

export interface TrailStepProviderThinkingManifest {
  readonly supported: boolean;
  readonly reason?: string;
  readonly flag?: string;
  readonly levels?: readonly WorkflowAgentThinking[];
}

/**
 * One hygiene capability entry: how a provider CLI expresses the restriction
 * for one execution dimension.
 *
 * Two spellings are accepted so manifests written from either card stay
 * valid — unknown keys are ignored for back-compat:
 * - Provider-package style: `{ supported, flag, reason }` (`supported: false`
 *   requires `reason` and renders nothing).
 * - Disable-flag style: `{ disableFlag }` (equivalent to `{ flag }`).
 *
 * `flag`/`disableFlag` is the restriction flag: for `tools` it is a value
 * flag (`--tools <list>`), for every other dimension it is a suppression
 * flag (`--no-skills`). Multi-word flags split into multiple argv entries
 * (`-c mcp_servers={}` -> `-c`, `mcp_servers={}`). `enableFlag` is an
 * optional per-item flag (e.g. pi `--skill <path>`) used when execution
 * requests specific values instead of the restriction.
 */
export interface TrailStepProviderHygieneCapability {
  /** `false` means the CLI cannot express this restriction; `reason` required. */
  readonly supported?: boolean;
  /** Restriction flag (see interface docs). */
  readonly flag?: string;
  /** Disable-flag spelling of {@link flag}. */
  readonly disableFlag?: string;
  /** Optional per-item enable flag for non-restricted requests. */
  readonly enableFlag?: string;
  /** Why no flag exists; required when `supported` is false. Never rendered. */
  readonly reason?: string;
}

/** One execution/hygiene dimension shared by policy, parser, argv builder, and templates. */
export type ProviderHygieneDimension = keyof AgentExecutionConfig;

/** One argv/template placeholder carrying a rendered hygiene list. */
export type ProviderHygienePlaceholder =
  | "tools"
  | "skills"
  | "mcpArgs"
  | "extensionsArgs"
  | "contextFilesArgs";

/**
 * Descriptor type for the one narrow provider-hygiene vocabulary table. Each
 * entry correlates the execution field with its manifest capability, optional
 * legacy alias, argv/template placeholder, and rendering rule.
 */
export type ProviderHygieneDimensionDescriptor =
  | {
      readonly field: "tools";
      readonly capability: "tools";
      readonly placeholder: "tools";
      readonly render: "tools-allowlist";
    }
  | {
      readonly field: "skills";
      readonly capability: "skills";
      readonly placeholder: "skills";
      readonly render: "list";
    }
  | {
      readonly field: "mcp";
      readonly capability: "mcp";
      readonly placeholder: "mcpArgs";
      readonly render: "boolean-suppression";
    }
  | {
      readonly field: "extensions";
      readonly capability: "extensions";
      readonly placeholder: "extensionsArgs";
      readonly render: "list";
    }
  | {
      readonly field: "contextFiles";
      readonly capability: "contextFiles";
      readonly manifestAlias: "contextSuppression";
      readonly placeholder: "contextFilesArgs";
      readonly render: "context-files-suppression";
    };

/**
 * Optional capability mapping describing which CLI flags this provider
 * uses to render a step's lean execution context ({{tools}}, {{skills}},
 * {{mcpArgs}}, {{extensionsArgs}}, {{contextFilesArgs}} argv templates).
 * Unknown keys are ignored for forward/back-compat; `contextSuppression`
 * is an accepted alias of `contextFiles`.
 */
export interface TrailStepProviderHygieneManifest {
  readonly tools?: TrailStepProviderHygieneCapability;
  readonly skills?: TrailStepProviderHygieneCapability;
  readonly mcp?: TrailStepProviderHygieneCapability;
  readonly extensions?: TrailStepProviderHygieneCapability;
  readonly contextFiles?: TrailStepProviderHygieneCapability;
  /** Provider-package spelling of `contextFiles`; accepted as an alias. */
  readonly contextSuppression?: TrailStepProviderHygieneCapability;
}

export interface ProviderHygieneArgs {
  readonly tools?: readonly string[];
  readonly skills?: readonly string[];
  readonly mcpArgs?: readonly string[];
  readonly extensionsArgs?: readonly string[];
  readonly contextFilesArgs?: readonly string[];
}
