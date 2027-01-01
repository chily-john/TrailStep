# @trailstep/core

`@trailstep/core` is the framework-neutral runtime package for TrailStep.

Most workflow authors should start with [`@trailstep/authoring`](../authoring/README.md), which re-exports common authoring helpers and adds `defineWorkflow(...)`.

## Install

```bash
npm install @trailstep/core
```

Use the equivalent command for your package manager if you use `pnpm`, `yarn`, or `bun`.

## Public role

Use this package for low-level TrailStep runtime integration:

- JSON-object input/output validation
- continuation runtime primitives
- `runWorkflow`
- workflow events
- retry state
- provider contracts
- local run artifact handling

TrailStep's key runtime boundary is the step: each step can run as a focused unit of work, receive structured output, persist events, and return the next continuation.

Runtime events are appended to `.trailstep/runs/<runName>/events.jsonl` by default. Set `TRAILSTEP_RUNS_ROOT` in CLI runs when you need artifacts somewhere else. Run directories are generated outputs for inspection and replay; do not manually edit them to recover workflow state.

Storage lifecycle (`storage.lifecycle` via the CLI) archives or deletes terminal, unpinned runs. Archived runs are stored as standard gzip-compressed tar payloads at `<runsRoot>/.archive/<runId>.tar.gz` with a sidecar `<runId>.manifest.json` (schema version 2) that records `payloadFormat: "tar.gz"` plus manifest metadata readable without decompressing; restore extracts into staging with path-safety checks and never overwrites a hot run. The legacy JSON/base64 `.json.gz` payload format and its compatibility reader were removed: legacy schema version 1 manifests are reported as unsupported and are not restorable. Built-in defaults live in core policy resolution (`resolveStorageLifecyclePolicy` and `DEFAULT_STORAGE_LIFECYCLE_CONFIG`): `enabled: true`, run `archiveAfter` `7d` / `deleteAfter` `30d`, tmp `archiveAfter` `1d` / `deleteAfter` `2d`, `runOn` `["run", "open", "runs"]`, and `throttle` `1h`; per-workflow overrides and explicit `enabled: false` / per-field `false` opts out are resolved there, and omitting the policy still applies the defaults. The config key `compressAfter` was renamed to `archiveAfter` and is rejected with a diagnostic. Two lock limitations are known and documented at the implementation: the lock check and the archive/delete mutation are not atomic (a process can acquire the lock between them), and a stale `run.lock` whose pid was reused by another live process blocks archive/delete indefinitely. See the CLI reference's [Storage lifecycle](../cli/README.md#storage-lifecycle) for the risk and the shape of a future fix. The same core planner/applier also sweeps tmp entries (run-scoped, `project/`, and `reclaimed/*` under `.trailstep/tmp`, archive into `.trailstep/tmp/.archive/<flattened-name>.tar.gz` or deleting by the tmp policy while skipping live, pinned, and non-terminal run-owned entries), reclaims unregistered top-level `.trailstep` entries whose newest mtime is past the 1h grace window into `tmp/reclaimed/<timestamp>-<name>`, prunes TrailStep-owned legacy MCP tool JSON and stale MCP watch-cursor records while preserving foreign/malformed files, and hard-deletes terminal sessions older than 30 days (skipping `launching` and malformed records). The watch-cursor record parser/path layout and agent-session record shape/parser/layout are single-owned in core contracts (`contracts/trailstep`), the single MCP prune routine is exported from core and delegated to by the CLI, and one `StorageLifecycleApplyResult` reports planned/applied actions, per-action failures, and warnings without aborting the sweep; `readStorageLifecycleStatus` reports tmp hot/archived, reclaimed, and pending-action counts.

