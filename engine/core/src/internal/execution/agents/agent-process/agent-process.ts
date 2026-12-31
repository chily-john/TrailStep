// Front door for the agent-process family: the spawned provider process
// lifecycle (the spawn outcome and its bounded settlement), the managed argv
// command primitive, caller-declared custom-provider argv rendering, and the
// interactive launch/command path.
// Termination and live-child tracking stay inside the family, next to the
// spawn outcome that composes them. Outside importers — the parent agents door,
// dispatch, and the working-agent targets — use this module, never a child
// family's private file.

export { runManagedCommand, startManagedProcess } from "./child-process/child-process.js";
export { renderCustomProviderArgs } from "./custom-provider/custom-provider.js";
export {
  type LaunchInteractiveAgentTargetOptions,
  type LaunchInteractiveAgentTargetResult,
  launchInteractiveAgentTarget,
  runInteractiveAgentCommand,
} from "./interactive-agent/interactive-agent.js";
export {
  spawnWorkingAgentProcess,
  withBoundedSettlement,
} from "./spawn-outcome.js";
