// Front door for the MCP tool contract JSON we generate for each workflow.
// The other MCP capabilities live behind their own doors under this folder.
export {
  findMcpToolJsonsToRemoveForRegistration,
  generateMcpToolJson,
  McpToolGenerationError,
  type McpToolWorkflowInput,
  mcpToolInputFromWorkflow,
  workflowSourceSnapshot,
} from "./tool-generation.js";
