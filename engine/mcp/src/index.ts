/**
 * TrailStep MCP server entry (foreground stdio server).
 *
 * Parses `--project <dir>` to an absolute path, connects the low-level server
 * over stdio, and stays alive for the transport lifetime.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serveStdio, tools } from "./server.js";

export type { CreateServerOptions, McpToolDefinition } from "./server.js";
export { createServer, serveStdio } from "./server.js";
export {
  GENERIC_MCP_TOOL_NAMES,
  MCP_SERVER_DESCRIPTION,
  type ResolveCliEntryOptions,
  resolveCliEntry,
  TRAILSTEP_CLI_ENTRY_ENV,
  type TrstListRunsOptions,
  type TrstWatchCrash,
  type TrstWatchCrashCode,
  type TrstWatchDigestEntry,
  type TrstWatchFailure,
  type TrstWatchOptions,
  type TrstWatchParams,
  type TrstWatchProgress,
  type TrstWatchProgressEvent,
  type TrstWatchResult,
  type TrstWatchRunState,
  type TrstWatchVerbosity,
  type TrstWatchWait,
  type TrstWatchWaitFor,
  trst_watch,
  trstAnswer as trst_answer,
  trstDescribeWorkflow as trst_describe_workflow,
  trstListRuns as trst_list_runs,
  trstListWorkflows as trst_list_workflows,
  trstResume as trst_resume,
} from "./tools/tools.js";
export { tools };

interface EntryArgs {
  readonly project?: string;
}

function parseArgs(argv: readonly string[]): EntryArgs {
  let project: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--project" && i + 1 < argv.length) {
      project = argv[i + 1];
      i++;
    }
  }
  return { project };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const projectDir = path.resolve(args.project ?? ".");

  const server = await serveStdio({ projectDir });

  const shutdown = (): void => {
    void server.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (isMainModule()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`trailstep-mcp failed to start: ${message}\n`);
    process.exit(1);
  });
}

export const toolNames: readonly string[] = tools.map((tool) => tool.name);
