---
name: trailstep
description: Use when installing, configuring, updating, or running TrailStep workflows and providers with the TrailStep CLI.
---

# TrailStep usage skill

Use TrailStep to install, discover, run, continue, retry, and observe durable typed coding-agent workflows from project files or packages.

## CLI quick start

- Create config and install the packaged TrailStep skills with `trailstep init`; for non-interactive setup use `trailstep init --yes` (scope defaults to `local`, configures the official `@trailstep/provider-claude` provider with provider-default model/thinking, skips skills unless `--install-skill` is passed, and prints the manual MCP registration command).
- Update TrailStep and refresh tracked packaged skills with `trailstep update`; use `trailstep update --project` only when intentionally updating project authoring/runtime packages.
- Configure agent targets with `trailstep agents` or `trailstep agents set <name> --provider <provider> --scope <project|global>`.
- List registered workflows with `trailstep workflows`; use `trailstep workflows list --json` for the saved/registered catalog (including project saved flows from `.mountain/flows` as `flow://<name>`) and `trailstep workflows describe <ref> --json` for any resolvable ref.
- Add reusable workflow packages with `trailstep add <package-or-ref>`; installed workflows become discoverable by supported agents through the TrailStep MCP server (`trst_*` tools) rather than generated per-workflow skills.
- Run a workflow with inline JSON: `trailstep <workflow-ref> --input '{"request":"..."}'`.
- Compose resolvable refs in-process with `trailstep pipe "<ref> | <ref> [| ...]"` (same input flags as run); add `--save <name>` to validate and atomically write `.mountain/flows/<name>.json` (refuse overwrite without `--force`), then run it as `flow://<name>`.
- Pipe one-shot JSON on stdin: `printf '%s\n' '{"request":"..."}' | trailstep <workflow-ref> --input-file -`.
- Run a workflow with a reusable JSON input file: `trailstep <workflow-ref> --input-file .trailstep/tmp/project/input.json` (`.trailstep/tmp/project/` is an opt-in per-project scratch directory).
- Continue waiting or interrupted runs with `trailstep continue`.
- Answer human/parent waits with `trailstep answer <runName> <waitId> --json '{"answer":"..."}'`.
- Retry failed work with `trailstep retry <workflow-ref> <runName>`; retry instead of inventing a separate resume mechanism.
- See the whole running fleet with `trailstep ps` (`--watch` to refresh, `--all` to include terminal runs, `--json` for a machine snapshot), inspect active/history with `trailstep runs`, `trailstep watch`, and `trailstep output <runName>` when available in the installed CLI version. `trailstep watch` is a blocking wait-for-attention call: it returns only for waiting (with `--wait-for attention`, the default), terminal, crashed, timeout budget expiry, or caller abort, and never merely because more events are appended; `--wait-for terminal` blocks through waiting and newly appended events until terminal/crashed/timeout/abort. `--max-wait-ms` defaults to 240 minutes with no hidden ceiling (`0` or `--no-follow` is a single-shot snapshot), `--verbosity` defaults to `brief` for machine output (normal adds a bounded transition digest, full adds bounded raw JSONL lines) and compact transition logging for humans (`--verbosity full` restores verbose event logging), `--json` returns one snapshot with `state`, `runId`, `sinceCursor`, `cursor`, `timedOut`, `requestedWaitMs`, `effectiveWaitMs`, and the state payload, `--jsonl` stays raw event NDJSON, and `--progress-jsonl` emits advisory progress NDJSON on stderr while stdout carries the final `--json` result. Per-run cursors persist under `.trailstep/mcp/.cursor`; use `--cursor <n>` to override or `--since beginning` to replay. Exit codes remain 0 for normal stops (including timeout snapshots with `timedOut: true`), 2 for crashed/stale/no-live-process, and 3 for unknown state.
- Manage run artifact lifecycle with `trailstep storage status`, `trailstep storage gc --dry-run`, `trailstep storage restore <runId>`, `trailstep storage pin <runId>`, and `trailstep storage delete <runId>`.
- Schedule project-scoped runs with `trailstep schedule list --json`, `trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>'] [--disabled]`, `trailstep schedule remove <id>`, and `trailstep schedule due [--dry-run] [--now <iso>] [--json]`; external cron/CI invokes `trailstep schedule due --json` (no daemon).
- Open a managed standalone agent session with `trailstep open [agent-or-provider]` or bare `trailstep` when a default agent is configured.

