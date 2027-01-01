/**
 * The single source for the CLI command surface.
 *
 * Every command has one entry here: where its implementation lives, the
 * dispatch shape the registry matches, the flags it documents, and its help
 * usage lines. The registry derives lookup from these entries, `usageText`
 * renders the usage block from them, `KNOWN_SUBCOMMANDS` derives from their
 * literals, and tests compare README and packaged-skill command lists against
 * the same block. Adding or changing a command, flag, placement, or usage line
 * without updating this catalog fails the drift guards.
 */

interface CommandFlagSpec {
  readonly booleanFlags: readonly string[];
  readonly valueFlags: readonly string[];
  readonly equalsValueFlags?: readonly string[];
  readonly rejectOptionLikeValueFlags?: readonly string[];
  readonly rejectedFlags?: Readonly<Record<string, string>>;
}

export const AGENTS_SCOPE_VALUE_FLAGS = ["--scope"] as const;
export const CONTINUE_MODE_VALUE_FLAGS = [
  "--interactive-file",
  "--session-file",
  "--json-file",
  "--json",
] as const;

/**
 * Canonical flag definitions owned by the catalog. Parsers import these lists
 * so the documented flags and accepted flags have one home.
 */
export const COMMAND_FLAG_SPECS = {
  open: { booleanFlags: [], valueFlags: [] },
  add: {
    booleanFlags: ["--force", "--yes", "--dry-run"],
    valueFlags: ["--scope", "--namespace", "--name", "--workflow"],
  },
  remove: {
    booleanFlags: [],
    valueFlags: ["--scope"],
  },
  init: {
    booleanFlags: ["--install-skill", "--no-install-skill", "--yes"],
    valueFlags: ["--scope"],
  },
  agents: {
    booleanFlags: [],
    valueFlags: ["--provider", "--model", "--thinking", "--scope"],
  },
  providers: {
    booleanFlags: [],
    valueFlags: ["--scope"],
  },
  workflows: {
    booleanFlags: ["--json"],
    valueFlags: ["--query", "--tag", "--limit", "--cursor", "--detail"],
  },
  "input-template": { booleanFlags: [], valueFlags: [] },
  output: {
    booleanFlags: ["--json", "--message"],
    valueFlags: ["--field"],
  },
  watch: {
    booleanFlags: ["--json", "--jsonl", "--follow", "--no-follow", "--progress-jsonl"],
    valueFlags: ["--since", "--verbosity", "--wait-for", "--max-wait-ms", "--cursor"],
  },
  continue: {
    booleanFlags: ["--background", "--machine-json"],
    valueFlags: [...CONTINUE_MODE_VALUE_FLAGS, "--human-turns"],
  },
  answer: {
    booleanFlags: ["--continue", "--machine-json"],
    valueFlags: ["--branch", "--json", "--json-file"],
  },
  cancel: {
    booleanFlags: ["--clear"],
    valueFlags: ["--reason"],
  },
  doctor: { booleanFlags: [], valueFlags: [] },
  update: {
    booleanFlags: ["--all", "--project", "--workflows", "--force", "--yes", "--assume-yes"],
    valueFlags: ["--workflow"],
  },
  run: {
    booleanFlags: ["--json"],
    valueFlags: ["--input", "--input-file", "--set"],
    rejectedFlags: {
      "--resume":
        "Legacy --resume is no longer supported. Use trailstep retry <workflow-ref> <runName> instead.",
    },
  },
  pipe: {
    booleanFlags: ["--json", "--force"],
    valueFlags: ["--input", "--input-file", "--set", "--save"],
  },
  retry: {
    booleanFlags: ["--failed", "--fresh"],
    valueFlags: ["--branch"],
    equalsValueFlags: ["--branch"],
    rejectOptionLikeValueFlags: ["--branch"],
  },
  ps: {
    booleanFlags: ["--json", "--all", "--watch"],
    valueFlags: ["--interval-ms"],
  },
  runs: {
    booleanFlags: ["--json"],
    valueFlags: [],
  },
  mcp: {
    booleanFlags: [],
    valueFlags: ["--project"],
  },
  "skill-check": { booleanFlags: [], valueFlags: [] },
  storage: {
    booleanFlags: ["--dry-run", "--json"],
    valueFlags: [],
  },
  schedule: {
    booleanFlags: ["--json", "--dry-run", "--disabled"],
    valueFlags: ["--workflow", "--every", "--input", "--now"],
  },
} as const satisfies Record<string, CommandFlagSpec>;

export type CatalogCommandLiteral = keyof typeof COMMAND_FLAG_SPECS;

const INVOCATION_USAGE_LINES = [
  "trailstep",
  "trailstep help | --help | -h",
  "trailstep <agent-or-provider>",
] as const;

type CommandCatalogDispatchKind = "literal" | "single-token" | "fallback";

interface CommandCatalogServedEntry {
  readonly token: string;
  readonly doorPath: string;
}

