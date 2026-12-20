import type {
  AgentDeleteParams,
  AgentExplainParams,
  AgentExplainWorkflowParams,
  AgentRenameParams,
  AgentSetParams,
  AgentThinking,
} from "../entry/entry.js";

export const THINKING_CHOICES = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly AgentThinking[];

/** The `agents` command's argv contract: each verb's entry-capability input plus its tag. */
export type AgentCommandArgs =
  | ({ readonly action: "set" } & AgentSetParams)
  | ({ readonly action: "delete" } & AgentDeleteParams)
  | ({ readonly action: "rename" } & AgentRenameParams)
  | ({ readonly action: "explain" } & AgentExplainParams)
  | ({ readonly action: "explain-workflow" } & AgentExplainWorkflowParams)
  | {
      readonly action: "interactive";
    };
