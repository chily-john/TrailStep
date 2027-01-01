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
trailstep add @mountain/flows@latest
trailstep workflows
trailstep project/grill-it-away
```

Use the interactive prompts to choose project scope, configure your agent/provider, install the TrailStep usage skill, and select workflows. Registered workflows let supported coding agents discover and invoke workflows from the agent UI through the installed skills and MCP integrations. `trailstep init` always writes the explicit default `storage.lifecycle` block (`enabled: true`, `archiveAfter: "7d"`, `deleteAfter: "30d"`, `tmp: { archiveAfter: "1d", deleteAfter: "2d" }`, `runOn: ["run", "open", "runs"]`, `throttle: "1h"`) into the chosen scope without prompting for a storage opt-in question, filling missing defaults without overwriting existing lifecycle values. For scriptable or non-TTY runs, `trailstep init --yes` defaults scope to `local`, configures one default agent from the official `@trailstep/provider-claude` package with provider-default model and thinking, skips skill installation unless `--install-skill` is passed, prints the manual MCP registration command without prompting, and appends a default agent target on each run; without `--yes`, `trailstep init` requires an interactive terminal.

<details>
<summary>Scriptable setup</summary>

```bash
trailstep init --scope project --install-skill --yes
trailstep add @mountain/flows@latest --scope project --workflow "*" --yes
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
trailstep init [--scope <local|project|global>] [--install-skill | --no-install-skill] [--yes]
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
trailstep watch <runNameOrRunDir> [--json | --jsonl] [--verbosity brief|normal|full] [--wait-for attention|terminal] [--max-wait-ms <n>] [--cursor <n>] [--since beginning] [--follow | --no-follow] [--progress-jsonl]
trailstep continue
trailstep continue <runNameOrRunDir> [--background] [--machine-json]
trailstep continue --interactive-file <path> [--human-turns <n>]
trailstep continue --session-file <path> [--human-turns <n>]
trailstep continue --json-file <path> [--human-turns <n>]
trailstep continue --json '<json>' [--human-turns <n>]
trailstep answer <runNameOrRunDir> <waitId> [--json '<json>' | --json-file <path>] [--branch <branchId>] [--continue] [--machine-json]
trailstep cancel <runNameOrRunDir> [--reason '<text>']
trailstep cancel <runNameOrRunDir> --clear
trailstep cancel [--reason '<text>']
trailstep doctor
trailstep update [--all | --project | --workflows | --workflow <name>] [--force] [--yes | --assume-yes]
trailstep <workflow-ref> [workflowRunName] [--input '<json>' | --input-file <path|->] [--set <path=value>] [--<input-key> <value>] [--json]
trailstep pipe "<ref> | <ref> [| ...]" [--input '<json>' | --input-file <path|->] [--set <path=value>] [--<input-key> <value>] [--save <name>] [--force] [--json]
trailstep retry <workflow-ref> <runName> [--failed | --branch <branchId> | --fresh]
trailstep ps [--json] [--all] [--watch] [--interval-ms <n>]
trailstep runs [--json]
trailstep mcp [--project <path>]
trailstep skill-check
trailstep storage status [--json]
trailstep storage gc [--dry-run] [--json]
trailstep storage restore <runId>
trailstep storage pin <runId>
trailstep storage unpin <runId>
trailstep storage delete <runId>
trailstep schedule list [--json]
trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>'] [--disabled]
trailstep schedule remove <id>
trailstep schedule due [--dry-run] [--now <iso>] [--json]
```

See the repository [CLI reference](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md) for the full command list and detailed behavior.

### Storage lifecycle

`storage.lifecycle` config uses duration strings or `false` per field: `archiveAfter` (default `7d`) archives terminal runs, `deleteAfter` (default `30d`) deletes hot or archived runs, and `tmp.archiveAfter`/`tmp.deleteAfter` default to `1d`/`2d`. `enabled` defaults to `true`; `enabled: false` disables the lifecycle globally, and a per-field `false` opts that action out. The earlier `compressAfter` key was renamed to `archiveAfter` and is rejected with a diagnostic. `runOn` defaults to `["run", "open", "runs"]`, `throttle` (duration string or `false`) defaults to `1h`, and per-workflow retention overrides live under `storage.lifecycle.workflows`. Built-in defaults live in core policy resolution, so a project with no config file gets the default effective behavior and `trailstep storage gc` delegates to the same core resolver.

`trailstep run`, `trailstep open`, and `trailstep runs` automatically run the same core sweep when enabled and the entry matches `runOn` (default all three). Automatic sweeps are throttled through the registered machine-local `.trailstep/.storage-lifecycle.json` state file, and a non-blocking `.trailstep/.storage-lifecycle.lock` prevents concurrent triggers from sweeping twice. The lock publishes a complete owner JSON atomically, reclaims dead-owner locks, treats malformed/unreadable locks as stale only after a 5-second grace, and treats a live-pid lock older than 24 hours as stale so a recycled pid cannot block forever; a live fresh lock makes a concurrent trigger skip, and the lock is removed in `finally` with an ownership-checked nonce comparison. The throttle state is re-checked under the lock so a trigger that waited through contention does not sweep a second time. Automatic cleanup is best-effort: warnings and failures go to stderr and never fail the command or alter `--json` stdout. Explicit `trailstep storage gc` bypasses the throttle, uses the same non-blocking lock, and records its own outcome state; `storage gc --dry-run` bypasses throttle as well and keeps built-in plan actions non-destructive; configured cleaners receive plan mode as a contract requirement rather than OS-sandbox enforcement (a third-party cleaner child process runs local code and must honor its own plan-mode contract). When another sweep holds the lock, explicit `trailstep storage gc` prints that the lifecycle sweep was skipped, applies no actions, and exits 0; a lock acquisition error fails with exit 1 and a distinct `storage_lifecycle_lock_error` code. `trailstep storage gc --dry-run` prints the planned action list and `trailstep storage gc` prints applied actions plus per-action failures/warnings while continuing the sweep; `trailstep storage status` additionally reports tmp hot entries, tmp archived entries, reclaimed entries, and pending action counts/breakdown.

The shared core planner/applier covers every class in one action list: runs, tmp entries under `.trailstep/tmp` (archived as `.tar.gz` or deleted by tmp policy, skipping live/pinned/non-terminal run owners), stray unregistered `.trailstep` entries (moved to `tmp/reclaimed/<timestamp>-<name>` after a 1h grace window), TrailStep-owned legacy MCP tool JSON and stale `.cursor` records, and terminal sessions older than 30 days. Watch cursor records under `.trailstep/mcp/.cursor` use the shared core parser/layout, and session records use the shared core schema/writer.

`trailstep storage gc` archives or deletes terminal, unpinned runs according to `storage.lifecycle`. Archived runs use standard gzip-compressed tar payloads (`.archive/<runId>.tar.gz`) with a schema-version-2 sidecar manifest recording `payloadFormat: "tar.gz"`; restore validates and extracts safely through staging and refuses to overwrite a hot run. Legacy JSON/base64 `.json.gz` archives are not supported or restorable (legacy schema version 1 manifests are reported as unsupported). Two liveness limitations are intentionally accepted for now. First, the `run.lock` check and the archive/delete filesystem mutation are not atomic: a process can acquire the lock after the check but before the directory is renamed or removed, so a just-started run may still be archived or deleted. A future fix would hold an exclusive lifecycle lock across the mutation or make it a compare-and-swap rename. Second, run-artifact lock liveness is pid-only: if a run process died and its pid was reused by an unrelated live process, the stale `run.lock` looks live and archive/delete is blocked indefinitely. There is no stale `run.lock` escape in this version; a future fix would check process start time or a boot identifier, or require an explicit operator override. (The machine-local lifecycle sweep lock is separate: it has the 24-hour live-pid age fallback and atomic ownership-checked reclaim described above.)

### Storage lifecycle cleaners

Project configuration may opt in explicit cleaners under `storage.lifecycle.cleaners`, an array of `{ ref, options?, timeoutMs? }` entries applied in declaration order after built-in actions. The config parser accepts only those three fields (unknown keys such as `argv`, `command`, `schedule`, `runOn` or `enabled` fail with path-specific diagnostics), validates `ref` with the core grammar `<module-or-package>#<export>` (no whitespace/control characters, absolute paths, URL schemes or `node_modules` segments), rejects duplicate refs, passes `options` as plain JSON, and requires `timeoutMs` to be a positive integer at most `600000` (default `60000`). Cleaner arrays replace wholesale across config scopes; there is no per-cleaner schedule and no auto-discovery.

