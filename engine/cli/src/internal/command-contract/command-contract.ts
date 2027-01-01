import type {
  authoring,
  InteractiveProcessRunner,
  WorkingAgentProcessRunner,
} from "@trailstep/core";
import { commandUsageLines } from "./command-catalog.js";

export {
  AGENTS_SCOPE_VALUE_FLAGS,
  type CatalogCommandLiteral,
  COMMAND_CATALOG,
  COMMAND_FLAG_SPECS,
  CONTINUE_MODE_VALUE_FLAGS,
  commandUsageLines,
} from "./command-catalog.js";

import type { TrailStepDeprecationEntry } from "./deprecation-entry.types.js";
import type { SkillsCliProcessRunner, SkillsCliResolver } from "./skills-resolver.types.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export type { TrailStepDeprecationEntry } from "./deprecation-entry.types.js";
export type { CommandFlagParserOptions, CommandFlags, ParsedCommandFlag } from "./flags.js";
export { parseCommandFlags } from "./flags.js";
export {
  argvRequestsMachineJson,
  CliCommandError,
  type CliCommandErrorOptions,
  emitMachineSuccess,
  type MachineFailure,
  type MachineIo,
  writeMachineFailure,
} from "./machine.js";
export type {
  SkillsCliProcessOptions,
  SkillsCliProcessRunner,
  SkillsCliResolver,
  SkillsCliRunResult,
} from "./skills-resolver.types.js";