## CLI command catalog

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

## Scheduling

- Project-scoped schedules live in `.mountain/schedules.json` (`schemaVersion: 1`). Each entry has a stable unique `id`, a CLI-resolvable `workflow` ref, a bounded plain-object `input` (at most 16 KiB), a simple interval duration `every` (such as `30m`, `1h`, `1d`, or `1w`; 1 minute to 366 days; no cron expressions), and optional `enabled` (default `true`). Unknown fields, wrong types, invalid ids/intervals, duplicate ids, and unsupported versions fail closed with typed CLI errors (`schedules_invalid`, `schedules_unsupported_version`).
- `trailstep schedule list [--json]` validates the file schema only and reports definitions with `enabled`, optional `lastStartedAt`/`lastRunId`, `active`, and optional `nextDueAt`.
- `trailstep schedule add <id> --workflow <ref> --every <duration> [--input '<json>'] [--disabled]` validates the ref and input fail-closed and rewrites `.mountain/schedules.json` atomically; `trailstep schedule remove <id>` removes one entry atomically (`schedule_not_found` when absent).
- `trailstep schedule due [--dry-run] [--now <iso>] [--json]` computes due schedules, skips disabled schedules and active previous runs (`active-run`), pre-validates every due candidate's workflow ref and input before starting any, starts at most 4 runs per invocation through the detached CLI run path, and reports `{ now, dryRun, due, started, skipped, nextDue }` (plus bounded `warnings` when state was recovered). `--dry-run` starts nothing and writes nothing; a missing `.mountain/schedules.json` reports empty definitions without creating `.mountain/`, state, lock, or temp files.
- Runtime state is `.mountain/schedules-state.json` (`schemaVersion: 1`) with overlap protection from an atomic `.mountain/schedules-state.lock`; both and the atomic-write temp patterns are gitignored. Corrupt state is recovered as empty with a bounded warning and rewritten on the next successful start; lock contention fails with `schedule_lock_error`.
- There is no daemon or remote scheduler: invoke `trailstep schedule due --json` from external cron or CI, for example `*/15 * * * * cd /path/to/project && trailstep schedule due --json`. Schedule plantable `@mountain/flows#projectReview` and `@mountain/flows#retro` runs with bounded inputs.

## Machine JSON contract

- Machine modes (`--json`, or `--machine-json` for `answer`/`continue`) print one bare JSON payload on stdout and exit 0 on success, with no `{ok,data}` wrapper. `--jsonl` streams raw NDJSON lines (watch) while `--json` stays one JSON document.
- On failure the process exits non-zero, stdout stays empty, and stderr carries exactly one JSON object `{"error":{"code":"<stable_snake_case>","message":"<one actionable sentence>","details":{...}}}`. Reuse core codes where they exist (`validation_failed`, ...), with CLI codes such as `workflow_not_found`, `usage_error`, `input_error`, `config_error`, and `run_not_found`; saved-flow/pipe codes are `saved_flow_invalid`, `saved_flow_not_found`, `saved_flow_exists`, `saved_flow_cycle`, `composition_ref_unresolved`, `composition_boundary_invalid`, `composition_stage_failed`, and `pipe_ref_invalid`, preserving their details on the single envelope. `details` carries diagnostics, schema/template, suggestions, or other structured recovery data when useful.
- Exit codes: `0` success (including watch normal stops and timeout snapshots); `1` generic command failure (usage, resolution, validation, runtime); watch additionally uses `2` for crashed/stale and `3` for unknown state. `error.code` is the canonical machine discriminator.
- `trailstep <workflow-ref> --json` validates input against the declared schema before creating a run and returns `{runId, runDir, status: "started", workflow}`. Validation errors use `validation_failed` with `details.diagnostics`, `details.inputSchema`, and `details.exampleInput`; unknown refs use `workflow_not_found` with `details.suggestions` (close catalog matches and a list hint). A runtime `Schema` without a plain-object `jsonSchema` fails closed with `invalid_workflow_schema` before creating a run (`inputSchema` is never `null`).
- `trailstep update --workflows --check` is retired and rejected as an unknown option; legacy TrailStep-owned MCP tool JSON cleanup happens on `trailstep mcp` startup.