A package advertises cleaners in `package.json` via `trailstep.cleaners`, mirroring `trailstep.workflows` (`<name>: "./<relative-module>#<exportName>"`). `@mountain/flows` declares `"cleaners": { "worktrees": "./dist/index.js#worktreesCleaner" }`, so `@mountain/flows#worktrees` resolves through the package manifest to the exported `worktreesCleaner` function from the built package entry. Relative refs resolve against the project root to a direct source module or a local package manifest; `.tsx` is rejected. Resolution failures are isolated as per-cleaner `resolution-error` results.

Each cleaner runs in a fresh Node child process (no shell; TypeScript modules use the `tsx` loader) with the request and result written to private temp files under `os.tmpdir()` — never `TRAILSTEP_TMP_DIR`, the project or `.trailstep` — removed in `finally`. The result is read with a 1 MiB cap and validated fail-closed with `parseStorageCleanerReport`; timeout, abort, non-zero exit/crash, missing/oversized result, invalid JSON and invalid reports become isolated outcomes (`timed-out`, `aborted`, `runtime-error`, `invalid-report`) and never abort built-in actions or later cleaners. Core collects one bounded run inventory per sweep and shares it between plan and apply requests: missing runs or `branches/` directories are normal empty/complete scans, non-regular/unreadable inputs, entry/deadline caps and branch-path truncation set `complete: false` with warnings (the worktree cleaner refuses deletions when inventory is incomplete), `runName` is hot-only from the bounded head of `workflow.started` (archives and legacy trails match by `runId`/stem, with new fallback starts including `runName` when available), and archive manifest scanning keeps its existing scan bounds. Durable state records bounded per-cleaner summaries (at most 100 refs) and aggregate failures; automatic sweeps emit cleaner failures as stderr warnings without failing the command.

