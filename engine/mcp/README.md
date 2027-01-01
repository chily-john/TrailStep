# @trailstep/mcp

Thin MCP adapter over the TrailStep CLI machine contract.

`@trailstep/cli` owns the product contract (workflow discovery, schema/describe, run, watch, answer, resume, machine JSON outputs, error codes, exit codes). This package exposes exactly seven static MCP tools, spawns the CLI, captures stdout/stderr/exit, and forwards the machine JSON results. Workflow add/remove never changes the tool list; the next discovery call reflects it without an MCP re-handshake.

## Usage

```bash
trailstep mcp --project /some/dir
```

`trailstep mcp` (from `@trailstep/cli`) is the canonical entry: it resolves `--project` to an absolute directory, operates the server there, and serves over stdio until the client disconnects. Without `--project` the server uses its current directory. Project/local registrations pin `--project <dir>`; global registrations omit it so the server follows the agent client's cwd.

## Tool inventory (fixed seven)

- `trst_list_workflows` — thin wrapper over `trailstep workflows list --json`. Saved/registered catalog only; supports `query` (case-insensitive tokens over `ref`, `name`, `description`, and `tags`), `tag` (exact normalized tag), `limit`, `cursor` (opaque `nextCursor`), and `detail` (`brief` default, `full` adds `inputSchema`/`exampleInput` for entries with `hasInputs: true`). Entries carry `ref` (the canonical string usable verbatim by describe/run), `name`, `description`, `tags?` (only when non-empty), `hasInputs`, and `requiredInputs?` when `hasInputs: true`; there is no `schemaKnown` field. Normal catalogs return in one page with `nextCursor: null`.
- `trst_describe_workflow` — thin wrapper over `trailstep workflows describe <ref> --json`. Describes any CLI-resolvable ref (registered, package/bundle, or direct file) with the same resolver as run; returns `ref`, `name`, `description`, `tags?`, `hasInputs`, and — when `hasInputs: true` — `requiredInputs`, `inputSchema`, and `exampleInput` (example input shares the CLI input-template helper). A valid custom runtime schema including `jsonSchema` reports that object as `inputSchema`; `inputSchema` is never `null`, and a malformed runtime schema lacking `jsonSchema` fails closed with an `invalid_workflow_schema` error envelope. `hasInputs: false` means run directly with `{}` and skip describe. Unknown refs map to a `workflow_not_found` error envelope whose `details.suggestions` carries close matches and a hint to list.
- `trst_run_workflow` — starts a background CLI run via the shared `run --json` contract. The input is staged to a private temporary file and passed as `--input-file`, so it never enters argv and there is no practical input-size ceiling. Returns `{runId, runDir, status: "started", workflow}` only after the run directory actually materializes; a run that never starts returns an `isError` error envelope, never a false `"started"`. Input is validated before the run is created; validation errors carry `details.diagnostics`, `details.inputSchema` and `details.exampleInput`, so a failed attempt needs no recovery describe, and an unknown ref carries `details.suggestions`.
- `trst_list_runs` — thin wrapper over `trailstep ps --json`. Non-blocking fleet snapshot of all TrailStep runs visible in the project: non-terminal `active`/`waiting`/`stale`/`unknown` runs by default (sorted attention-first), or all runs including terminal/archived when `all: true`. Returns `generatedAt`, `counts`, and `runs[]` with `runId`, `runDir`, `workflowId?`, `state`, `attention`, `lastTimestamp?`, `ownerPid?`, `branchCount`, `branches[]` (branch/workflow/step/wait state), `waits[]` (branchId, waitId, stepId, kind, message, answerFile), `failure?`, and `warnings?`. Use it to supervise several long-running runs; use `trst_watch` when you need to block on one run.
- `trst_watch` — thin wrapper over the CLI blocking wait-for-attention call (`trailstep watch <runId> --json ...`): one call returns only for waiting (attention default), terminal, crashed, timeout budget expiry, or caller abort, and never merely because more events are appended. Required `runId`; optional `cursor` (byte offset overriding the persisted `.trailstep/mcp/.cursor` cursor), `verbosity` (`brief` default minimal snapshot, normally enough for the watch loop / `normal` compact bounded transition digest with repeated message text deduplicated and each message capped at 200 characters / `full` bounded raw JSONL lines — use `normal` or `full` only when diagnosing), `maxWaitMs` (default `14400000` = 240 minutes honored as requested with no server-side cap; `0` is a single-shot snapshot), `waitFor` (`attention` default or `terminal`, which ignores pending waits and keeps blocking through waiting and newly appended events until terminal/crashed/timeout/abort), and `project`. The result reports `state` — `started`, `in-progress`, `waiting`, `terminal` or `crashed` — plus `sinceCursor`, `cursor`, `timedOut` (true only on budget expiry), `lastEventType`, `step`, `requestedWaitMs`, `effectiveWaitMs`, optional `truncated`, and whichever of `output`, `failure`, `waits[]`, `crash`, `digest` or `lines` applies; a cancelled run may carry none of output/failure, and a terminal `workflow.completed` message is omitted from `digest` when `output` already carries the result. `waiting` means answer every `waits[]` entry with `trst_answer` (pass `branchId` for parallel branches) and `continueAfterAnswer: true` to persist and continue in one call (or call `trst_resume` then `trst_watch`). `crashed` means the watch will not observe further progress: stop. State comes from the shared core classifier; `crash.code` is `no-live-process` for a stale/ownerless run (including an empty trail with no live owner) or `unknown-run-state` when state could not be established; when a readable `run.lock` exists for the crashed run, `crash` also reports `ownerPid` and `ownerAlive` (`ownerAlive` is a point-in-time PID liveness probe, so PID reuse can misreport a stale owner). Crashed/unknown watch results are normal structured results, not protocol failures; when the client supplies a progress token the wrapper spawns the CLI with `--progress-jsonl` and forwards parsed stderr progress lines as monotonic `notifications/progress` messages, and without a token it spawns without progress and blocks for the full budget.
- `trst_answer` — thin wrapper over `trailstep answer --machine-json`. Stages the answer object with `--json-file` (never argv). Required `runId`, `waitId`, and plain object `answer`; optional `branchId` and `continueAfterAnswer`. `continueAfterAnswer: true` starts the same background continue as `trst_resume` right after persisting, avoiding a separate resume call around waits. Persisted-answer failures and continue-not-started are `isError` error envelopes.
- `trst_resume` — thin wrapper over `trailstep continue --background --machine-json`. Starts/continues in the background, returns as soon as it has demonstrably begun, and reports status derived from the run trail (`completed` / `waiting` / `cancelled` / `failed` / `running` / `already-running`), `background: true` while running, and `alreadyRunning: true` when a live continue already owns the run. Follow with `trst_watch`.

