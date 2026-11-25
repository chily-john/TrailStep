// Front door for the working-agent attempts family: the attempt bookkeeping
// log and the stderr artifact written beside it. Outside importers use this
// module; the append helpers stay private to the family.
export {
  appendAttemptLog,
  appendStderrArtifact,
  type WorkingAgentAttemptRecord,
} from "./attempt-log.js";