`trailstep storage status [--json]` runs plan-mode cleaners and reports per-cleaner counts; `trailstep storage gc [--dry-run] [--json]` accepts flags in either order, rejects unsupported combinations such as `restore --json`, and emits one bare JSON object (`schemaVersion: 1`) with `planned`, `applied`, `failures`, `warnings` and `cleaners` (status carries `cleaners` too; dry-run has `dryRun: true` and empty `applied`; lock contention emits `{ skipped: "locked", ... }` with quiet stderr and exit 0). Dry-run honesty is layered: built-in plan actions are guaranteed non-mutating by core, while a third-party cleaner's `plan` mode is a contract obligation — the child process executes local code with no OS sandbox, so plan non-mutation is tested for in-repo/fixture cleaners rather than enforced.

## Schedules

`trailstep schedule` manages project-scoped, externally triggered schedules. There is no background daemon or remote scheduler: cron or CI invokes `trailstep schedule due` and the command returns promptly after starting due runs in the background through the existing CLI run path.

Schedule definitions live in `.mountain/schedules.json` (`schemaVersion: 1`):

```json
{
  "schemaVersion": 1,
  "schedules": [
    {
      "id": "generalization-review",
      "workflow": "@mountain/flows#projectReview",
      "every": "1d",
      "enabled": true,
      "input": {
        "family": "generalization",
        "scope": "Inspect project-owned flows in .mountain/flows for generalizable patterns."
      }
    }
  ]
}
```

Each schedule has a stable unique `id` (`^[a-z0-9][a-z0-9._-]{0,63}$`), a CLI-resolvable `workflow` ref, a bounded plain-object `input` (at most 16 KiB, validated against the workflow input schema), a simple deterministic interval `every` (duration string such as `30m`, `1h`, `1d`, or `1w`; at least 1 minute and at most 366 days; no cron expressions), and optional `enabled` (default `true`). Unknown fields, wrong types, invalid ids, invalid intervals, duplicate ids, or an unsupported `schemaVersion` fail closed with typed CLI errors (`schedules_invalid`, `schedules_unsupported_version`).

Commands (all accept `--json` for the shared machine contract):

```bash
trailstep schedule list [--json]
trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>'] [--disabled]
trailstep schedule remove <id> [--json]
trailstep schedule due [--dry-run] [--now <iso>] [--json]
```

