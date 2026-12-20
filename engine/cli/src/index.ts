#!/usr/bin/env node

import { runIfMain } from "./invocation/invocation.js";

export { CliUsageError, usageText } from "./api/command-contract.js";
export type {
  LoadTrailStepProjectConfigOptions,
  TrailStepProjectConfig,
} from "./api/config.js";
export { CliConfigError, loadTrailStepConfig, loadTrailStepProjectConfig } from "./api/config.js";
export { type DiscoveredWorkflow, discoverWorkflows } from "./api/discovery.js";
export { CliInputError, type InputSource, loadJsonInput } from "./api/input.js";
export {
  main,
  runTrailStepCli,
  type TrailStepCliIo,
  type TrailStepMainOptions,
} from "./api/invocation.js";
export { parseWorkflowId, type WorkflowReference } from "./api/reference.js";
export { WorkflowResolutionError } from "./api/resolution.js";
export {
  generateMcpToolJson,
  McpToolGenerationError,
  type McpToolWorkflowInput,
  mcpToolInputFromWorkflow,
  workflowSourceSnapshot,
} from "./api/tool-json.js";

// The shebang and this call are the only executable content: `bin` and the
// package `exports` both point at `dist/index.js`, so importing the package must
// stay side-effect free unless it is the invoked script. `runIfMain` owns that
// check.
void runIfMain();
