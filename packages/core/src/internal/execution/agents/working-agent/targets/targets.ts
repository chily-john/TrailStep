// Front door for the working-agent targets family: one target attempt (the
// custom/manifest runner decision) and the attempt-failure summary it returns.
// The per-target provider families under this folder keep their own doors.
export { runWorkingAgentTargetAttempt } from "./run-working-agent-target-attempt.js";
export {
  summarizeWorkingAgentAttemptFailure,
  type WorkingAgentAttemptFailure,
} from "./target-failures.js";
