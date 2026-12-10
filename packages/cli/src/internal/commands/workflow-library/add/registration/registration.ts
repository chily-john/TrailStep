// Front door for turning resolved workflows into registry entries: the
// registration plan, its config writes, its MCP tool JSON and the agent-role
// prompts that follow a successful registration.
export { promptForUncoveredWorkflowRolesForRegistrations } from "./agent-setup.js";
export {
  applyRecommendedConfigForPreparedSource,
  buildRecommendedConfigPlanForPreparedSource,
  reportDryRunRecommendedConfigPlan,
} from "./config-writes.js";
export { generateMcpToolJsonForRegistration } from "./mcp-registration.js";
export { buildAddRegistrationPlan } from "./plan.js";
export type { AddRegistrationPlan } from "./registration.types.js";
