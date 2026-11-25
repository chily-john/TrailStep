// Front door for the shared step-agent output family: reading and validating
// the captured output of one agent step. Both the adapter path and the
// working-agent path read their output through this module.
export { readWorkingAgentOutput } from "./read-working-agent-output.js";
