# @trailstep/mcp

TrailStep MCP server package.

Provides the MCP server entry (`src/index.ts`) and the `run_workflow` tool adapter. The server speaks MCP over stdio in the foreground and exposes TrailStep workflows, run observation, and continuation to any MCP client.

## Usage

```bash
trailstep mcp --project /some/dir
```

`trailstep mcp` (from `@trailstep/cli`) is the canonical entry: it resolves `--project` to an absolute directory, operates the server there, and serves over stdio until the client disconnects. Without `--project` the server uses its current directory. Project/local registrations pin `--project <dir>`; global registrations omit it so the server follows the agent client's cwd (layered project tools plus global `~/.trailstep` tools).

## Tool inventory

Generic toolkit (always listed):

- `trst_run_workflow` — start a workflow run in the background and return immediately with `{runId, runDir, status, workflow}` where `status` is `"started"` or `"failed"`. `"started"` is reported only after the background run's directory actually materializes (bounded verification); a run that never starts returns `status: "failed"` with an `error` and is surfaced by the server as an `isError` tool result — never a false `"started"`. The input is staged to a private temporary file and the run is spawned as a detached `trailstep <workflowRef> <runName> --input-file <path>` process, so the payload never enters argv and there is no practical input-size ceiling; the staged file is removed once the run starts or the start attempt fails. The blocking runtime is intentionally not awaited inside the server (non-blocking run contract).
- `trst_watch` — blocking wait-for-attention call on a run: one call blocks until the run settles, needs an answer, new events arrive, or the budget expires, instead of tailing events. Required `runId`; optional `cursor` (byte offset, overrides the persisted per-run cursor), `maxWaitMs` (default `300000` = 5 minutes; `0` is a single-shot snapshot), `waitFor` (`attention` default, or `terminal` to poll through a wait that is already pending; a subsequent new event or the deadline can still return `waiting` with `waits[]`), and `verbosity` (`brief` / `normal` default / `full` raw-event escape hatch). The result reports `state` — `started`, `in-progress`, `waiting`, `terminal` or `crashed` — plus `requestedWaitMs`, `effectiveWaitMs`, `truncated`, and whichever of `output`, `waits[]`, `failure`, `crash` or `progress` applies; a cancelled run may carry none of them. `lines` are populated only for `full`. `started` means a live run with no events yet: call again. `waiting` means answer every `waits[]` entry with `trst_answer` (pass `branchId` for parallel branches), then `trst_resume` and watch again. A `crashed` result covers either a stale run or a state that cannot be established, so stop waiting. Crashed means the watch will not observe further progress, and a lock file left by a dead process whose pid was reused can still read as alive. Its `crash.code` is `no-live-process` for a stale run or `unknown-run-state` when the state could not be established (for example an empty or unreadable event trail, or an incomplete bounded trail scan with no live lock). A live run lock outranks absent or unusable trail evidence, so a live run is never reported crashed. State comes from the shared core classifier, which treats only `workflow.completed`, `workflow.failed` or `workflow.cancelled` in the current lifecycle cycle as terminal: a bare `workflow.cancelRequested` is cancellation-in-progress, so it never reports `waiting`, and without a live owner it surfaces as `crashed` with `crash.code: "unknown-run-state"` and a `cancellation-pending` reason, while a later `workflow.resumed` or `workflow.retryStarted` reopens the run and an older cancellation does not mask its new state. Act on each result: do not poll in a loop or sleep between calls.
- `trst_answer` — persist an answer into the run's real wait answer file (atomic tmp + rename), optionally continuing the run with `continueAfterAnswer`.
- `trst_resume` — continue a waiting run through the real `trailstep continue` path and report the continue status.

Per-workflow tools (the default, `mcp.perWorkflowTools: true`): every generated `.trailstep/mcp/trst_<id>.json` is listed as its own `trst_<id>` tool. The tool's `inputSchema` comes from the workflow's input shape, and dispatch presets the JSON's `workflowRef` so a caller cannot redirect the run — the call's arguments are the workflow input. Generic tool names are reserved; a per-workflow JSON that collides with one is skipped.

Fallback (`mcp.perWorkflowTools: false`): the per-workflow tools are replaced by a single `trst_list` discovery tool that returns `{name, description}` for each generated workflow tool, alongside the generic toolkit above.

The server process performs no regeneration itself; `trailstep mcp` refreshes the generated tool JSONs at startup before the server loads them (stderr-only, non-fatal, disable with `TRAILSTEP_MCP_STARTUP_REFRESH=0`). The tool JSONs and the mode flag are re-read fresh on every ListTools/CallTool request.

## Long runs and client timeouts

