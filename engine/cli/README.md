# @trailstep/cli

`@trailstep/cli` provides the `trailstep` command for initializing TrailStep config, configuring agent providers, registering workflows, running workflows, continuing interactive steps, retrying failed runs, and managing package-backed workflow registrations.

## Install

Install globally if you want a `trailstep` command everywhere:

```bash
npm install --global @trailstep/cli
```

Or keep it project-local:

```bash
npm install --save-dev @trailstep/cli
npx trailstep --help
```

Use the equivalent command for your package manager if you use `pnpm`, `yarn`, or `bun`.

## Quick start

Prerequisite: install a CLI coding agent. TrailStep has been tested most heavily with Pi and Claude Code, so they currently have the best support.

```bash
trailstep init
trailstep
trailstep open claude
trailstep add @mountains/flows@latest
trailstep workflows
trailstep project/grill-it-away
```

Use the interactive prompts to choose project scope, configure your agent/provider, install the TrailStep usage skill, and select workflows. Registered workflows let supported coding agents discover and invoke workflows from the agent UI through the installed skills and MCP integrations.

<details>
<summary>Scriptable setup</summary>

```bash
trailstep init --scope project --install-skill
trailstep add @mountains/flows@latest --scope project --workflow "*" --yes
trailstep workflows
```

</details>

## Provider commands

Register a provider package or local manifest:

```bash
trailstep providers add <path-or-package>
trailstep providers add @trailstep/provider-pi --scope project
trailstep providers add ./providers/my-agent.trailstep-provider.json --scope project
trailstep providers inspect <path-or-package>
trailstep providers test pi --scope project
```

Hook-based provider packages may execute provider package code, so they should be trusted like installed npm dependencies. Use `trailstep providers test` as the safe verification path before using a provider in workflows.

### Declaring hygiene flags

Provider manifests may declare a `hygiene` block mapping execution fields — `tools`, `skills`, `mcp`, `extensions`, `contextFiles` — to the provider CLI's real argv flags (excerpt; other manifest fields unchanged):

```json
{
  "schemaVersion": 1,
  "id": "my-agent",
  "displayName": "My Agent",
  "hygiene": {
    "tools": { "flag": "--allowed-tools" },
    "skills": { "disableFlag": "--disable-skills" },
    "mcp": { "disableFlag": "--no-mcp" }
  }
}
```

`flag` is a value flag rendered as `flag value` (an explicit tools allowlist, or one named skill); `disableFlag` renders when the execution block suppresses that capability, and `skills` accepts both so non-empty lists load skills while an empty list disables discovery. Flags are split on whitespace into separate argv entries (`-c key=value` renders as `-c`, `key=value`); prefer the single-token `--flag=value` form for values. Omit any capability the CLI does not support per run — an omitted capability renders nothing (graceful no-op); never declare a guessed flag. Back-compat rule: manifest loaders ignore unknown keys, so `trailstep providers add` and `trailstep providers inspect` succeed even when a manifest carries keys the installed version does not read yet; unknown entries are skipped, never rejected.

## Execution settings

The TrailStep config can carry an `execution` block that controls the whole
execution (hygiene) context of agent steps, globally and per workflow:

```jsonc
{
  "settings": {
    "execution": { "contextFiles": true }
  },
  "workflows": {
    "delegate": {
      "settings": {
        "execution": { "skills": ["trst-delegate"], "mcp": true }
      }
    }
  }
}
```

The block has the same shape as the agent execution block: `tools`
(`"*"` or a list of tool names), `skills` (a list of skill names), `mcp`
(boolean), `extensions` (a list of extension paths) and `contextFiles`
(`true`, `false` or `"project-only"`).

Blocks are merged **field by field** with the workflow's own agent-role block,
in this precedence order: step execution > per-workflow config > global config >
agent role. A config block that names only `contextFiles` therefore changes only
that field and leaves the role's other fields alone, and an explicit `false`,
`[]` or `"project-only"` overrides the lower-precedence value. A workflow with
no block anywhere still renders no hygiene flags at all; a workflow whose only
block is a config block takes TrailStep's lean defaults for the fields the
config does not name. An invalid block fails fast, before any provider process
starts, with a diagnostic that names the config path (e.g.
`settings.execution.contextFiles must be a boolean ...`).

