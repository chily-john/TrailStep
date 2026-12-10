import type {
  TrailStepCliIo,
  TrailStepCliPrompts,
} from "../../../command-contract/command-contract.js";
import type {
  McpRegistrationRunner,
  McpRegistrationScope,
  McpServerLaunchSpec,
} from "../invocation/invocation.js";
import type { PiMcpWriteStatus } from "./pi-registration.js";

// The launch shapes live in the invocation leaf (the capability that spells the
// server command), so the invocation files never import back into registration.
export type {
  BuildTrailStepMcpServerCommandOptions,
  McpRegistrationRunner,
  McpRegistrationScope,
  McpRegistrationSpawnRequest,
  McpRegistrationSpawnResult,
  McpServerLaunchSpec,
} from "../invocation/invocation.js";

export interface OfferMcpRegistrationOptions {
  readonly projectDir: string;
  readonly io: TrailStepCliIo;
  readonly runner?: McpRegistrationRunner;
  readonly prompts?: TrailStepCliPrompts;
  /** Headless mode (e.g. `trailstep add --yes`): print the manual command instead of prompting. */
  readonly assumeYes?: boolean;
  /** Where to register the MCP server entry: project (default), local (project file gitignored), or global (user-level). */
  readonly scope?: McpRegistrationScope;
  /** Absolute path of the project's .gitignore file for local-scope registration. Defaults to `<projectDir>/.gitignore`. */
  readonly gitignorePath?: string;
  /** The entry add-mcp appends to .gitignore for local scope. Defaults to `.mcp.json`. */
  readonly gitignoreEntry?: string;
  /** Pass `null` to treat add-mcp as unresolvable and force the manual-command fallback. */
  readonly addMcpEntryPath?: string | null;
  /** Injectable add-mcp resolution seam so tests can simulate an unresolvable install. */
  readonly resolveAddMcpEntry?: () => string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nodeBinaryPath?: string;
  readonly cliEntryPath?: string;
  /** User home base used for global-scope agent detection. */
  readonly homeDir?: string;
}

export interface McpRegistrationOutcome {
  readonly status: "registered" | "declined" | "manual" | "failed";
  readonly manualCommand: string;
  readonly serverCommand: McpServerLaunchSpec;
  readonly agentTargets: readonly string[];
  readonly scope: McpRegistrationScope;
  /** pi-native manual command (`pi mcp add ...`) when pi is a detected target. */
  readonly piManualCommand?: string;
  /** add-mcp manual command for the remaining (non-pi) agents, when any. */
  readonly addMcpManualCommand?: string;
  /** pi direct-write outcome for the resolved scope: registered | updated | existing | failed. */
  readonly piWriteStatus?: PiMcpWriteStatus;
}
