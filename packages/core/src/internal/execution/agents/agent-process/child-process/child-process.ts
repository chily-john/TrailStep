// Front door for the child-process lifecycle family: bounded settlement and
// tree termination for spawned provider processes, plus the live-child
// registry that tracks them. Outside importers use this module; the two
// implementation modules stay private to the family.
export {
  type TerminableChild,
  type TerminateChildProcessOptions,
  terminateChildProcessTree,
  withBoundedSettlement,
} from "./child-process-termination.js";
export { killAllLiveChildren, liveChildCount, trackLiveChild } from "./live-children.js";