## Workflow discovery and tags

- Workflow definitions accept optional `tags?: readonly string[]`; TrailStep normalizes tags (trim, lowercase, drop empties, dedupe, stable first-seen order) through one shared helper, and authoring/list/describe return the normalized values.
- `trailstep workflows list [--query <q>] [--tag <tag>] [--limit <n>] [--cursor <c>] [--detail brief|full] [--json]` reads the saved/registered catalog only, deterministically ordered by canonical ref; normal catalogs fit in one page (`nextCursor: null`). `query` matches case-insensitive tokens across `ref`/`name`/`description`/`tags`; `tag` filters an exact normalized tag.
- List entries carry `ref`, `name`, `description`, `tags?` (only when non-empty), `hasInputs`, and `requiredInputs?` when `hasInputs: true`; `detail: "brief"` (default) is compact, `detail: "full"` adds `inputSchema` and `exampleInput` for entries with inputs.
- When `.mountain/flows` exists, list and describe include project-owned saved flows with `ref: "flow://<name>"` and display `name: "<name>"`, description, and input metadata from the descriptor `inputSchema`; saved entries carry no tags and sort deterministically with registered refs. Malformed or cyclic descriptors fail closed with typed errors instead of being skipped.
- `trailstep workflows describe <ref>` and `run` accept any CLI-resolvable ref (registered, package/bundle, direct file, saved `flow://<name>`, or `pipe://<base64url>`) through the same resolver; list is discovery, not an allowlist. Describe returns the full entry, with `requiredInputs`/`inputSchema`/`exampleInput` only when `hasInputs: true`. There is no `schemaKnown` field, and `inputSchema` is always an object when `hasInputs: true` (never `null`); a malformed runtime `Schema` lacking a plain-object `jsonSchema` fails closed with machine error `invalid_workflow_schema` on describe/list/run, while `input-template` fails closed with the clear invalid-input-schema message (it has no machine JSON mode). A valid custom `Schema` that includes `jsonSchema` works normally. `hasInputs: false` means run directly with `{}` and skip describe; `input-template` shares the same example-input helper.
- Call-budget shortcuts: a known ref with `hasInputs: false` runs directly (1 setup call — never require list/describe); a known ref with inputs uses describe -> run (no separate input-template call); an unknown workflow uses `list(query)` brief -> run if `hasInputs: false`, else describe -> run (or `list(query, detail: "full")` -> run for a narrow query). A failed validation response already carries schema/example. Never force list before run.

## Workflow refs

TrailStep accepts these workflow reference forms:

- direct refs such as `./workflows/review.ts#review`
- registered refs such as `project/review`
- bundle refs such as `@acme/workflows#review`
- saved project flows such as `flow://review-suite` (`.mountain/flows/<name>.json`, schemaVersion 1 ordered steps with optional `$from` mappings)
- unsaved pipe compositions such as `pipe://<base64url>` (persisted canonical ref for `trailstep pipe` runs)

Use direct refs for local files, registered refs for named project or user workflows, bundle refs for exported workflows from installed packages, `flow://<name>` for project-owned saved flows (no config registration), and `trailstep pipe "<ref> | <ref> [| ...]"` (plus `--save <name>` / `--force`) to compose and optionally persist a sequential saved flow atomically after validation.

## Inputs and workflow skills

- Workflow inputs should be JSON object values, not raw prose or arrays.
- Prefer `--input-file -` for one-shot agent-generated JSON; use a named `--input-file` for large context and reproducible runs.
- TrailStep coerces stringified scalar inputs into the types declared by the workflow input shape before validating and persisting the run; nested objects and arrays must already be JSON objects.
- Input is validated before a run is created; machine validation failures return diagnostics, input schema, and example input without creating a run.
- Per-workflow agent discovery is provided by the TrailStep MCP server (`trst_*` tools) and packaged skills; there are no per-workflow generated skills.

## Run lifecycle

