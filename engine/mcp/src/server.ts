/**
 * TrailStep MCP server — fixed seven-tool thin wrapper surface.
 *
 * Uses the low-level `Server` from @modelcontextprotocol/sdk with explicit
 * `setRequestHandler` registrations. ListTools is static (the exact seven tools:
 * trst_list_workflows, trst_describe_workflow, trst_run_workflow,
 * trst_list_runs, trst_watch, trst_answer, trst_resume); workflow add/remove is
 * reflected by the next
 * discovery call through the CLI, with no MCP re-handshake. CallTool dispatches
 * to the CLI spawn wrappers and maps exit 0 payloads to `structuredContent`
 * plus serialized JSON text, and failures to `isError` error-envelope text.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  type CallToolExtra,
  dispatchGenericTool,
  errorEnvelope,
  GENERIC_MCP_TOOL_DEFINITIONS,
  INSTRUCTIONS_FALLBACK,
  INSTRUCTIONS_RESOURCE_URI,
  type McpToolDefinition,
  PROJECT_RESOURCE_URI,
  SERVER_INSTRUCTIONS,
  ToolReportError,
  toolError,
} from "./tools/tools.js";

export type { McpToolDefinition } from "./tools/tools.js";
export {
  INSTRUCTIONS_FALLBACK,
  INSTRUCTIONS_RESOURCE_URI,
  PROJECT_RESOURCE_URI,
} from "./tools/tools.js";

/** Static tool registry: the fixed seven MCP tools. */
export const tools: readonly McpToolDefinition[] = GENERIC_MCP_TOOL_DEFINITIONS;

export interface CreateServerOptions {
  /** Project directory the server operates against (already absolute). */
  readonly projectDir?: string;
  /** Home directory override passed to spawned CLI discovery (HOME/USERPROFILE). */
  readonly homeDir?: string;
  /** Test seam: forwarded CLI progress-stream cadence (`TRAILSTEP_WATCH_PROGRESS_INTERVAL_MS`). */
  readonly progressIntervalMs?: number;
}

const SERVER_INFO = { name: "trailstep-mcp", version: "0.1.0" } as const;

/** Build the low-level MCP server with static ListTools/CallTool/Resource handlers. */
export function createServer(options: CreateServerOptions = {}): Server {
  const projectDir = options.projectDir ?? path.resolve(".");

  const server = new Server(SERVER_INFO, {
    capabilities: {
      tools: {},
      resources: {},
    },
    instructions: SERVER_INSTRUCTIONS,
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: "object" as const,
        properties: tool.inputSchema.properties,
        ...(tool.inputSchema.required ? { required: [...tool.inputSchema.required] } : {}),
        ...(tool.inputSchema.additionalProperties === undefined
          ? {}
          : { additionalProperties: tool.inputSchema.additionalProperties }),
      },
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      const result = await dispatchTool(
        name,
        args,
        projectDir,
        extra,
        options.progressIntervalMs,
        options.homeDir,
      );
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      if (error instanceof ToolReportError) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(error.payload) }],
          isError: true,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      const envelope = errorEnvelope(
        message.startsWith("Unknown tool:") ? "unknown_tool" : "internal_error",
        message,
      );
      return toolError(JSON.stringify(envelope));
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: PROJECT_RESOURCE_URI,
        name: "TrailStep project",
        description: "The project directory this MCP server operates against.",
        mimeType: "application/json",
      },
      {
        uri: INSTRUCTIONS_RESOURCE_URI,
        name: "TrailStep MCP instructions",
        description: "Generic usage instructions plus the static tool-mapping snippet.",
        mimeType: "text/markdown",
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri;
    if (uri === PROJECT_RESOURCE_URI) {
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify({ projectDir }),
          },
        ],
      };
    }
    if (uri === INSTRUCTIONS_RESOURCE_URI) {
      return {
        contents: [
          {
            uri,
            mimeType: "text/markdown",
            text: readInstructions(projectDir),
          },
        ],
      };
    }
    throw new Error(`Unknown resource: ${uri}`);
  });

  return server;
}

/** Connect the server over stdio (foreground; caller owns the process lifetime). */
export async function serveStdio(options: CreateServerOptions = {}): Promise<Server> {
  const server = createServer(options);
  await server.connect(new StdioServerTransport());
  return server;
}

async function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  projectDir: string,
  extra: CallToolExtra,
  progressIntervalMs: number | undefined,
  homeDir: string | undefined,
): Promise<Record<string, unknown>> {
  return await dispatchGenericTool(name, args, {
    projectDir,
    extra,
    ...(progressIntervalMs === undefined ? {} : { watchProgressIntervalMs: progressIntervalMs }),
    ...(homeDir === undefined ? {} : { homeDir }),
  });
}

function readInstructions(projectDir: string): string {
  const projectInstructions = path.join(projectDir, ".trailstep", "mcp", "instructions.md");
  if (existsSync(projectInstructions)) {
    try {
      return readFileSync(projectInstructions, "utf8");
    } catch {
      // Fall through to the embedded snippet on any read failure.
    }
  }
  return INSTRUCTIONS_FALLBACK;
}
