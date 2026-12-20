// Front door for the working-agent liveness family: the in-memory progress
// tracker factory. The tracker and snapshot shapes are rank-0 process
// contracts (`contracts/process`), so outside importers take the types there
// and this door exports only the factory. The tracker stays private to the
// family.
export { createAgentProgressTracker } from "./agent-progress-tracker.js";
