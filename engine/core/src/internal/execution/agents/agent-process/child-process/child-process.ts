// Front door for the child-process lifecycle family: bounded settlement and
// tree termination for spawned processes, the managed argv command primitive
// (bounded output, timeout/abort tree kill), and the live-child registry that
// tracks them. Outside importers use this module; the implementation modules
// stay private to the family.
//
// `TerminableChild` / `TerminateChildProcessOptions` are the termination
// helper's own parameter types and `killAllLiveChildren` / `liveChildCount`
// are registry internals; every outside importer takes either
// `terminateChildProcessTree`, `withBoundedSettlement` or `trackLiveChild`, so
// the rest stay unexported here and reachable at their declaration.
export {
  terminateChildProcessTree,
  withBoundedSettlement,
} from "./child-process-termination.js";
export { trackLiveChild } from "./live-children.js";
export { runManagedCommand, startManagedProcess } from "./managed-command.js";