- `list` validates the definitions schema only (it does not resolve workflow refs or validate workflow inputs) and reports each definition with `enabled`, optional `lastStartedAt`/`lastRunId`, `active`, and optional `nextDueAt`. Its `--json` payload is `{ schemaVersion: 1, path: ".mountain/schedules.json", schedules: [...] }`.
- `add` validates the id, duration and input JSON, resolves the workflow ref, validates the input against the resolved workflow input schema fail-closed, rejects duplicate ids (`schedule_exists`), and atomically rewrites `.mountain/schedules.json` (existing order preserved, new entry appended). `--disabled` stores `enabled: false`; `--json` returns the saved schedule definition.
- `remove <id>` rejects a missing file or id with `schedule_not_found`, atomically rewrites the file, and returns `{ removed: id }` in `--json` mode.
- `due` computes due schedules from the current clock or a strict `--now <iso>` override (`schedule_invalid_now` when invalid). A schedule is due when it has never started or `now >= lastStartedAt + interval`; disabled schedules are skipped, and due schedules whose `lastRunId` is still `active` are skipped as `active-run` without updating `lastStartedAt`. Every due candidate's workflow ref and input is pre-validated before any run starts, so one invalid candidate fails the invocation with nothing started. Due candidates are processed in deterministic id order and at most 4 runs start per invocation (extra due candidates are reported as skipped `max-starts`). Each start generates a run name, spawns the detached CLI run path (`node <cliEntry> <workflowRef> <runName> --input <json>`), records `lastStartedAt`/`lastRunId`, and returns promptly. `--json` returns `{ now, dryRun, due, started, skipped, nextDue }` (plus bounded `warnings` when state was recovered). `--dry-run` starts nothing, writes no state, and acquires no lock.
- Missing `.mountain/schedules.json` is treated as empty definitions by `list` and `due` (exit 0, empty report) and neither command creates `.mountain/`, state, lock, or temp files; `add` creates the directory and file with `schemaVersion: 1`.
- Runtime state lives in `.mountain/schedules-state.json` (`schemaVersion: 1`, per-schedule `lastStartedAt`/`lastRunId`) and overlap protection uses an atomic `.mountain/schedules-state.lock` with ownership-checked release, stale reclaim for dead pids, malformed locks after a 5-second grace, and live owners older than 24 hours. Both files and the atomic-write temp patterns `.mountain/schedules.json.*.tmp`, `.mountain/schedules-state.json.*.tmp`, and `.mountain/schedules-state.lock.*.tmp` are gitignored. Corrupt or unsupported state is recovered as empty with a bounded warning and rewritten on the next successful start; contention fails with `schedule_lock_error` and no duplicate starts.
- External cron/CI invocation example (no daemon):

```bash
*/15 * * * * cd /path/to/project && trailstep schedule due --json
```