- Continue waiting or interrupted runs with `trailstep continue`.
- Answer human/parent waits with `trailstep answer <runName> <waitId> --json '{"answer":"..."}'`; add `--branch <branchId>` to disambiguate same-id waits pending on parallel branches, and `--continue` to persist the answer and resume in one step.
- Retry failed work with `trailstep retry <workflow-ref> <runName>`; retry instead of inventing a separate resume mechanism.
- Cancel with `trailstep cancel <runNameOrRunDir> [--reason '<text>']`; clear a stale pending cancel marker with `trailstep cancel <runNameOrRunDir> --clear`; cancel the active interactive session with `trailstep cancel --reason '<text>'`.
- The cancellation marker is a pending request, not a record of an honored cancellation; `trailstep continue` and `trailstep retry` consume a pending marker, and already-terminal runs are never re-cancelled by a stale marker.

### Automatic retries

- Retries default to a single automatic retry: `retry.maxAttempts` defaults to `2` and `retry.retryOn` defaults to `"transient"`.
- Only transient failures retry by default (`step_timeout`, `agent_provider_unavailable`, `agent_provider_failed`, `agent_provider_spawn_error`, `agent_provider_timeout`); deterministic failures fail on the first attempt.
- Opt in with `retryOn: "always"` to retry every failure, or set `maxAttempts: 1` to disable retries; failures may also opt in explicitly with `retryable: true`, and the terminal `step.failed` event is emitted exactly once.

## Execution settings

- Agent steps accept an execution block (`tools`, `skills`, `mcp`, `extensions`, `contextFiles`) for per-step hygiene.
- Configure globally (`settings.execution`) and per workflow (`workflows.<id>.settings.execution`).
- Blocks merge field by field with precedence step execution > per-workflow config > global config > agent role, so a block naming only `contextFiles` changes only that field.
- `contextFiles` defaults to `true` and accepts `true`, `false`, or `"project-only"`.
- An invalid block fails fast before any provider process starts, naming the config path.

## MCP server

