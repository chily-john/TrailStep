// Front door for everything `trailstep update` refreshes after a successful
// dependency update: MCP tool JSON, recommended config and TrailStep skills.
export {
  checkRegisteredWorkflowMcpToolsAndReport,
  refreshRegisteredWorkflowMcpToolsAndReport,
} from "./mcp.js";
export {
  applyRecommendedConfigApplications,
  confirmRecommendedConfigAdditions,
  planRecommendedConfigApplications,
  type RecommendedConfigApplication,
  recommendedConfigPackagesWithAdditions,
} from "./recommended-config.js";
export { refreshTrailStepSkillsAfterUpdate } from "./skill.js";
