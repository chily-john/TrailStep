// Front door for the agent-entry capability: the agent config readers/writers,
// the listing/explain helpers and the entry shapes they operate on. The
// command's argv parser and the interactive flows live behind their own doors.

export type {
  AgentDeleteParams,
  AgentEntryEditResult,
  AgentEntryItems,
  AgentExplainParams,
  AgentExplainWorkflowParams,
  AgentRenameParams,
  AgentSetParams,
  AgentThinking,
  InteractiveNamedAgentRow,
  InteractiveWorkflowRoleRow,
} from "./agent-entry.types.js";
export {
  assertAgentName,
  customProviderList,
  deleteAgent,
  findNamedAgentScope,
  listNamedAgentChoices,
  readNamedAgentEntry,
  readWorkflowRoleEntry,
  renameAgent,
  setAgent,
  writeNamedAgent,
  writeWorkflowRole,
} from "./agents-config.js";
export {
  agentItemSummary,
  buildInteractiveRows,
  explainAgent,
  explainWorkflow,
  scopeForInteractiveLabel,
} from "./agents-listing.js";