- Run the TrailStep MCP server for a project with `trailstep mcp [--project <dir>]` — a foreground stdio server exposing seven static `trst_*` tools (discovery/describe/run/list-runs/watch/answer/resume) over the CLI machine contract.
- The MCP server exposes exactly seven static tools: `trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`, `trst_list_runs`, `trst_watch`, `trst_answer`, and `trst_resume`. `trst_list_runs` is a non-blocking fleet snapshot (pass `all: true` to include terminal/archived runs). Discover saved workflows with `trailstep workflows list --json`, describe any resolvable ref with `trailstep workflows describe <ref> --json`, then run, watch, answer, and continue.
- Each tool is a thin CLI spawn wrapper: exit 0 returns `structuredContent` equal to the bare CLI JSON payload plus serialized JSON text with an `outputSchema`; `trst_watch` normal crash/unknown exits 2/3 also map to `structuredContent` as normal structured watch results, while every other non-zero exit returns `isError: true` with the `{error:{code,message,details}}` envelope text, and internal spawns add no extra tool calls. `trst_list_workflows` defaults to one-page `brief` detail with `nextCursor: null`, supports `query`/`tag`/`limit`/`cursor`/`detail`, and `trst_watch` defaults to `verbosity: "brief"`. Tool descriptions/server instructions teach the call-budget shortcuts (known ref with `hasInputs: false` runs directly; known ref with inputs describes then runs; unknown workflows list then describe/run; validation errors return schema/example).
- `trst_describe_workflow` accepts any CLI-resolvable ref and mirrors `trailstep workflows describe`; `inputSchema` is never `null` (a malformed runtime `Schema` lacking `jsonSchema` fails closed with `invalid_workflow_schema`), and unknown refs return `workflow_not_found` with `details.suggestions`.
- Per-workflow `.trailstep/mcp/trst_<id>.json` tool generation and refresh are retired; `trailstep mcp` startup prunes legacy TrailStep-owned (`generatedBy: "trailstep"`) tool JSONs and leaves foreign files untouched. A legacy per-workflow tool-mode config key is tolerated and ignored. Never hand-edit `.trailstep/mcp` artifacts.
- `trailstep init` and `trailstep add` offer to register the server with detected coding agents via `add-mcp` (project, local gitignored, or global scope); declining or running headless (including `trailstep init --yes`) prints the exact manual `npx add-mcp ...` command without prompting, and `trailstep init` without `--yes` requires prompts and fails when stdin is not a TTY. pi is registered by writing pi's own MCP server entry directly (project/local scope: `<project>/.pi/mcp.json`; global scope: `$PI_CODING_AGENT_DIR` or `~/.pi/agent/mcp.json`) so pi's `exposure` / `toolExposure` profile can be applied; every other coding agent is registered through `add-mcp`.
- MCP tools honor the same environment contract as the CLI: `TRAILSTEP_RUNS_ROOT` overrides the runs root, and `TRAILSTEP_CLI_ENTRY` points at the CLI entry used for background runs and resumes (effectively required on Windows — the win32 PATH fallback is refused).
- `trst_run_workflow` is non-blocking: it returns `{runId, runDir, status, workflow}` immediately with `status: "started"` only once the run directory materializes, or an MCP `isError` error envelope (including validation diagnostics/schema/example) when the run never starts; observe it with `trst_watch` and answer waits with `trst_answer` (pass `continueAfterAnswer: true` to persist and resume in one step).
- `trst_list_runs` is a thin wrapper over `trailstep ps --json`; it returns the whole run fleet with states, pending waits, branches/cells, and failures, sorted attention-first. Use it to supervise multiple long-running runs; use `trst_watch` when you need to block on one run.
- `trst_watch` is a thin wrapper over the CLI blocking wait-for-attention call (no server-side ceiling; default `maxWaitMs` 240 minutes, `0` single-shot; default `verbosity` `brief`; `cursor` overrides the persisted per-run cursor). One call blocks until waiting (attention default) / terminal / crashed / timeout / abort, never merely on new events; `waitFor: "terminal"` blocks through pending waits and newly appended events until terminal/crashed/timeout. When the client supplies a progress token the wrapper spawns the CLI with `--progress-jsonl` and forwards parsed progress lines as monotonic `notifications/progress` messages; without a token it spawns without progress and waits the full budget. Crashed/unknown watch states are normal structured watch results (not protocol failures).
- The MCP tool surface covers starting, watching, answering, resuming, and listing workflow runs; cancel, retry, storage, and other lifecycle operations stay on the CLI.

## Safety and run artifacts

- Do not manually edit `.trailstep/runs`.
- Local run artifacts are runtime outputs, not source of truth.
- The registered top-level `.trailstep/` surface is limited to `.gitignore`, `config.json`, `config-local.json`, `runs/`, `tmp/`, `sessions/`, `worktrees/`, `mcp/`, `.storage-lifecycle.json`, and `.storage-lifecycle.lock`; unregistered entries are a hygiene failure and the storage sweep reclaims them under `.trailstep/tmp/reclaimed` after a 1h grace window. Never create scratch-shaped folders (`tmp`, `temp`, `scratch`, `scratchpad`, `work-orders`, `inputs`, case-insensitive) inside `src/` trees.
- Generated architecture gate outputs live under `.mountain/arch/` (ignored by root `.gitignore`); accepted `.mountain/*.md`, `.mountain/arch.manifest.json`, and `.mountain/decisions/` stay tracked.
- Configure filesystem run cleanup under `storage.lifecycle` with duration strings such as `archiveAfter: "7d"` and `deleteAfter: "30d"` (the old `compressAfter` key is rejected); built-in defaults are enabled `true`, run archiveAfter `7d`/deleteAfter `30d`, tmp archiveAfter `1d`/deleteAfter `2d`, runOn run/open/runs, and throttle `1h`; `enabled: false` or per-field `false` opts out, per-workflow overrides live under `storage.lifecycle.workflows`, and `trailstep init` writes the explicit defaults without prompting while preserving existing values. `run`, `open`, and `runs` automatically trigger the same core sweep per `runOn`, throttled through `.trailstep/.storage-lifecycle.json` and serialized by `.trailstep/.storage-lifecycle.lock` (atomic owner JSON, dead-owner or malformed-after-5s-grace reclaim, 24h live-pid age fallback, ownership-checked release); failures warn on stderr and never fail the command.
- Each workflow run creates `.trailstep/tmp/<runId>/` and exposes it as `TRAILSTEP_TMP_DIR` to every agent invocation (provider env cannot override it); write ephemeral/scratch files only there, not in the repository or other `.trailstep` directories. `.trailstep/tmp/project/` is opt-in per project.
- `trailstep storage gc` applies the shared action list for runs, tmp entries (including `.trailstep/tmp/reclaimed`), stray reclaim, TrailStep-owned legacy MCP tool JSON and stale `.trailstep/mcp/.cursor` records, and terminal sessions older than 30d; it bypasses the automatic throttle and skips pinned runs. Archived runs use standard `.tar.gz` payloads with a schema-version-2 `payloadFormat: "tar.gz"` sidecar manifest; legacy `.json.gz` archives are not restorable. When another sweep holds the lifecycle lock it prints that the sweep was skipped, applies no actions, and exits 0 (a lock acquisition error exits 1). `restore` refuses to overwrite hot runs and removes the archive copy after success. `pin`/`unpin` operate on hot runs; restore archived runs first. `delete` removes hot or archived runs but refuses pinned runs.
- Use `trailstep continue` for normal continuation and `trailstep retry` for failed steps instead of adding a custom resume path.
- Keep reusable workflow behavior in workflow source and package exports, not in generated run directories.
- If TrailStep reports that the CLI or packaged skills are out of date, run `trailstep update`.