interface CommandCatalogEntry {
  readonly literal: CatalogCommandLiteral;
  readonly commandName: string;
  readonly folder: string;
  readonly doorPath: string;
  readonly dispatch: CommandCatalogDispatchKind;
  readonly serves?: readonly CommandCatalogServedEntry[];
  readonly flags: CommandFlagSpec;
  readonly usage: readonly string[];
}

/**
 * Command order is the help/README order. `run` is the fallback dispatcher
 * entry: its literal is the reserved `run` token and every unknown token falls
 * through to the same implementation.
 */
export const COMMAND_CATALOG = [
  {
    literal: "open",
    commandName: "open",
    folder: "run-lifecycle/open",
    doorPath: "run-lifecycle/open/open.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.open,
    usage: ["trailstep open [agent-or-provider]"],
  },
  {
    literal: "add",
    commandName: "add",
    folder: "workflow-library/add",
    doorPath: "workflow-library/add/dispatch/dispatch.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.add,
    usage: [
      "trailstep add <workflow-file-bundle-or-package> [--scope <local|project|global>] [--namespace <namespace>] [--name <name>] [--workflow <workflow>] [--force] [--yes] [--dry-run]",
    ],
  },
  {
    literal: "remove",
    commandName: "remove",
    folder: "workflow-library/remove",
    doorPath: "workflow-library/remove/remove.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.remove,
    usage: ["trailstep remove <namespace>/<name> [--scope <local|project|global>]"],
  },
  {
    literal: "init",
    commandName: "init",
    folder: "project-maintenance/init",
    doorPath: "project-maintenance/init/init.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.init,
    usage: [
      "trailstep init [--scope <local|project|global>] [--install-skill | --no-install-skill] [--yes]",
    ],
  },
  {
    literal: "agents",
    commandName: "agents",
    folder: "integrations/agents",
    doorPath: "integrations/agents/dispatch/dispatch.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.agents,
    usage: [
      "trailstep agents",
      "trailstep agents set <name> --provider <provider> [--model <model>] [--thinking <low|medium|high|xhigh|max>] --scope <local|project|global>",
      "trailstep agents delete <name> --scope <local|project|global>",
      "trailstep agents rename <old> <new> --scope <local|project|global>",
      "trailstep agents explain <name> [--scope <local|project|global>]",
      "trailstep agents explain <namespace>/<name> [--scope <local|project|global>]",
    ],
  },
  {
    literal: "providers",
    commandName: "providers",
    folder: "integrations/providers",
    doorPath: "integrations/providers/dispatch/dispatch.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.providers,
    usage: [
      "trailstep providers [provider] [--scope <local|project|global>]",
      "trailstep providers show [provider] [--scope <local|project|global>]",
      "trailstep providers inspect <path-or-package>",
      "trailstep providers add <path-or-package> [--scope <local|project|global>]",
      "trailstep providers list [--scope <local|project|global>]",
      "trailstep providers test <provider> [--scope <local|project|global>]",
      "trailstep providers migrate [--scope <local|project|global>]",
      "trailstep providers remove <provider> [--scope <local|project|global>]",
    ],
  },
  {
    literal: "workflows",
    commandName: "workflows",
    folder: "workflow-library/workflows",
    doorPath: "workflow-library/workflows/workflows.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.workflows,
    usage: [
      "trailstep workflows",
      "trailstep workflows list [--query <q>] [--tag <tag>] [--limit <n>] [--cursor <c>] [--detail brief|full] [--json]",
      "trailstep workflows describe <ref> [--json]",
    ],
  },
  {
    literal: "input-template",
    commandName: "input-template",
    folder: "workflow-library/input-template",
    doorPath: "workflow-library/input-template/input-template.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS["input-template"],
    usage: ["trailstep input-template <workflow-ref>"],
  },
  {
    literal: "output",
    commandName: "output",
    folder: "run-lifecycle/output",
    doorPath: "run-lifecycle/output/output.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.output,
    usage: ["trailstep output <runNameOrRunDir> [--json] [--field <path>] [--message]"],
  },
  {
    literal: "watch",
    commandName: "watch",
    folder: "run-lifecycle/watch",
    doorPath: "run-lifecycle/watch/watch.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.watch,
    usage: [
      "trailstep watch <runNameOrRunDir> [--json | --jsonl] [--verbosity brief|normal|full] [--wait-for attention|terminal] [--max-wait-ms <n>] [--cursor <n>] [--since beginning] [--follow | --no-follow] [--progress-jsonl]",
    ],
  },
  {
    literal: "continue",
    commandName: "continue",
    folder: "run-control/continue",
    doorPath: "run-control/continue/continue.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.continue,
    usage: [
      "trailstep continue",
      "trailstep continue <runNameOrRunDir> [--background] [--machine-json]",
      "trailstep continue --interactive-file <path> [--human-turns <n>]",
      "trailstep continue --session-file <path> [--human-turns <n>]",
      "trailstep continue --json-file <path> [--human-turns <n>]",
      "trailstep continue --json '<json>' [--human-turns <n>]",
    ],
  },
  {
    literal: "answer",
    commandName: "answer",
    folder: "run-control/answer",
    doorPath: "run-control/answer/answer.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.answer,
    usage: [
      "trailstep answer <runNameOrRunDir> <waitId> [--json '<json>' | --json-file <path>] [--branch <branchId>] [--continue] [--machine-json]",
    ],
  },
  {
    literal: "cancel",
    commandName: "cancel",
    folder: "run-control/cancel",
    doorPath: "run-control/cancel/cancel.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.cancel,
    usage: [
      "trailstep cancel <runNameOrRunDir> [--reason '<text>']",
      "trailstep cancel <runNameOrRunDir> --clear",
      "trailstep cancel [--reason '<text>']",
    ],
  },
  {
    literal: "doctor",
    commandName: "doctor",
    folder: "project-maintenance/doctor",
    doorPath: "project-maintenance/doctor/doctor.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.doctor,
    usage: ["trailstep doctor"],
  },
  {
    literal: "update",
    commandName: "update",
    folder: "project-maintenance/update",
    doorPath: "project-maintenance/update/dispatch/dispatch.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.update,
    usage: [
      "trailstep update [--all | --project | --workflows | --workflow <name>] [--force] [--yes | --assume-yes]",
    ],
  },
  {
    literal: "run",
    commandName: "run-or-open",
    folder: "run-lifecycle/run-or-open",
    doorPath: "run-lifecycle/run-or-open/run-or-open.ts",
    dispatch: "fallback",
    serves: [{ token: "run", doorPath: "run-lifecycle/run/run.ts" }],
    flags: COMMAND_FLAG_SPECS.run,
    usage: [
      "trailstep <workflow-ref> [workflowRunName] [--input '<json>' | --input-file <path|->] [--set <path=value>] [--<input-key> <value>] [--json]",
    ],
  },
  {
    literal: "pipe",
    commandName: "pipe",
    folder: "run-lifecycle/pipe",
    doorPath: "run-lifecycle/pipe/pipe.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.pipe,
    usage: [
      "trailstep pipe \"<ref> | <ref> [| ...]\" [--input '<json>' | --input-file <path|->] [--set <path=value>] [--<input-key> <value>] [--save <name>] [--force] [--json]",
    ],
  },
  {
    literal: "retry",
    commandName: "retry",
    folder: "run-lifecycle/retry",
    doorPath: "run-lifecycle/retry/retry.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.retry,
    usage: ["trailstep retry <workflow-ref> <runName> [--failed | --branch <branchId> | --fresh]"],
  },
  {
    literal: "ps",
    commandName: "ps",
    folder: "run-lifecycle/ps",
    doorPath: "run-lifecycle/ps/ps.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.ps,
    usage: ["trailstep ps [--json] [--all] [--watch] [--interval-ms <n>]"],
  },
  {
    literal: "runs",
    commandName: "runs",
    folder: "run-lifecycle/runs",
    doorPath: "run-lifecycle/runs/runs.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.runs,
    usage: ["trailstep runs [--json]"],
  },
  {
    literal: "mcp",
    commandName: "mcp",
    folder: "integrations/mcp",
    doorPath: "integrations/mcp/mcp.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.mcp,
    usage: ["trailstep mcp [--project <path>]"],
  },
  {
    literal: "skill-check",
    commandName: "skill-check",
    folder: "integrations/skill-check",
    doorPath: "integrations/skill-check/skill-check.ts",
    dispatch: "single-token",
    flags: COMMAND_FLAG_SPECS["skill-check"],
    usage: ["trailstep skill-check"],
  },
  {
    literal: "storage",
    commandName: "storage",
    folder: "project-maintenance/storage",
    doorPath: "project-maintenance/storage/storage.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.storage,
    usage: [
      "trailstep storage status [--json]",
      "trailstep storage gc [--dry-run] [--json]",
      "trailstep storage restore <runId>",
      "trailstep storage pin <runId>",
      "trailstep storage unpin <runId>",
      "trailstep storage delete <runId>",
    ],
  },
  {
    literal: "schedule",
    commandName: "schedule",
    folder: "project-maintenance/schedule",
    doorPath: "project-maintenance/schedule/schedule.ts",
    dispatch: "literal",
    flags: COMMAND_FLAG_SPECS.schedule,
    usage: [
      "trailstep schedule list [--json]",
      "trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>'] [--disabled]",
      "trailstep schedule remove <id>",
      "trailstep schedule due [--dry-run] [--now <iso>] [--json]",
    ],
  },
] as const satisfies readonly CommandCatalogEntry[];

/** The README/help/skill command surface, in canonical order. */
export function commandUsageLines(): readonly string[] {
  return [...INVOCATION_USAGE_LINES, ...COMMAND_CATALOG.flatMap((entry) => entry.usage)];
}