export const usageText = [
  "Usage:",
  ...commandUsageLines().map((line) => `  ${line}`),
  "",
  "Cancellation lifecycle:",
  "  trailstep cancel <run> writes cancel.json and ends the run with workflow.cancelled; re-running cancel is a no-op.",
  "  trailstep cancel <run> --clear removes the pending cancellation marker without starting or resuming the run.",
  "  trailstep continue <run> clears a pending cancellation marker, then resumes the run only if it is waiting; a cancelled wait cannot be continued, so recover a cancelled run with trailstep retry <workflow-ref> <run>.",
  "  trailstep continue --human-turns <n> records the actual human turns for an interactive session; a step that requires a human turn must pass at least 1.",
  "  With no run target, trailstep cancel cancels the active interactive session named by TRAILSTEP_INTERACTIVE_FILE.",
  "",
  "trailstep add defaults: scope prompts interactively when omitted (or uses local with --yes); namespace",
  'defaults to "project" for --scope project/local, or to "global" for --scope global',
  "unless you opt into a custom one; name defaults to the workflow's own id.",
  "For bundle packages with multiple workflows, --workflow accepts one name, a comma-separated",
  "list such as --workflow review,release,cleanup, or --workflow '*' for every workflow.",
  "Direct source refs may point at .ts/.mts/.js/.mjs files or source directories; append",
  "path#exportName to select a named export when a file or directory exports multiple workflows.",
  "",
  "trailstep init defaults: scope prompts interactively when omitted (or uses local with --yes);",
  "--yes configures one default agent from the official @trailstep/provider-claude package with",
  "provider default model and thinking, skips skill installation unless --install-skill is passed,",
  "and prints the manual MCP registration command without prompting; when prompts are unavailable",
  "(for example stdin is not a TTY), trailstep init requires --yes.",
  "",
  "Package-backed workflow lifecycle:",
  "  trailstep add accepts versioned npm package specs and github:<owner>/<repo> package specs; --dry-run is package-backed and non-mutating.",
  "  Package-backed add installs into the selected scope root, discovers workflows, and stores package metadata with registrations.",
  "  trailstep remove deletes the registration, then uninstalls only orphaned TrailStep-owned package installs; user-owned, stale, missing, or still-referenced installs are preserved.",
  "  trailstep update updates the globally installed TrailStep CLI binary only and refreshes tracked packaged skill installs when possible; it does not mutate project authoring/runtime dependencies.",
  "  trailstep update --project plans TrailStep project package updates for @trailstep/core, @trailstep/authoring, @trailstep/cli, @trailstep/mcp, and @trailstep/provider-* in package.json.",
  "  trailstep update --workflows plans npm-backed workflow package updates from registered metadata across project and global install roots.",
  "  trailstep update --workflow <name> updates one registered workflow package target; local-file refs are skipped because they have no package version.",
  "  trailstep update --all combines global CLI, project TrailStep package, and workflow package updates per install root.",
  "  trailstep doctor also reports stale package recommendedConfig entries for registered package workflows.",
  "  Updates prompt before writing unless --yes or --assume-yes is passed; --force only bypasses blocking deprecation preflight.",
  "  GitHub-sourced workflow package updates are not supported yet and are skipped with a message.",
  "  trailstep update --workflows --check is retired and rejected as an unknown option; startup cleanup prunes legacy TrailStep-owned MCP tool JSON files instead.",
  "",
  "Machine JSON contract:",
  "  With --json (or --machine-json for answer/continue) a command prints one bare JSON payload on stdout and exits 0; no {ok,data} wrapper is added.",
  '  On failure the process exits non-zero, stdout stays empty, and stderr carries exactly one JSON object {"error":{"code":"stable_snake_case","message":"one actionable sentence","details":{...}}}.',
  "  Exit code 0 is success (including watch normal stops and timeout snapshots), 1 is a generic command failure (usage, resolution, validation, runtime), and watch keeps 2 for crashed/stale and 3 for unknown state; error.code is the canonical machine discriminator.",
  "  --jsonl streams raw NDJSON event lines (watch); --json remains one JSON document.",
  '  trailstep <workflow-ref> --json validates workflow input before creating a run and returns {runId,runDir,status:"started",workflow}; validation errors use code validation_failed with details.diagnostics, details.inputSchema and details.exampleInput, unknown refs use code workflow_not_found with details.suggestions, and a runtime Schema without a plain-object jsonSchema fails closed with code invalid_workflow_schema.',
  "  Saved-flow and pipe compositions keep the same envelope: pipe --save adds savedFlow:{name,path} on success; typed errors include saved_flow_invalid, saved_flow_not_found, saved_flow_exists, saved_flow_cycle, composition_ref_unresolved, composition_boundary_invalid, composition_stage_failed, and pipe_ref_invalid with their details preserved on the single stderr error object.",
  "",
  "Saved flows and pipe compositions:",
  "  Project-owned saved flows live in .mountain/flows/<name>.json (schemaVersion 1, ordered steps of resolvable workflow refs with optional $from boundary mappings); no config registration is required, and a malformed or cyclic descriptor fails closed with a typed error.",
  '  trailstep pipe "<ref> | <ref> [| ...]" builds a sequential composition over resolvable workflow refs in-process (no shell) and runs it durably; --save <name> validates and atomically writes the descriptor before running, refusing to overwrite without --force.',
  "  pipe accepts the same input flags as run (--input, --input-file, --set, and --<input-key> <value> overrides) and --json for the machine contract; saved flows and unsaved pipe://<base64url> refs are resolvable by run, continue, retry, workflows describe, and input-template.",
  "",
  "Workflow discovery and tags:",
  "  trailstep workflows with no args keeps the interactive editor; trailstep workflows list reads the saved/registered catalog only.",
  "  list entries carry ref, name, description, tags? (when non-empty), hasInputs, and requiredInputs? when hasInputs is true; --detail full additionally returns inputSchema and exampleInput for entries with inputs, while --detail brief (default) stays compact.",
  "  list supports case-insensitive token search over ref/name/description/tags (--query), exact normalized tag filter (--tag), deterministic ordering, and limit/cursor pagination; normal catalogs return in one page with nextCursor: null.",
  "  When .mountain/flows exists, workflows list and describe include saved project flows with ref flow://<name>, display name <name>, description, and input metadata derived from the descriptor inputSchema; saved entries sort with registered refs deterministically and carry no tags.",
  "  trailstep workflows describe <ref> accepts any CLI-resolvable ref (registered, package/bundle, direct file, saved flow://<name>, or pipe://<base64url>) with the same resolver as run and returns the full entry; hasInputs: false means run directly with {} and skip describe.",
  "  Workflow tags are optional; trailstep normalizes them (trim, lowercase, drop empties, dedupe, stable first-seen order) through one shared helper. describe and input-template share the example-input helper; hasInputs is true only when a declared input schema has meaningful properties.",
  "",
  "Watch stop conditions:",
  "  trailstep watch is a blocking wait-for-attention call: it returns only for waiting (when --wait-for attention, the default), terminal, crashed, timeout budget expiry, or caller abort, and never merely because more events are appended.",
  "  --wait-for terminal ignores pending waits and keeps blocking through waiting and newly appended events until terminal, crashed, timeout, or abort; a timeout snapshot exits 0 with timedOut: true.",
  "  It exits 0 for terminal, waiting (attention), timeout snapshot, or abort; 2 when the run crashed (no live run.lock owner or stale owner, including an empty event trail with no live owner); 3 when the run state is unknown (a cancellation request with no live owner can act on it, or an incomplete trail scan with no live run.lock owner; an incomplete scan with a live lock is active). When a readable run.lock exists, the crash payload reports ownerPid and ownerAlive.",
  "  --max-wait-ms defaults to 240 minutes (14400000 ms) with no hidden ceiling; 0 or --no-follow takes a single-shot snapshot. Requested and effective budgets are reported and match.",
  "  --jsonl streams each event as one JSON line (NDJSON) unchanged; --json prints one JSON snapshot document with state, runId, sinceCursor, cursor, timedOut, lastEventType, step, requestedWaitMs, effectiveWaitMs, and the state payload.",
  "  --verbosity brief|normal|full selects the minimal snapshot (machine default), a bounded transition digest, or bounded raw JSONL lines; human watch defaults to compact transition logging and full restores verbose event logging. brief is normally enough; normal deduplicates repeated message text (keeping the transition entry), caps each digest message at 200 characters, and omits a terminal workflow.completed message when output already carries the result.",
  "  --progress-jsonl emits advisory progress NDJSON objects on stderr while stdout carries the single final --json result; per-run cursors persist under .trailstep/mcp/.cursor (override with --cursor or replay with --since beginning).",
  "  Stop reasons are written to stderr in human and --jsonl modes; --json keeps stderr quiet except for errors and --progress-jsonl lines.",
  "",
  "Agent explain:",
  "  trailstep agents explain <name> reports the merged effective config across global, project and local for one agent entry, its resolved targets, and its referrers.",
  "  trailstep agents explain <namespace>/<name> reports a registered workflow's agent roles, configured targets/refs, and final resolved provider/model targets.",
  "",
  "Run artifact storage lifecycle:",
  '  Configure storage.lifecycle with duration strings such as archiveAfter: "7d" and deleteAfter: "30d"; built-in defaults apply when unset (enabled true, archiveAfter 7d, deleteAfter 30d, tmp archiveAfter 1d/deleteAfter 2d, runOn [run, open, runs], throttle 1h), and trailstep init writes the explicit defaults without prompting while preserving existing values; per-workflow overrides live under storage.lifecycle.workflows.',
  "  trailstep run, trailstep open, and trailstep runs automatically run the same storage sweep when enabled and their entry matches runOn, throttled by throttle (or false) through registered .trailstep/.storage-lifecycle.json state and a non-blocking atomic .trailstep/.storage-lifecycle.lock (dead-owner, malformed-after-5s-grace, and live-owner-older-than-24h locks are reclaimed; live fresh contention skips); enabled: false or per-field false opts out, and cleanup failures warn on stderr in human mode without failing the command or changing machine JSON stdout; machine JSON runs keep stderr quiet.",
  "  Every sweep shares one action list covering runs (archived as standard .tar.gz payloads with a schema-version-2 sidecar manifest recording payloadFormat tar.gz, then deleted by retention), tmp entries under .trailstep/tmp (archived as .tar.gz or deleted by tmp policy while skipping live/pinned/non-terminal owners), stray unregistered .trailstep entries reclaimed after a 1h grace window into .trailstep/tmp/reclaimed/<timestamp>-<name>, TrailStep-owned legacy MCP tool JSON and stale .trailstep/mcp/.cursor records, and terminal sessions older than 30d.",
  "  trailstep storage status reports hot, archived, and pinned runs plus tmp hot/archived, reclaimed, and pending action counts/breakdown; trailstep storage gc applies the configured lifecycle, bypasses the automatic throttle, and skips pinned runs or runs without positive terminal-event and ownership proof. If another sweep holds the lock, explicit storage gc prints that the sweep was skipped with no actions applied and exits 0; a lock acquisition error exits 1 with code storage_lifecycle_lock_error. With --json, storage status and storage gc emit one schemaVersion 1 JSON object (dry-run marks applied empty; lock contention emits skipped locked with empty arrays and exit 0), and configured storage.lifecycle.cleaners add per-ref plan/apply results rendered as [ref] summaries.",
  "  trailstep storage restore extracts the standard .tar.gz archive payload through staging, refuses to overwrite an existing hot run, rejects unsafe entries, and removes the archive copy after success.",
  "  trailstep storage pin/unpin operate on hot runs; restore archived runs before pinning or unpinning them.",
  "  trailstep storage delete removes hot or archived runs but refuses pinned runs, live owners, and malformed or unreadable lock data.",
  "  Each workflow run creates .trailstep/tmp/<runId> (under the project root even with a custom runs root), exposes its absolute path as TRAILSTEP_TMP_DIR to every agent invocation after provider env merge, and instructs agents to write ephemeral/scratch files only there; provider env cannot override TRAILSTEP_TMP_DIR.",
  "  Registered .trailstep top-level entries are .gitignore, config.json, config-local.json, runs/, tmp/, sessions/, worktrees/, mcp/, .storage-lifecycle.json, and .storage-lifecycle.lock; unregistered entries are a hygiene failure and the sweep reclaims them into .trailstep/tmp/reclaimed/<timestamp>-<name> after the 1h grace window.",
  "  Generated architecture gate outputs live under .mountain/arch/ (.mountain/arch/ and .mountain/arch-scorecard.json are gitignored; accepted .mountain/*.md, .mountain/arch.manifest.json, and .mountain/decisions/ stay tracked), and scratch-shaped folders (tmp, temp, scratch, scratchpad, work-orders, inputs, case-insensitive) are forbidden inside discovered src/ trees; node scripts/check-local-artifact-ignore.ts enforces these guards.",
  "",
  "Scheduling:",
  "  Project-scoped schedules live in .mountain/schedules.json (schemaVersion 1): each entry has a stable id, a CLI-resolvable workflow ref, a bounded input object, a simple interval duration such as 30m, 1h, 1d, or 1w (no cron expressions), and optional enabled (default true).",
  "  trailstep schedule list validates the schedule file schema only and reports definitions with last-run/due status; trailstep schedule add and trailstep schedule due resolve workflow refs and validate inputs fail-closed, and due pre-validates every due candidate before starting any.",
  "  trailstep schedule add and trailstep schedule remove rewrite .mountain/schedules.json atomically; trailstep schedule due starts due runs in the background through the CLI run path, skips disabled and active-run schedules, prevents overlapping starts with .mountain/schedules-state.lock, and starts at most 4 runs per invocation.",
  "  Schedule runtime state lives in .mountain/schedules-state.json and .mountain/schedules-state.lock (both gitignored); missing definitions or --dry-run start nothing and create no .mountain state, lock, or temp files.",
  "  There is no daemon or remote scheduler: invoke trailstep schedule due --json from external cron or CI, for example: */15 * * * * cd /path/to/project && trailstep schedule due --json",
  "",
  "Managed agent sessions:",
  "  trailstep opens agents.default[0] as a standalone inherited-stdio session; run trailstep init or trailstep agents if no default is configured.",
  "  trailstep <agent-or-provider> opens an unambiguous configured agent or provider shortcut; workflow-only refs still run workflows, and ambiguous bare names require explicit syntax.",
  "  trailstep open [agent-or-provider] is the canonical standalone session command and never runs workflows.",
  "  Standalone sessions are not workflow runs and write artifacts under .trailstep/sessions/<session-id>/.",
  "",
  "Agent provider defaults:",
  "  Omit a model override or reasoning/thinking override to use provider defaults.",
  '  Interactive prompts label this choice "Use provider default"; empty model overrides',
  "  in config are treated as omitted.",
  "  Thinking availability is provider-aware: Pi and Claude expose TrailStep-supported",
  "  levels; Codex omits max; Gemini currently has no confirmed thinking flag.",
  "  Pi model discovery is best-effort; TrailStep offers discovered choices when",
  "  available and falls back to manual entry without maintaining a hardcoded model catalog.",
  "",
  "Custom provider templates:",
  "  Working args may use {{promptFile}}, {{outputFile}}, {{model}}, and {{thinking}};",
  "  interactive args may also use {{prompt}} for inline prompt input.",
  "  Guard optional overrides with {{#model}} ... {{/model}} and",
  "  {{#thinking}} ... {{/thinking}} conditional blocks.",
  "  Unguarded {{model}} or {{thinking}} placeholders error when that override is absent.",
  "",
  "Workflow refs:",
  "  ./workflow.ts#reviewWorkflow      direct local TypeScript file export",
  "  ./workflows#takeItAway            direct local source directory export",
  "  ./workflow.mjs                    direct local workflow file",
  "  project/review                    registered project workflow",
  "  global/cleanup                    registered global workflow",
  "  @acme/workflows#release           bundle manifest workflow",
  "  @acme/workflows:releaseWorkflow   legacy package export compatibility",
  "  flow://<name>                     saved project flow from .mountain/flows/<name>.json",
  "  pipe://<base64url>                unsaved pipe composition over resolvable refs",
].join("\n");

