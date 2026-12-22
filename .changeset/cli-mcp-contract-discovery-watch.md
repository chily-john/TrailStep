---
"@trailstep/core": minor
"@trailstep/authoring": minor
"@trailstep/cli": minor
"@trailstep/mcp": minor
---

### Shared CLI machine contract, workflow discovery/tags, static MCP tools, and watch redesign

**Breaking (pre-1.0) public surface removals.**

- `@trailstep/cli` no longer exports `generateMcpToolJson`, `McpToolGenerationError`, `McpToolWorkflowInput`, `mcpToolInputFromWorkflow`, or `workflowSourceSnapshot`; per-workflow `.trailstep/mcp/trst_<id>.json` generation, refresh-on-add/update/mcp-startup hooks, and removal cleanup are retired. `trailstep update --workflows --check` is rejected as an unknown option; `trailstep mcp` startup prunes only legacy TrailStep-owned (`generatedBy: "trailstep"`) `trst_*.json` files and leaves foreign files untouched.
- `@trailstep/mcp` no longer exports `loadPerWorkflowTools`, `PerWorkflowToolDefinition`, `resolvePerWorkflowToolsEnabled`, `TrstAnswerOptions`, `TrstAnswerResult`, `TrstListOptions`, `TrstListResult`, `TrstListWorkflowEntry`, `TrstResumeOptions`, `TrstResumeResult`, `trst_list`, or `trstList`. It exposes exactly six static tools (`trst_list_workflows`, `trst_describe_workflow`, `trst_run_workflow`, `trst_watch`, `trst_answer`, `trst_resume`), each a thin spawn-and-forward wrapper over the CLI machine contract: exit `0` (plus `trst_watch`'s normal crash/unknown exits `2`/`3`) maps the bare CLI JSON payload to `structuredContent` plus serialized JSON text and `outputSchema`; other non-zero exits map to `isError: true` with the `{error:{code,message,details}}` envelope. The retired `mcp.perWorkflowTools` config key is tolerated and ignored (no hard failure).

**CLI machine JSON and discovery contracts (`@trailstep/cli`).**

- One shared `--json` contract (and `--machine-json` for `answer`/`continue`): one bare success payload on stdout with exit `0`; on failure stdout is empty and stderr carries exactly one `{error:{code,message,details}}` object; `--jsonl` remains raw NDJSON; exit codes stay `0`/`1` with watch's `2`/`3`.
- `trailstep <workflow-ref> --json` validates workflow input against the declared schema before creating a run, returns `{runId,runDir,status:"started",workflow}`, and reports `validation_failed` with `details.diagnostics`, `details.inputSchema`, and `details.exampleInput`; unknown refs report `workflow_not_found` with `details.suggestions`. `answer`, `continue`, `output`, `runs`, and `watch` machine outputs align with the shared contract.
- Workflow definitions gain optional normalized `tags`; `trailstep workflows list` (query/tag/limit/cursor/detail brief|full, deterministic ordering, catalog-only) and `trailstep workflows describe <ref>` (any CLI-resolvable ref, full entry with `hasInputs`/`requiredInputs`/`inputSchema`/`exampleInput` rules) implement progressive discovery, reusing the shared `workflowInputSchema` and `inputTemplateForWorkflow` helpers. The interactive `trailstep workflows` editor is unchanged.
- `trailstep watch` is a blocking wait-for-attention call returning only for waiting (attention default), terminal, crashed, timeout budget expiry, or abort; `--wait-for terminal`, default 240-minute budget with no hidden ceiling, `--max-wait-ms 0`/`--no-follow` single-shot snapshots, `--verbosity brief|normal|full`, cursor persistence/override/`--since beginning`, bounded digest/raw lines, compact human transition logging, `--json` snapshot vs raw `--jsonl`, `--progress-jsonl` advisory stderr progress, exit codes `0`/`2`/`3`/`1`, and honest no-live-owner crash classification (including empty trails).

**Core and authoring (`@trailstep/core`, `@trailstep/authoring`).**

- `@trailstep/core` adds the optional `Workflow.tags` metadata and exports `normalizeWorkflowTags` (trim, lowercase, drop empties, dedupe, stable first-seen order) through both the authoring namespace and package surface; `defineWorkflow` returns normalized tags. It also exports `coerceScalarStrings` for the shared pre-run scalar-coercion validation path.
- The shared run-state classifier now classifies an ownerless trail (including an empty trail with no live owner) as `stale`/crashed (`no-live-process`) instead of `unknown`/`started`, while a live `run.lock` stays active/started; run summaries and the watch projection follow the same classifier and helpers consumed by CLI watch and MCP watch.
- `@trailstep/authoring` receives the `tags` typing through its re-exported `Workflow`/`WorkflowBuilderOptions` and `defineWorkflow` facade and documents tag-based discovery.
