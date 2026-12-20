// Front door for the adapter-agent family: running one provider-neutral agent
// step through an adapter.
//
// `AgentToolCallEvent` and `RunAgentStepOptions` are the entry point's own
// parameter and callback shapes, and `resolveAgentRequirements` is a private
// step of the same function; all three are declared in
// `run-adapter-agent-step.ts` and used only there, so the door publishes the
// two names outside importers actually take (`runAgentStep` and the
// `renderAgentPrompt` helper it uses to keep prompt rendering provider-neutral).
export { renderAgentPrompt, runAgentStep } from "./run-adapter-agent-step.js";