Schedules can run any resolvable workflow. For the plantable review/retro loop, schedule `@mountain/flows#projectReview` (for example `family: "generalization"` or `"architecture"`) and `@mountain/flows#retro` with bounded inputs; see [`mountain/flows/README.md`](https://github.com/chily-john/trailstep/blob/main/mountain/flows/README.md) for their input and output contracts.

## Machine JSON contract

`--json` (and `--machine-json` for `answer`/`continue`, whose `--json` is an input value) uses one shared contract:

- **Success:** one bare JSON payload on stdout, exit `0`, no generic `{ok,data}` wrapper, and quiet stderr in machine mode.
- **Failure:** non-zero exit, empty stdout, and exactly one JSON object on stderr:
  `{"error":{"code":"<stable_snake_case>","message":"<one actionable sentence>","details":{...}}}`.
  `details` carries diagnostics, schema/template, suggestions, or other structured recovery data when useful. Codes reuse core failure codes where they exist (`validation_failed`, ...), with CLI codes such as `workflow_not_found`, `usage_error`, `input_error`, `config_error`, and `run_not_found`.
- **Exit codes:** `0` success (including watch normal stops and timeout snapshots), `1` generic command failure (usage, resolution, validation, runtime). Watch keeps command-specific `2` (crashed/stale) and `3` (unknown state). `error.code` is the canonical machine discriminator.
- **Saved-flow and pipe codes:** `saved_flow_invalid` (malformed/unknown-field/bad-name/unsafe descriptor, with `details.reason`), `saved_flow_not_found` (with bounded `details.suggestions` and `details.hint`), `saved_flow_exists` (overwrite refused without `--force`), `saved_flow_cycle` (self/nested cycle with `details.cycle`), `composition_ref_unresolved` (`details.ref`, `details.stepId`, `details.suggestions`/`details.cause`), `composition_boundary_invalid` (stage mapping/schema diagnostics), `composition_stage_failed` (`details.composition`, `details.stepId`, `details.ref`, optional `details.stageStatus: "blocked"|"cancelled"`, and bounded `details.failure`), and `pipe_ref_invalid` (malformed `pipe://<base64url>` payload with `details.reason`). `pipe --save` adds `savedFlow: {name, path}` to its success payload.
- **Streaming:** `--jsonl` streams raw NDJSON lines (watch events, no per-line wrapper); `--json` stays one JSON document.

`trailstep <workflow-ref> --json` validates the workflow input against its declared schema before creating a run and returns `{runId, runDir, status: "started", workflow}` only after the run starts. A validation failure returns `validation_failed` with `details.diagnostics` (`[{path,message}]`), `details.inputSchema`, and `details.exampleInput`, so the caller can fix and retry without an extra describe call. A runtime `Schema` without a plain-object `jsonSchema` fails closed with `invalid_workflow_schema` before any run is created (`inputSchema` is never `null`). An unknown workflow ref returns `workflow_not_found` with `details.suggestions` (close catalog matches and a hint to list).

## Workflow discovery and tags

`trailstep workflows` with no arguments keeps the interactive editor. The machine modes are:

```bash
trailstep workflows list [--query <q>] [--tag <tag>] [--limit <n>] [--cursor <c>] [--detail brief|full] [--json]
trailstep workflows describe <ref> [--json]
trailstep input-template <workflow-ref>
```

- `workflows list` returns **saved/registered** workflows only (the layered local/project/global registry), deterministically ordered by canonical ref. Normal catalogs fit in one page by default (`nextCursor: null`); `limit`/`cursor` paginate when needed (`cursor` is the opaque `nextCursor` from the previous page). `--query` matches case-insensitive tokens across `ref`, `name`, `description`, and `tags`; `--tag` filters an exact normalized tag.
- Entry fields: `ref` (the canonical string usable verbatim by describe/run), `name`, `description`, `tags?` (present only when non-empty), `hasInputs`, and `requiredInputs?` when `hasInputs: true`. `detail: "brief"` (default) returns these compact fields; `detail: "full"` additionally returns `inputSchema` and `exampleInput` for entries with `hasInputs: true`, so a narrow query can skip describe.
- When `.mountain/flows` exists, `workflows list` and `workflows describe` also include project-owned saved flows: `ref` is `flow://<name>`, `name` is `<name>` (the display name), `description` comes from the descriptor, and input metadata is derived from the descriptor `inputSchema` (required-only `exampleInput`; `{}`/`hasInputs: false` when there are no meaningful inputs). Saved entries carry no tags and sort with registered refs by canonical `ref`; malformed or cyclic descriptors fail closed instead of being skipped.
- `workflows describe <ref>` and `run` accept **any CLI-resolvable ref** (registered, package/bundle, direct file, saved `flow://<name>`, or `pipe://<base64url>`) through the same resolver; list is discovery, not an allowlist. `describe` returns the full entry: `ref`, `name`, `description`, `tags?`, `hasInputs`, and — when `hasInputs: true` — `requiredInputs`, `inputSchema`, and `exampleInput`. There is no `schemaKnown` field, and `inputSchema` is always an object when `hasInputs: true` (never `null`); a workflow whose runtime `Schema` lacks a plain-object `jsonSchema` fails closed with machine error `invalid_workflow_schema` on describe/list/run instead of claiming no inputs, and `input-template` fails closed with the same clear invalid-input-schema message (it has no machine JSON mode). `hasInputs: false` means call run with `{}` and skip describe.
- `hasInputs` is true only when the workflow declares an input schema (`input` JSON Schema or normalized `inputShape`) with meaningful properties; an empty schema/no properties counts as false. Schema derivation and `exampleInput` reuse the shared `workflowInputSchema` and `inputTemplateForWorkflow` helpers, which `input-template` also uses.
- Workflow definitions accept optional `tags?: readonly string[]`; TrailStep normalizes tags once (trim, lowercase, drop empties, dedupe, stable first-seen order) through the shared helper, and authoring, list, and describe return the normalized values. Descriptions without tags stay discoverable; tags are optional.

## Fleet overview

`trailstep ps` is the high-level fleet snapshot across all runs in the project. It derives states from the same core run summaries/classifier as `runs` and `watch`, sorts attention-needing runs first (`waiting`, `stale`, `unknown`), then `active` runs, and shows each run's workflow, current branch/step, pending waits, and last activity. Non-terminal runs show a compact branch/cell line so orchestrator fan-out is visible without reading Raw logs. Default output hides terminal history; `--all` includes terminal and archived runs. `--json` emits one snapshot (`generatedAt`, `counts`, `runs` with `runId`, `runDir`, `workflowId`, `state`, `attention`, `lastTimestamp`, `ownerPid?`, `branchCount`, `branches[]`, `waits[]`, `failure?`, `warnings?`). `--watch` redraws in place until interrupted; `--interval-ms <n>` sets the refresh interval (default `1000`). Use `trailstep watch <run>` for a blocking wait-for-attention call on one run.

## Watch

`trailstep watch <run>` is a blocking **wait-for-attention** call. One call returns only when the run is `waiting` (attention default), `terminal`, `crashed`, when the wait budget expires (`timedOut: true`), or on caller abort. It never returns merely because new events arrive.

```bash
trailstep watch <runNameOrRunDir> [--json | --jsonl]
  [--verbosity brief|normal|full] [--wait-for attention|terminal]
  [--max-wait-ms <n>] [--cursor <n>] [--since beginning]
  [--follow | --no-follow] [--progress-jsonl]
```

- **Return conditions:** `--wait-for attention` (default) stops on a pending wait, terminal, crashed, timeout, or abort; `--wait-for terminal` ignores pending waits and keeps blocking through waiting and newly appended events until terminal/crashed/timeout/abort, and a timeout while waiting returns a `waiting` snapshot with `waits[]` and `timedOut: true`.
- **Budget:** `--max-wait-ms` defaults to 240 minutes (`14400000` ms) and is honored as requested with no hidden ceiling. `0` or `--no-follow` is a single-shot snapshot; `--follow` is the default.
- **Payload (`--json`):** one snapshot with `state` (`started`, `in-progress`, `waiting`, `terminal`, `crashed`), `runId`, `sinceCursor`, `cursor`, `timedOut`, `lastEventType?`, `step?`, `requestedWaitMs`, `effectiveWaitMs` (matching the requested budget), `truncated` where applicable, and the state payload (`output`/`failure` for terminal, `waits[]` for waiting, `crash` for crashed, progress summary otherwise). A cancelled run may carry neither output nor failure. There is no redundant header or duplicate fields. When a readable `run.lock` exists for a crashed run, `crash` also reports `ownerPid` and `ownerAlive` (`ownerAlive` is a point-in-time PID liveness probe, so PID reuse can misreport a stale owner).
- **Verbosity:** `brief` (machine default) is the minimal actionable result with no event list/raw lines/digest details and is normally enough for the watch loop; `normal` adds a compact bounded transition/message digest (repeated message text is deduplicated while keeping the transition entry, each message is capped at 200 characters, and a terminal `workflow.completed` message is omitted when `output` already carries the result); `full` adds bounded raw JSONL event lines plus the base fields. Human `trailstep watch` defaults to compact transition logging with periodic still lines; `--verbosity full` restores verbose event logging.
- **Cursor/digest:** per-run cursors persist under `.trailstep/mcp/.cursor`; `--cursor <n>` overrides the persisted cursor and `--since beginning` replays from the start. Cursor advances only through consumed/reported data; brief/normal results include a bounded digest of events/transitions rather than silently swallowing them, while full returns raw lines subject to bounded caps.
- **Streams:** `--jsonl` remains the raw event NDJSON stream; `--json` is one final snapshot document with quiet stderr except errors and `--progress-jsonl` lines. `--progress-jsonl` emits advisory progress NDJSON objects (type `progress`, state, lastEventType, step, elapsedMs) on stderr while stdout carries the final result; progress lines never replace the final result, and errors remain one `{error:...}` object.
- **Exit codes:** `0` for terminal, waiting (attention), timeout snapshot, or abort; `2` when the run crashed (no live `run.lock` owner or stale owner — including an empty event trail with no live owner, reported as `crash.code: "no-live-process"`); `3` when run state is unknown (for example a pending cancellation with no live owner, or an incomplete trail scan — `crash.code: "unknown-run-state"`). `1` is reserved for generic command failures such as a missing run. Stop reasons go to stderr.

## MCP server

`trailstep mcp` runs the TrailStep MCP server in the foreground over stdio. The server exposes exactly seven static tools (`trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`, `trst_list_runs`, `trst_watch`, `trst_answer`, `trst_resume`) and is a thin wrapper that spawns this CLI machine contract. Per-workflow `.trailstep/mcp/trst_<id>.json` tool generation and refresh are retired; startup cleanup removes only legacy `trst_*.json` files owned by TrailStep (`generatedBy: "trailstep"`) and preserves foreign files. A legacy per-workflow tool-mode config key is tolerated and ignored. `trailstep init` and `trailstep add` also offer to register the server with your coding agent. pi is registered by writing pi's `mcp.json` entry directly (project/local scope: `<project>/.pi/mcp.json`; global scope: `$PI_CODING_AGENT_DIR` or `~/.pi/agent/mcp.json`) so pi's `exposure` / `toolExposure` profile can be applied, and every other coding agent is registered via `add-mcp`. Re-running init/registration reconciles a pi entry in place only when it is recognizably TrailStep-managed: launched through a recognized TrailStep CLI layout (`.../@trailstep/cli/dist/index.js`, including global/pnpm installs, or the monorepo `.../engine/cli/dist/index.js`), a bare `trailstep` shim with no `TRAILSTEP_CLI_ENTRY` or one pointing at a recognized layout, or an entry with outdated exposure/description/tool exposure. It returns `updated` whenever the merged content changes (including command or env changes), skips rewriting semantically equal entries (ignoring formatting/key order), preserves non-managed pi fields and extra env vars, updates or removes the managed `TRAILSTEP_CLI_ENTRY`, and refuses genuinely foreign differently-configured entries or entries with malformed `env` under the same server name without modifying the file.

See the [CLI reference - MCP server section](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md#mcp-server) for the seven-tool inventory, the discovery/run/watch/answer/resume contract, registration scopes, and MCP-related environment variables.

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
trailstep flow://review-suite
trailstep pipe://<base64url>
```

Use direct refs while developing, registered refs for stable project/user workflows, bundle refs for workflows exposed by installed packages, `flow://<name>` for project-owned saved flows, and `pipe://<base64url>` for an unsaved pipe composition (the canonical encoded form persisted in `workflow-ref.json`).

## Saved flows and pipe compositions

Project-owned saved flows live in `.mountain/flows/<name>.json` as declarative JSON (`schemaVersion: 1`). No `.trailstep/config.json` registration is required or written. A saved flow is a sequential composition over resolvable workflow refs with optional deterministic `$from` boundary mappings:

```json
{
  "schemaVersion": 1,
  "description": "Runs bounded project-review passes over one shared scope.",
  "inputSchema": {
    "type": "object",
    "properties": { "scope": { "type": "string", "minLength": 1 } },
    "required": ["scope"],
    "additionalProperties": false
  },
  "steps": [
    {
      "id": "architecture",
      "use": "@mountain/flows#projectReview",
      "input": { "family": "architecture", "scope": { "$from": "input.scope" } }
    },
    {
      "id": "docs",
      "use": "@mountain/flows#projectReview",
      "input": { "family": "docs", "scope": { "$from": "input.scope" } }
    }
  ]
}
```

- Top-level fields are `schemaVersion` (must be `1`), optional non-empty `description`, optional `inputSchema` (plain JSON object schema), ordered `steps` (1–64 unique safe ids `^[a-z0-9][a-z0-9_-]{0,63}$`), and optional `output`. Unknown fields, unsafe names, duplicate/forward/unknown step references, malformed `$from` expressions, `pipe://` refs inside a descriptor, symlink/escape attempts, malformed JSON, and saved-flow cycles fail closed with typed errors.
- Step `input` maps are deterministic JSON: direct values are literals or explicit `{"$from": "input.path"}` / `{"$from": "steps.<id>.path"}` references to composition input or earlier step outputs (no eval, JS, shell, or template language). When a step omits `input`, pass-through applies: stage 1 receives the composition input and each later stage receives the previous stage output. When `output` is omitted the composition output is the final stage's output. Mapped stage inputs are validated against the resolved stage workflow's input schema without scalar coercion.
- `.mountain/flows` absent is a normal no-saved-flows state; a malformed or cyclic saved flow fails closed when listed, described, template-rendered, or resolved (never silently skipped). Saved flows are discoverable through `trailstep workflows list`/`describe`, `trailstep input-template flow://<name>`, `run`, `retry`, `continue`, and automatically through the MCP tools (`trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`) because those spawn this CLI.
- `trailstep pipe "<ref> | <ref> [| ...]"` splits the quoted expression in-process on literal `|` (never through a shell), trims segments, rejects empty segments/expressions, and runs the resulting sequential composition durably:

```bash
trailstep pipe "./workflows/a.mjs | ./workflows/b.mjs" --input '{"scope":"review docs"}'
trailstep pipe "@mountain/flows#projectReview | @mountain/flows#retro" --save review-then-retro --json
trailstep pipe "./workflows/a.mjs | ./workflows/b.mjs" --save combo --force
```

- `pipe` accepts the same input flags as `run` (`--input`, `--input-file`, `--set`, and `--<input-key> <value>` overrides) plus `--json`. Without `--save` it writes nothing to `.mountain/flows` and persists the canonical `pipe://<base64url>` workflow ref so `continue`/`retry` can resolve it.
- `--save <name>` validates the safe name, descriptor, refs, input, static stage-1 boundary and static saved-flow cycle/self-reference (including the proposed `<name>`) before touching the store; it refuses an existing target without `--force` (`saved_flow_exists`), writes atomically only after validation succeeds, then runs the saved flow with canonical ref `flow://<name>`. Invalid names/refs/inputs and cycle rejections leave no file and no run. A later runtime stage failure leaves the saved descriptor in place.

## Package-backed workflows

`trailstep add` can install and register workflows from npm packages or explicit GitHub specs:

```bash
trailstep add @mountain/flows@latest --scope project --workflow "*" --dry-run
trailstep add @mountain/flows@latest --scope project --workflow "*" --yes
trailstep add github:acme/trailstep-workflows --scope project --workflow review --yes
```

TrailStep detects the target package manager from lockfiles or the `packageManager` field and defaults to `npm` only when neither is present. `trailstep update --workflows --check` is retired and rejected as an unknown option; legacy TrailStep-owned MCP tool JSON cleanup happens on `trailstep mcp` startup.

## Scopes

- `local`: private to this checkout/machine.
- `project`: shared project config; recommended for team workflows.
- `global`: user-wide config and personal workflows.

See [Scopes and config](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md#scopes) for details.

## Run artifacts

Workflow runs write `.trailstep/runs/<runName>/` directories for inspection and replay. Every run also creates a run-scoped scratch directory at `<projectRoot>/.trailstep/tmp/<runId>/` at run start and ensures it exists on resume/retry/continue (the path stays under the project root even when `TRAILSTEP_RUNS_ROOT` points elsewhere). Every working, interactive, and sub-prompt agent invocation receives the absolute path as `TRAILSTEP_TMP_DIR`, enforced after provider environment merges so provider config cannot override the reserved value, and each agent prompt instructs agents to write ephemeral/scratch files only under that directory rather than in the repository or other `.trailstep` directories. `.trailstep/tmp/project/` is an opt-in per-project scratch location and is not created automatically; it follows normal tmp retention when present. Standalone managed agent sessions write `.trailstep/sessions/<session-id>/` instead and are not workflow runs. Set `TRAILSTEP_RUNS_ROOT` to override the runs root for a command/session. Treat generated artifact directories as output; do not manually edit them to recover workflow state.

The registered top-level `.trailstep/` surface is limited to `.gitignore`, `config.json`, `config-local.json`, `runs/`, `tmp/`, `sessions/`, `worktrees/`, `mcp/`, `.storage-lifecycle.json`, and `.storage-lifecycle.lock`; anything else is a hygiene failure checked by `node scripts/check-local-artifact-ignore.ts` (part of `pnpm verify`) and reclaimed by the storage sweep into `.trailstep/tmp/reclaimed/<timestamp>-<name>` after the 1h grace window. The same hygiene check rejects scratch-shaped folders (`tmp`, `temp`, `scratch`, `scratchpad`, `work-orders`, `inputs`, case-insensitive) inside discovered `src/` trees. Generated architecture gate outputs live under `.mountain/arch/` (along with legacy path `.mountain/arch-scorecard.json`), which is ignored by the root `.gitignore`; accepted `.mountain/*.md`, `.mountain/arch.manifest.json`, and `.mountain/decisions/` stay tracked.
