// Front door for the MCP tool contract JSON we generate for each workflow.
// The other MCP capabilities live behind their own doors under this folder.
export {
  findMcpToolJsonsToRemoveForRegistration,
  generateMcpToolJson,
  MCP_TOOL_OUTPUT_DIR,
  McpToolGenerationError,
  type McpToolWorkflowInput,
  mcpToolInputFromWorkflow,
  mcpToolJsonPathForWorkflowId,
  mcpToolSourceHash,
  workflowSourceSnapshot,
} from "./tool-generation.js";