`trst_watch` is still a blocking call, so it blocks the calling turn: it reduces the number of calls and tokens, it does not give the agent concurrency. How long one call can block depends on the client. When the client sends an MCP progress token, the server emits `notifications/progress` (once immediately, then at most every 10 s) and the call may block for the full requested budget, up to 5 minutes; the client may treat those notifications as a keep-alive, though whether they reset the client's request timeout is client-specific and a token-bearing client may still time out. Without a progress token the server caps the call at 25 seconds and sends no notifications; when the budget expires it returns a snapshot whose state depends on the run (for example `started`, `in-progress`, or `waiting` with `waits[]`) and the agent calls again. `effectiveWaitMs` in the result reports which budget was used.

## Generated tool artifacts

- `trailstep add` writes `.trailstep/mcp/trst_<id>.json` for each added workflow.
- Any `trailstep update` that covers workflows (`--workflows`, `--workflow`, `--all`) rewrites the JSONs for every registered workflow.
- `trailstep mcp` startup also refreshes them before the server loads them (stderr-only, non-fatal, disabled with `TRAILSTEP_MCP_STARTUP_REFRESH=0`). Startup and update refresh prune orphaned `trst_*.json` files owned by TrailStep (`generatedBy: "trailstep"`); foreign files are left untouched.
- `trailstep update --workflows --check` reports missing, hash-mismatched, orphaned, or unsupported-version tool files without writing and exits non-zero when any entry is stale or orphaned.
- Each write is structurally validated and atomic (tmp file + rename in the same directory); per-registration resolution failures are reported without aborting the rest. Do not hand-edit generated `.trailstep/mcp` artifacts.

`mcp.perWorkflowTools` lives in the layered TrailStep config (`~/.trailstep/config.json` < `.trailstep/config.json` < `.trailstep/config-local.json`), defaults to `true`, and malformed values warn on stderr and fall back to the default.

## Registration

`trailstep init` and `trailstep add` auto-offer registering the server with detected coding agents. Every agent except pi is registered through `add-mcp`: project/local use the server name `trailstep`, global uses `trailstep-global` (follows the client's cwd), and local appends the `.mcp.json` gitignore entry. Headless runs (`--yes`) and any spawn failure print the exact manual `npx add-mcp ...` command instead of prompting.

pi is registered by writing pi's `mcp.json` entry directly, because pi's `exposure` / `toolExposure` keys are pi-only concepts that `add-mcp` cannot express. pi is excluded from the `add-mcp` agent list so no competing entry is written into the user-level file.

| Scope | pi config file | Server name |
| --- | --- | --- |
| project | `<projectDir>/.pi/mcp.json` | `trailstep` |
| local | `<projectDir>/.pi/mcp.json` (same path as project) | `trailstep` |
| global | `<PI_CODING_AGENT_DIR ?? ~/.pi/agent>/mcp.json` | `trailstep-global` |

The written entry carries `exposure: "codemode"` for the whole server plus a `toolExposure` override that makes the generic run-loop tools (`trst_run_workflow`, `trst_watch`, `trst_answer`, `trst_resume`) `direct`, so the model can call them without a codemode script while the large-schema per-workflow `trst_*` tools stay `codemode`. The write is atomic (temp file + rename in the same directory), preserves other servers and unknown top-level keys such as `autoEnableCodemode`, and never clobbers an existing entry that is configured differently. A failed write never fails the run: it warns and prints the manual `pi mcp add <name> -- <command> <args...>` command instead.

Note that a pi project entry that carries a `command` replaces the same-named user-level entry for that project (only `enabled` / `exposure` / `toolExposure` merge between the two), which is what the project-scope entry intends.

## Resources

- `trailstep://project` — the resolved project directory as JSON.
- `trailstep://instructions` — markdown instructions: the project's `.trailstep/mcp/instructions.md` when present, else an embedded generic fallback with the static watch/answer/resume tool-mapping snippet.

## Environment

- `TRAILSTEP_RUNS_ROOT` — overrides the runs root for run resolution and background run placement (resolved against the run cwd; default `<cwd>/.trailstep/runs`).
- `TRAILSTEP_CLI_ENTRY` — absolute path of the `@trailstep/cli` entry used to spawn background runs and continues; falls back to the running process when it is the CLI, then (non-Windows only) to `trailstep` on PATH. On win32 the PATH fallback is refused (its `.cmd` shim needs a shell whose argument quoting is not trustworthy), so Windows callers must set this variable or `trst_run_workflow` reports `status: "failed"`.
- `TRAILSTEP_MCP_STARTUP_REFRESH` — set to `0` to disable the `trailstep mcp` startup tool-JSON refresh.

## Tests

Tests live in `test/` (this package keeps tests out of `src/`) and are built on the `@trailstep/trailtest` helpers.
