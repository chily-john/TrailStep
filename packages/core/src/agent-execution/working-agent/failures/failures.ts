// Front door for the working-agent failures family: transient spawn-failure
// classification and the detail readers the retry decision uses. Outside
// importers use this module; the predicates stay private to the family.
export {
  exitCodeFromDetails,
  isTransientSpawnErrorCode,
  isTransientSpawnExitCode,
  isTransientWorkingAgentFailure,
  stderrTailFromDetails,
} from "./transient-spawn-failures.js";