## Provider usage and authoring

Use provider commands when connecting TrailStep to a coding-agent CLI or package.

Common commands:

- `trailstep providers add <path-or-package> --scope project`
- `trailstep providers inspect <path-or-package>`
- `trailstep providers test <provider> --scope project`
- `trailstep agents set default --provider <provider> --scope project`

Author either a manifest-only provider or a hook-based provider package.

### Manifest-only provider

Create a `my-provider.trailstep-provider.json` file with serializable data only:

```json
{
  "schemaVersion": 1,
  "id": "example",
  "displayName": "Example Provider",
  "working": {
    "supported": true,
    "command": "example",
    "args": ["--print", "@{{promptFile}}"],
    "prompt": { "kind": "prompt-file", "reference": "at-prefixed-argument" },
    "output": { "style": "stdout-json-envelope", "parsing": { "resultField": "result" } }
  },
  "interactive": { "supported": false, "reason": "Working-agent only." },
  "model": { "supported": false },
  "thinking": { "supported": false }
}
```

`working`, `interactive`, `model`, and `thinking` are required capability objects with a boolean `supported` field. Do not embed functions in manifests.

Working args may use `{{promptFile}}`, `{{outputFile}}`, `{{model}}`, and `{{thinking}}`. Interactive args may also use `{{prompt}}`. Guard optional overrides with `{{#model}} ... {{/model}}` and `{{#thinking}} ... {{/thinking}}` conditional blocks.

### Hook-based provider package

Export `trailstepProvider` from the package root. Declare hook capabilities as metadata inside `manifest.hooks`, not executable functions: `extractOutput` and `repairOutput` each accept `{ supported: boolean, source?: string, reason?: string }`. TrailStep reads this metadata directly and does not invoke arbitrary hook functions from the package.

```ts
export const trailstepProvider = {
  manifest: {
    schemaVersion: 1,
    id: "example",
    displayName: "Example Provider",
    working: {
      supported: true,
      command: "example",
      args: ["--print", "@{{promptFile}}"],
      prompt: { kind: "prompt-file", reference: "at-prefixed-argument" },
      output: { style: "stdout-json-envelope", parsing: { resultField: "result" } },
    },
    interactive: { supported: false, reason: "Working-agent only." },
    model: { supported: false },
    thinking: { supported: false },
    hooks: {
      extractOutput: { supported: true, source: "package" },
      repairOutput: { supported: false, reason: "Not implemented." },
    },
  },
};
```

Provider packages may execute package code when imported and should be trusted like installed npm dependencies.

Provider authoring checklist:

- provider id
- display metadata
- working invocation
- prompt delivery
- output parsing
- model flags
- thinking flags
- env requirements
- interactive support
- repair support
- resume support
- `trailstep providers inspect <path-or-package>`
- `trailstep providers test <provider> --scope project`