## Common commands

```bash
trailstep
trailstep help | --help | -h
trailstep <agent-or-provider>
trailstep open [agent-or-provider]
trailstep add <workflow-file-bundle-or-package> [--scope <local|project|global>] [--namespace <namespace>] [--name <name>] [--workflow <workflow>] [--force] [--yes] [--dry-run]
trailstep remove <namespace>/<name> [--scope <local|project|global>]
trailstep init [--scope <local|project|global>] [--install-skill | --no-install-skill]
trailstep agents
trailstep agents set <name> --provider <provider> [--model <model>] [--thinking <low|medium|high|xhigh|max>] --scope <local|project|global>
trailstep agents delete <name> --scope <local|project|global>
trailstep agents rename <old> <new> --scope <local|project|global>
trailstep agents explain <name> [--scope <local|project|global>]
trailstep agents explain <namespace>/<name> [--scope <local|project|global>]
trailstep providers [provider] [--scope <local|project|global>]
trailstep providers show [provider] [--scope <local|project|global>]
trailstep providers inspect <path-or-package>
trailstep providers add <path-or-package> [--scope <local|project|global>]
trailstep providers list [--scope <local|project|global>]
trailstep providers test <provider> [--scope <local|project|global>]
trailstep providers migrate [--scope <local|project|global>]
trailstep providers remove <provider> [--scope <local|project|global>]
trailstep workflows
trailstep workflows list [--query <q>] [--tag <tag>] [--limit <n>] [--cursor <c>] [--detail brief|full] [--json]
trailstep workflows describe <ref> [--json]
trailstep input-template <workflow-ref>
trailstep output <runNameOrRunDir> [--json] [--field <path>] [--message]
trailstep watch <runNameOrRunDir> [--json | --jsonl] [--since beginning] [--follow | --no-follow]
trailstep continue
trailstep continue <runNameOrRunDir>
trailstep continue --interactive-file <path> [--human-turns <n>]
trailstep continue --session-file <path> [--human-turns <n>]
trailstep continue --json-file <path> [--human-turns <n>]
trailstep continue --json '<json>' [--human-turns <n>]
trailstep answer <runNameOrRunDir> <waitId> [--json '<json>' | --json-file <path>] [--branch <branchId>] [--continue]
trailstep cancel <runNameOrRunDir> [--reason '<text>']
trailstep cancel <runNameOrRunDir> --clear
trailstep cancel [--reason '<text>']
trailstep doctor
trailstep update [--all | --project | --workflows | --workflow <name>] [--check] [--force] [--yes | --assume-yes]
trailstep <workflow-ref> [workflowRunName] [--input '<json>' | --input-file <path|->] [--set <path=value>] [--<input-key> <value>] [--json]
trailstep retry <workflow-ref> <runName> [--failed | --branch <branchId> | --fresh]
trailstep runs [--json]
trailstep mcp [--project <path>]
trailstep skill-check
trailstep storage status
trailstep storage gc [--dry-run]
trailstep storage restore <runId>
trailstep storage pin <runId>
trailstep storage unpin <runId>
trailstep storage delete <runId>
```

See the repository [CLI reference](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md) for the full command list and detailed behavior.

### Storage lifecycle limitations

`trailstep storage gc` archives or deletes terminal, unpinned runs according to `storage.lifecycle`. Two liveness limitations are intentionally accepted for now. First, the `run.lock` check and the archive/delete filesystem mutation are not atomic: a process can acquire the lock after the check but before the directory is renamed or removed, so a just-started run may still be archived or deleted. A future fix would hold an exclusive lifecycle lock across the mutation or make it a compare-and-swap rename. Second, lock liveness is pid-only: if a run process died and its pid was reused by an unrelated live process, the stale lock looks live and archive/delete is blocked indefinitely. There is no stale-lock escape in this version; a future fix would check process start time or a boot identifier, or require an explicit operator override.

