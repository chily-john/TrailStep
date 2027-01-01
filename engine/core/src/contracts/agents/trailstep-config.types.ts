/**
 * Rank-0 contract for the TrailStep configuration shape (`trailstep.config.*`,
 * `.trailstep/config.json`).
 *
 * The shape lives in `contracts` because the runtime, the config parser and the
 * provider band all read it; putting it here keeps every importer pointing
 * downward. The parsers that turn untrusted input into this shape, and the
 * provider manifests it references, stay in their own bands.
 */
import type { AgentExecutionConfig } from "./agent-execution.types.js";
import type { WorkflowAgentThinking } from "./agent-role.types.js";
import type { TrailStepProviderRegistration } from "./provider-manifest.types.js";

export type TrailStepCustomProviderModelOverrideSupport =
  | {
      readonly supported: true;
      readonly flag?: string;
    }
  | {
      readonly supported: false;
    };

export type TrailStepCustomProviderThinkingOverrideSupport =
  | {
      readonly supported: true;
      readonly flag?: string;
      readonly levels: readonly WorkflowAgentThinking[];
    }
  | {
      readonly supported: false;
      readonly levels?: readonly [];
    };

export interface TrailStepCustomProviderConfig {
  readonly binary: string;
  readonly args?: readonly string[];
  readonly interactiveArgs?: readonly string[];
  readonly model?: TrailStepCustomProviderModelOverrideSupport;
  readonly thinking?: TrailStepCustomProviderThinkingOverrideSupport;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface TrailStepAgentTarget {
  /** Either a key declared in top-level `providers` or `customProviders`. */
  readonly provider: string;
  readonly model?: string;
  readonly thinking?: WorkflowAgentThinking;
  readonly args?: readonly string[];
  /** Undefined means bypass (per-tool confirmation is skipped by default). */
  readonly permissionMode?: "bypass" | "prompt";
}

export type TrailStepAgentMappings = Readonly<Record<string, readonly TrailStepAgentTarget[]>>;

export interface TrailStepEvidenceSettings {
  /** Wire/config contract version. Unknown versions must not be guessed. */
  readonly schemaVersion: 1;
  /** Opt-in. Omitted/false means no evidence package import or invocation. */
  readonly usage: boolean;
  /**
   * Explicitly authorized provider session roots keyed by registered package
   * provider id. Relative roots are resolved by the declaring config scope
   * before scope merging. Missing/empty roots with `usage: true` yield an
   * unavailable observation, never a fabricated zero.
   */
  readonly providerRoots?: Readonly<Record<string, readonly string[]>>;
}

/**
 * Configuration input for `settings.retry` / `step({ retry })`. Resolution and
 * the resolved {@link RetryPolicy} stay with the authoring policies; only the
 * untrusted configuration shape lives at rank 0.
 */
export interface RetryPolicyInput {
  readonly maxAttempts?: unknown;
  /**
   * Which failures may be retried. `transient` (default) retries only the
   * canonical transient failure codes; `always` retries every failure.
   */
  readonly retryOn?: unknown;
}

/** Configuration input for `settings.timeout` / `step({ timeout })`: milliseconds. */
export type TimeoutPolicyInput = number;

/**
 * Configuration input for `settings.spawnRetry`. Resolution and the resolved
 * policy stay with the provider band (`agent-targeting`); only the untrusted
 * configuration shape lives at rank 0.
 */
export interface SpawnRetryPolicyInput {
  readonly maxAttempts?: unknown;
  readonly baseDelayMs?: unknown;
  readonly factor?: unknown;
  readonly maxDelayMs?: unknown;
}

/**
 * One policy's configuration tiers, in precedence order (step wins).
 *
 * The bag is the same shape for every tiered policy — only the untrusted
 * payload type differs (`RetryPolicyInput`, `TimeoutPolicyInput`,
 * `SpawnRetryPolicyInput`) — so it is declared once and parameterized, and
 * each policy module keeps its own `Resolve*Options` name as an alias. The
 * resolved policy and its validation stay with the policy owner, above rank 0.
 */
export interface PolicyTierBag<TPolicy> {
  readonly global?: TPolicy;
  readonly workflow?: TPolicy;
  readonly step?: TPolicy;
}

export interface TrailStepSettings {
  readonly retry?: RetryPolicyInput;
  /** Backoff retry policy for transient working-agent spawn failures. */
  readonly spawnRetry?: SpawnRetryPolicyInput;
  readonly timeout?: TimeoutPolicyInput;
  /** Opt-in. Reports a stall when an agent attempt produces no output for this long. */
  readonly stallTimeout?: TimeoutPolicyInput;
  /**
   * Execution (hygiene) block applied to agent roles that do not define
   * their own block. Merged field by field with the per-workflow block and
   * the agent role's block (per-workflow wins over this one).
   */
  readonly execution?: AgentExecutionConfig;
  /** Opt-in provider evidence collection (A3). Default off. */
  readonly evidence?: TrailStepEvidenceSettings;
  readonly [key: string]: unknown;
}

export interface TrailStepWorkflowConfig {
  readonly agents?: TrailStepAgentMappings;
  readonly settings?: TrailStepSettings;
}

export interface TrailStepStorageLifecycleRetentionConfig {
  /** Duration string such as "7d"; false disables archiving for the matching scope. */
  readonly archiveAfter?: string | false;
  /** Duration string such as "30d"; false disables deletion for the matching scope. */
  readonly deleteAfter?: string | false;
}

export interface TrailStepStorageLifecycleTmpConfig {
  /** Duration string such as "1d"; false disables tmp archiving. */
  readonly archiveAfter?: string | false;
  /** Duration string such as "2d"; false disables tmp deletion. */
  readonly deleteAfter?: string | false;
}

export interface TrailStepStorageLifecycleCleanerConfig {
  /** Layer-provided cleaner reference: `<package-or-relative-module>#<exportName>`. */
  readonly ref: string;
  /** Plain JSON options passed unchanged to the cleaner; arrays replace wholesale across scopes. */
  readonly options?: Readonly<Record<string, unknown>>;
  /** Per-cleaner timeout in milliseconds; positive integer at most 600000. */
  readonly timeoutMs?: number;
}

export interface TrailStepStorageLifecycleConfig extends TrailStepStorageLifecycleRetentionConfig {
  readonly enabled?: boolean;
  readonly runOn?: readonly ("run" | "open" | "runs")[];
  /** Duration string such as "1h"; false disables throttling. */
  readonly throttle?: string | false;
  readonly tmp?: TrailStepStorageLifecycleTmpConfig;
  readonly workflows?: Readonly<Record<string, TrailStepStorageLifecycleRetentionConfig>>;
  /** Explicit configured cleaners, applied in declaration order after built-ins. */
  readonly cleaners?: readonly TrailStepStorageLifecycleCleanerConfig[];
}

export interface TrailStepStorageConfig {
  readonly lifecycle?: TrailStepStorageLifecycleConfig;
}

export interface TrailStepMcpConfig {
  /** Legacy MCP tool-mode keys are ignored; the server exposes the fixed seven-tool surface. */
  readonly [key: string]: unknown;
}

export interface TrailStepConfig {
  readonly version: 1;
  readonly customProviders: Readonly<Record<string, TrailStepCustomProviderConfig>>;
  readonly providers?: Readonly<Record<string, TrailStepProviderRegistration>>;
  readonly agents: TrailStepAgentMappings;
  readonly settings?: TrailStepSettings;
  readonly storage?: TrailStepStorageConfig;
  readonly mcp?: TrailStepMcpConfig;
  readonly workflows?: Readonly<Record<string, TrailStepWorkflowConfig>>;
}

export interface ResolveAgentTargetsOptions {
  readonly config: TrailStepConfig;
  readonly workflowId: string;
  readonly roleName: string;
  readonly roleSize: string;
}
