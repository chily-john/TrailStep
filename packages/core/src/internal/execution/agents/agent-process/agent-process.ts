// Front door for the agent-process family: spawned provider process lifecycle
// (the spawn outcome and its termination, live-child tracking), caller-declared
// custom-provider argv rendering, and the interactive launch/command path.
// Outside importers — the parent agents door, dispatch, and the working-agent
// targets — use this module, never a child family's private file.
export {
  killAllLiveChildren,
  liveChildCount,
  trackLiveChild,
} from "./child-process/child-process.js";
export { renderCustomProviderArgs } from "./custom-provider/custom-provider.js";
export {
  type LaunchInteractiveAgentTargetOptions,
  type LaunchInteractiveAgentTargetResult,
  launchInteractiveAgentTarget,
  runInteractiveAgentCommand,
} from "./interactive-agent/interactive-agent.js";
export {
  spawnWorkingAgentProcess,
  type TerminableChild,
  type TerminateChildProcessOptions,
  terminateChildProcessTree,
  withBoundedSettlement,
} from "./spawn-outcome.js";