export class CliUsageError extends Error {
  readonly reason: string;

  constructor(message: string) {
    super(`${message}\n\n${usageText}`);
    this.name = "CliUsageError";
    this.reason = message;
  }
}

export interface TrailStepCliIo {
  writeLine: (line: string) => void;
  writeError: (line: string) => void;
  /** Whether stdout is an interactive terminal (controls redraw escapes). */
  isTTY?: boolean;
}

export interface TrailStepCliPrompts {
  text: (prompt: string) => Promise<string>;
  select: (prompt: string, choices: readonly string[]) => Promise<string>;
  multiSelect?: (prompt: string, choices: readonly string[]) => Promise<readonly string[]>;
  confirm?: (prompt: string) => Promise<boolean>;
}

export interface PackageCommandRequest {
  command: string;
  args: readonly string[];
  cwd: string;
}

export interface PackageCommandResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

export type PackageCommandRunner = (
  request: PackageCommandRequest,
) => Promise<PackageCommandResult>;

type ProviderBinaryResolver = (binary: string, context: CliCommandContext) => Promise<boolean>;

export interface CliCommandContext {
  cwd: string;
  homeDir?: string;
  io: TrailStepCliIo;
  /** Caller abort signal (used by long-running watch to return a snapshot). */
  signal?: AbortSignal;
  prompts?: TrailStepCliPrompts;
  eventSink?: (event: Event) => void | Promise<void>;
  env?: Record<string, string | undefined>;
  providerBinaryResolver?: ProviderBinaryResolver;
  processRunner?: InteractiveProcessRunner;
  agentSessionTerminalRunner?: InteractiveProcessRunner;
  workingAgentProcessRunner?: WorkingAgentProcessRunner;
  skillsCliResolver?: SkillsCliResolver;
  skillsCliProcessRunner?: SkillsCliProcessRunner;
  runNameClock?: () => Date;
  runNameRandomSuffix?: () => string;
  packageCommandRunner?: PackageCommandRunner;
  deprecationManifest?: readonly TrailStepDeprecationEntry[];
}

export interface CliCommand<TArgs> {
  name: string;
  parseArgs(argv: readonly string[]): TArgs;
  run(args: TArgs, context: CliCommandContext): Promise<number>;
}
