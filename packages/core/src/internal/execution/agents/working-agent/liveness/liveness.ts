// Front door for the working-agent liveness family: the in-memory progress
// tracker and its snapshot shape. Outside importers use this module; the
// tracker stays private to the family.
export {
  type AgentLivenessSnapshot,
  type AgentProgressTracker,
  createAgentProgressTracker,
} from "./agent-progress-tracker.js";
