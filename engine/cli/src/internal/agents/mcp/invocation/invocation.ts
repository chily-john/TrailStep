// Front door for how the TrailStep MCP server invocation is spelled and what
// to tell the user when automatic registration is impossible. The tool-JSON
// and registration capabilities live behind their own doors under this folder.
export {
  buildAddMcpSpawnRequest,
  defaultAddMcpEntryPath,
  defaultMcpRegistrationRunner,
  formatAddMcpManualCommand,
  type McpRegistrationRunner,
  type McpRegistrationSpawnRequest,
  type McpRegistrationSpawnResult,
} from "./add-mcp-command.js";
export {
  describeSpawnFailure,
  ttyInitFailed,
  writeManualFallbackInstructions,
} from "./manual-fallback.js";
export {
  absoluteProjectDir,
  buildTrailStepMcpServerCommand,
  type McpRegistrationScope,
  type McpServerLaunchSpec,
  mcpServerNameForScope,
} from "./server-command.js";
export { quoteShellArgument } from "./shell-quoting.js";