Storage lifecycle also supports explicit layer-provided cleaners configured under `storage.lifecycle.cleaners` (`{ ref, options?, timeoutMs? }`, applied in declaration order after built-ins; `timeoutMs` defaults to 60000 and is capped at 600000). Core owns the single-home cleaner protocol (`STORAGE_CLEANER_PROTOCOL_VERSION = 1`), ref parser (`parseStorageCleanerRef`), fail-closed report parser (`parseStorageCleanerReport`), bounded run inventory, invoker seam and per-cleaner failure aggregation: an inventory is collected once per sweep (`complete: false` on unreadable/truncated/capped inputs), one base request is passed to the configured invoker, and invoker throws, missing/duplicate/out-of-order or malformed results become isolated per-cleaner outcomes (`ok`, `timed-out`, `aborted`, `runtime-error`, `resolution-error`, `invalid-report`, `skipped-disabled`) without aborting built-ins or later cleaners. Hot-run state documents are only enumerated by core (the cleaner owns bounded state reads and path containment), `runName` is read only for hot runs from the bounded head read of the first `workflow.started` event (archives and legacy trails fall back conservatively to `runId`/stem matching), and per-cleaner durable state summaries are bounded to 100 refs. Cleaner report caps are 500 actions/skips, 100 failures/warnings and 1000-character reason/message fields. Cleaner contract types are re-exported from the core `authoring` namespace and the `@trailstep/authoring` package entry as a type-only facade; runtime parsers stay on `@trailstep/core`. Plan mode is guaranteed non-mutating for built-ins and is a contract obligation for third-party cleaners (their child process runs local code with no OS sandbox).

## Run-scoped scratch directory

Every workflow run creates `<projectRoot>/.trailstep/tmp/<runId>/` at initialization and ensures it exists on resume, retry, and continue (the path is anchored to the project root, not a custom runs root). The absolute path is exposed to every working, manifest single-phase, manifest two-phase work+format, custom-provider, interactive, and sub-prompt agent invocation as the reserved `TRAILSTEP_TMP_DIR` environment variable, enforced after provider environment merges so provider config cannot override it. Single-phase, two-phase work, interactive, and sub-prompt prompts carry one normative instruction to write ephemeral/scratch files only under that path (the two-phase format prompt does not); `.trailstep/tmp/project/` is an opt-in per-project scratch directory that the runtime never creates automatically.

## Workspace artifact hygiene

Generated architecture gate outputs live under `.mountain/arch/` (inventory, scorecard, and dead-code backlog); `.mountain/arch/` and `.mountain/arch-scorecard.json` are ignored generated outputs, while accepted `.mountain/*.md`, `.mountain/arch.manifest.json`, and `.mountain/decisions/` stay tracked. The repository hygiene guard (`node scripts/check-local-artifact-ignore.ts`, run by `pnpm verify`) enforces the registered top-level `.trailstep/` surface (`.gitignore`, `config.json`, `config-local.json`, `runs/`, `tmp/`, `sessions/`, `worktrees/`, `mcp/`, `.storage-lifecycle.json`, `.storage-lifecycle.lock`), rejects unregistered top-level `.trailstep/` entries (which the storage sweep reclaims after the 1h grace window), and rejects scratch-shaped folders (`tmp`, `temp`, `scratch`, `scratchpad`, `work-orders`, `inputs`, case-insensitive) inside discovered `src/` trees.

## Workflow metadata, validation, and shared run state

- Workflow definitions accept optional `tags?: readonly string[]`. `normalizeWorkflowTags` is the single normalizer (trim, lowercase, drop empties, dedupe, stable first-seen order) shared by `defineWorkflow` and CLI/MCP discovery.
- `coerceScalarStrings` provides the shared stringified-scalar coercion used for workflow input before schema validation; CLI machine validation returns `validation_failed` diagnostics with the input schema and example input.
- The shared run-state classifier (`classifyRunState` and `toPublicWatchRunState`) derives state from the parsed event trail and `run.lock`; CLI watch and MCP consume the same classifier and watch helpers (`resolveWatchStop`, `describeWatchCrash`, `extractWatchTerminalFailure`, `readWatchRunEventsSince`, `readWatchRunTrail`). An empty trail with no live owner is stale/crashed (`no-live-process`) rather than `started`; a live `run.lock` stays active/started.
- Config parsing tolerates and ignores the retired `mcp.perWorkflowTools` key so existing configs keep loading.

## Provider package export convention

Provider packages expose their definition from the package root as an ESM export named `trailstepProvider`. The exported object must include a serializable `manifest`; optional hook functions belong beside the manifest, not inside it:

```ts
export const trailstepProvider = {
  manifest: { schemaVersion: 1, id: "example", /* ... */ },
  hooks: { /* optional hook functions */ },
};
```

## More docs

- [Architecture](https://github.com/chily-john/trailstep/blob/main/.mountain/README.md)
- [Authoring workflows](https://github.com/chily-john/trailstep/blob/main/engine/authoring/README.md)
- [CLI reference](https://github.com/chily-john/trailstep/blob/main/engine/cli/README.md)