## MCP server

`trailstep mcp` runs the TrailStep MCP server in the foreground over stdio, exposing registered workflows to MCP clients as `trst_*` tools. `trailstep add` generates per-workflow MCP tool JSONs under `.trailstep/mcp/`; any `trailstep update` that covers workflows (`--workflows`, `--workflow`, `--all`) rewrites the JSONs for every registered workflow; and `trailstep mcp` refreshes them at startup (stderr-only, non-fatal, disabled with `TRAILSTEP_MCP_STARTUP_REFRESH=0`) before the server loads them. Refresh prunes orphaned `trst_*.json` files owned by TrailStep (`generatedBy: "trailstep"`) and leaves foreign files alone; `trailstep update --workflows --check` reports stale or orphaned files without writing and exits non-zero when any entry is stale or orphaned. Never hand-edit generated `.trailstep/mcp` artifacts. `trailstep init` and `trailstep add` also offer to register the server with your coding agent. pi is registered by writing pi's `mcp.json` entry directly (project/local scope: `<project>/.pi/mcp.json`; global scope: `$PI_CODING_AGENT_DIR` or `~/.pi/agent/mcp.json`) so pi's `exposure` / `toolExposure` profile can be applied, and every other coding agent is registered via `add-mcp`.

See the [CLI reference - MCP server section](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md#mcp-server) for the tool inventory, the `mcp.perWorkflowTools` list/fallback mode, registration scopes, and MCP-related environment variables.

## Managed agent sessions

Use `trailstep` or `trailstep open` to open the first configured default target, `agents.default[0]`, as a standalone coding-agent session in the current project:

```bash
trailstep
trailstep open
```

Open a named configured agent, such as a reviewer target configured with `trailstep agents`:

```bash
trailstep open reviewer
trailstep reviewer
```

Open a registered provider shortcut ephemerally when you do not need a named config entry:

```bash
trailstep open claude
trailstep claude
```

Standalone sessions are not workflow runs and do not create workflow steps. They write generated artifacts under `.trailstep/sessions/<session-id>/`, including `session.json` and `launch-prompt.md`. The MVP launches providers through the inherited-stdio terminal backend, uses only the first configured target for an agent entry, does not capture transcripts, and does not yet provide node-pty, send-input, or multi-session management. TrailStep injects managed-session guidance as a hidden/system prompt where a provider supports it; otherwise the session metadata records the visible prompt fallback.

## Workflow refs

TrailStep accepts these workflow reference forms:

```bash
trailstep ./workflow.ts#reviewWorkflow --input-file input.json
printf '%s\n' '{"request":"review this"}' | trailstep ./workflow.ts#reviewWorkflow --input-file -
trailstep project/review
trailstep global/cleanup
trailstep @acme/workflows#release
```

Use direct refs while developing, registered refs for stable project/user workflows, and bundle refs for workflows exposed by installed packages.

## Package-backed workflows

`trailstep add` can install and register workflows from npm packages or explicit GitHub specs:

```bash
trailstep add @mountains/flows@latest --scope project --workflow "*" --dry-run
trailstep add @mountains/flows@latest --scope project --workflow "*" --yes
trailstep add github:acme/trailstep-workflows --scope project --workflow review --yes
```

TrailStep detects the target package manager from lockfiles or the `packageManager` field and defaults to `npm` only when neither is present.

## Scopes

- `local`: private to this checkout/machine.
- `project`: shared project config; recommended for team workflows.
- `global`: user-wide config and personal workflows.

See [Scopes and config](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md#scopes) for details.

## Run artifacts

Workflow runs write `.trailstep/runs/<runName>/` directories for inspection and replay. Standalone managed agent sessions write `.trailstep/sessions/<session-id>/` instead and are not workflow runs. Set `TRAILSTEP_RUNS_ROOT` to override the runs root for a command/session. Treat generated artifact directories as output; do not manually edit them to recover workflow state.
