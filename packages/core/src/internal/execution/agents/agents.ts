// Front door for the agents capability: the provider-neutral dispatch surface
// the orchestration folders (continuation, run-workflow, sub-prompts) call.
// The per-capability families below keep their own doors for intra-capability
// use; outside importers use this module, never a child's private file. Shapes
// shared with the run-workflow runtime live at rank 0 (`contracts/events`,
// `contracts/process`) and are not re-exported here.
export {
  type AgentToolCallEvent,
  type RunAgentStepOptions,
  renderAgentPrompt,
  resolveAgentRequirements,
  runAgentStep,
} from "./adapter-agent/adapter-agent.js";
export {
  dispatchAgentStep,
  resolvePromptSource,
  resolveWorkflowAgentRole,
} from "./dispatch-agent-step/dispatch-agent-step.js";
export {
  type LaunchInteractiveAgentTargetOptions,
  type LaunchInteractiveAgentTargetResult,
  launchInteractiveAgentTarget,
  runInteractiveAgentCommand,
} from "./interactive-agent/interactive-agent.js";
export type { WorkingAgentFiles } from "./step-agent-files/step-agent-files.js";
export {
  type AgentHeartbeat,
  runWorkingAgentCommand,
  type StartAgentHeartbeatOptions,
  startAgentHeartbeat,
} from "./working-agent/working-agent.js";
