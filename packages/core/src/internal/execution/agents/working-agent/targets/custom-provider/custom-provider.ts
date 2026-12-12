// Front door for the working-agent custom-provider target family: the argv
// builder and the custom-provider runner. Outside importers use this module;
// the pieces stay private to the family. The spawn primitive is not here: it is
// the agent-process family's spawn outcome (N-3), shared by every target.
export { buildWorkingAgentArgs } from "./build-working-agent-args.js";
export { runCustomWorkingProvider } from "./run-custom-working-provider.js";
