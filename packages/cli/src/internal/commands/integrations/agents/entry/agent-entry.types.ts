import type { ConfiguredCustomProvider } from "../../../../agents/config/configure-target-flow.js";
import type { WorkflowRegistryScope } from "../../../../workflows/registry/registry.js";

/** Thinking effort an agent entry may request; `none` writes no `thinking` key. */
export type AgentThinking = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export type AgentEntryItems = readonly Record<string, unknown>[];

export interface AgentEntryEditResult {
  readonly entry: AgentEntryItems;
  readonly customProviders: readonly ConfiguredCustomProvider[];
}

/**
 * Per-verb inputs the agent-entry capability accepts. The command's argv union
 * in `dispatch/agents-command.types.ts` composes these shapes, so the entry
 * leaf never imports the command's argv contract.
 */
export interface AgentSetParams {
  readonly name: string;
  readonly provider: string;
  readonly model?: string;
  readonly thinking?: AgentThinking;
  readonly scope: WorkflowRegistryScope;
}

export interface AgentDeleteParams {
  readonly name: string;
  readonly scope: WorkflowRegistryScope;
}

export interface AgentRenameParams {
  readonly oldName: string;
  readonly newName: string;
  readonly scope: WorkflowRegistryScope;
}

export interface AgentExplainParams {
  readonly name: string;
  /** Omitted means "report the merged effective config across all scopes". */
  readonly scope?: WorkflowRegistryScope;
}

export interface AgentExplainWorkflowParams {
  readonly workflowRef: string;
}

export interface MergedRawRoleConfig {
  readonly agents: Record<string, unknown>;
  workflowRoleEntry(workflowId: string, roleName: string): unknown;
}

export interface InteractiveNamedAgentRow {
  readonly kind: "named-agent";
  readonly name: string;
  readonly label: string;
}

export interface InteractiveWorkflowRoleRow {
  readonly kind: "workflow-role";
  readonly workflowId: string;
  readonly roleName: string;
  readonly label: string;
  readonly state: "dash" | "ref" | "inline";
  readonly ref?: string;
}

export type InteractiveRow = InteractiveNamedAgentRow | InteractiveWorkflowRoleRow;
