/**
 * Agent-mapping parsing: raw agent targets (`targets`) feed the agent and
 * agent and workflow mapping parsers, and the expanded-refs step closes the
 * flow. This door is the only import target for the parent config owner and
 * for the provider-reference validator.
 */

export { expandAgentRefs } from "./expand-agent-refs.js";
export { parseAgentMappings } from "./mappings.js";
export type {
  RawTrailStepAgentMappings,
  RawTrailStepAgentRef,
  RawTrailStepAgentTarget,
} from "./targets.js";
export type { RawTrailStepWorkflowConfig } from "./workflow-mappings.js";
export { parseWorkflows } from "./workflow-mappings.js";