### Call-budget shortcuts

- Known workflow ref with `hasInputs: false` -> call `trst_run_workflow` directly (1 setup call; never require list/describe).
- Known ref with inputs -> `trst_describe_workflow` -> `trst_run_workflow` (describe returns schema + example; no separate input-template call).
- Unknown workflow -> `trst_list_workflows(query)` (brief) -> run directly if `hasInputs: false`, else describe -> run; or `list(query, detail: "full")` -> run for a narrow query.
- A failed `trst_run_workflow` returns diagnostics/schema/example so no recovery describe is needed.
- `trst_answer(..., continueAfterAnswer: true)` avoids a separate `trst_resume` around waits.

Tool descriptions and the MCP server instructions teach these shortcuts and the discovery -> run -> watch -> answer/resume loop.

## Shared wrapper mapping

The wrapper spawns the CLI without a shell and captures stdout/stderr/exit. Exit `0` payloads are returned as `structuredContent` equal to the CLI bare JSON payload plus serialized JSON text content (with `outputSchema` defined on each tool). For `trst_watch`, the CLI's normal crash/unknown exits `2`/`3` also map to `structuredContent` as normal structured watch results; every other non-zero exit is returned as `isError: true` with the CLI error envelope JSON text `{error:{code,message,details}}` (stdout empty on CLI JSON failure). Missing CLI entry returns `cli_entry_not_found`; a spawn failure returns the stable snake_case `spawn_failed` with the underlying `errno` in `details` — both actionable isError error envelopes. Watch states (including crashed/unknown) are normal structured results, not protocol failures. Internal spawns add no extra agent-visible tool calls.

## Retired per-workflow tool generation

The old generated per-workflow `.trailstep/mcp/trst_<id>.json` tools, `trst_list` list mode, generation/refresh hooks, and the retired per-workflow tool-mode config switch are retired. `trailstep mcp` startup prunes legacy `trst_*.json` files owned by TrailStep (`generatedBy: "trailstep"`) and never deletes foreign files. A legacy per-workflow tool-mode key in config is tolerated and ignored.

## Registration

`trailstep init` and `trailstep add` auto-offer registering the server with detected coding agents. Every agent except pi is registered through `add-mcp`: project/local use the server name `trailstep`, global uses `trailstep-global` (follows the client's cwd), and local appends the `.mcp.json` gitignore entry. Headless runs (`--yes`) and any spawn failure print the exact manual `npx add-mcp ...` command instead of prompting.

pi is registered by writing pi's `mcp.json` entry directly, because pi's `exposure` / `toolExposure` keys are pi-only concepts that `add-mcp` cannot express. pi is excluded from the `add-mcp` agent list so no competing entry is written into the user-level file.

| Scope | pi config file | Server name |
| --- | --- | --- |
| project | `<projectDir>/.pi/mcp.json` | `trailstep` |
| local | `<projectDir>/.pi/mcp.json` (same path as project) | `trailstep` |
| global | `<PI_CODING_AGENT_DIR ?? ~/.pi/agent>/mcp.json` | `trailstep-global` |

The written entry carries `exposure: "codemode"` for the whole server plus a `toolExposure` override that makes the fixed seven static tools `direct`, so the model can call them without a codemode script. The write is atomic (temp file + rename in the same directory), preserves other servers and unknown top-level keys such as `autoEnableCodemode`, and never clobbers an existing entry that is configured differently. A failed write never fails the run: it warns and prints the manual `pi mcp add <name> -- <command> <args...>` command instead.

## Resources

- `trailstep://project` — the resolved project directory as JSON.
- `trailstep://instructions` — markdown instructions: the project's `.trailstep/mcp/instructions.md` when present, else an embedded fallback with the static tool-mapping snippet.

## Environment

- `TRAILSTEP_RUNS_ROOT` — overrides the runs root for run resolution and background run placement (resolved against the run cwd; default `<cwd>/.trailstep/runs`).
- `TRAILSTEP_CLI_ENTRY` — path of the `@trailstep/cli` entry used to spawn CLI commands (trimmed and normalized with `resolve()`); falls back to the running process when it is the CLI (detected from the built `<package>/dist/index.js` layout plus `<package>/package.json`), then a workspace/installed CLI lookup. `@trailstep/mcp` exports this resolver (`resolveCliEntry`, `TRAILSTEP_CLI_ENTRY_ENV`) and the CLI background-continue adapter reuses it, so both sides follow one explicit → env → running-process → workspace order and normalization policy. On win32 the `run` PATH fallback is refused, so Windows callers must set this variable or `trst_run_workflow` reports an error.

## Tests

Tests live in `test/` (this package keeps tests out of `src/`) and are built on the `@trailstep/trailtest` helpers.
