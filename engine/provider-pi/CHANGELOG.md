# @trailstep/provider-pi

## 0.3.3

### Patch Changes

- 1d83795: Dashboard, MCP, and Pi-provider sweep hardening:
  
  - Dashboard event reducer preserves the durable trail append order instead of re-sorting same-millisecond events by timestamp and random UUID, and the SSE stream route confines run directories through core's realpath run-identifier validation so a symlink inside the runs root cannot escape it. Core's new `resolveContainedRunArtifactPath` also confines realpaths of run artifacts (`events.jsonl`) to the canonical run directory, shared by core's event-log reads/writes, the dashboard SSE route, and MCP watch, so a symlinked `events.jsonl` inside a legitimate run directory is rejected.
  - Provider-pi's session reader no longer treats a header-only session as budget-exceeded when `maxEntries` is 1; a file with a following record still stops at the entry limit.
- Updated dependencies [6ffb5ce]
- Updated dependencies [6936e51]
- Updated dependencies [d2a04e3]
- Updated dependencies [d2a04e3]
- Updated dependencies [1d83795]
- Updated dependencies [1d83795]
- Updated dependencies [1d83795]
- Updated dependencies [b68593f]
- Updated dependencies [ee0e38a]
- Updated dependencies [57ae516]
- Updated dependencies [28e385b]
- Updated dependencies [b68593f]
- Updated dependencies [2464169]
- Updated dependencies [f3f4330]
- Updated dependencies [0add27f]
- Updated dependencies [63668c9]
- Updated dependencies [d96339a]
- Updated dependencies [287322e]
- Updated dependencies [149207d]
- Updated dependencies [36b8e78]
- Updated dependencies [41d265a]
- Updated dependencies [41d265a]
- Updated dependencies [a913069]
- Updated dependencies [41d265a]
- Updated dependencies [b325d31]
- Updated dependencies [adaa8e2]
- Updated dependencies [0add27f]
- Updated dependencies [0add27f]
- Updated dependencies [afb8884]
- Updated dependencies [6fac905]
- Updated dependencies [7fbbe20]
- Updated dependencies [9f952e7]
- Updated dependencies [0add27f]
- Updated dependencies [49fb146]
  - @trailstep/core@0.11.0

## 0.3.2

### Patch Changes

- Updated dependencies [5f379ec]
- Updated dependencies [267b15c]
- Updated dependencies [d26a2f9]
- Updated dependencies [8606842]
  - @trailstep/core@0.10.0

## 0.3.1

### Patch Changes

- 51d35f5: Split the remaining large modules into focused ones, and align the CLI's
  official-provider capability metadata with the provider package manifests.
  
  `@trailstep/core` splits the resume replay
  (`runtime/resume/replay-to-waiting-step/`) into the replay entry point, the
  wait-event helpers, and the waiting-step phase prefix replay. The resume
  behavior and the emitted event trail are unchanged.
  
  `@trailstep/cli` splits `commands/update/update-command.ts`,
  `internals/mcp-tools/mcp-registration.ts` and
  `commands/agents/agents-setup-wizard.ts` into focused modules (preflight
  scanning, recommended config, dependency install, MCP server command, agent
  target detection, add-mcp request, manual fallback text, scope prompts, named
  agent flow, workflow role flow). The public behavior, prompts and help output
  are unchanged.
  
  The provider package manifest is the single source of truth for a provider
  CLI's capabilities. The CLI's `officialProviderSpecFor()` table now mirrors it
  (model support, model discovery, thinking support and thinking levels), the Pi
  provider manifest declares its `pi --list-models` discovery spec, and a new
  `official-providers` test pins the agreement between the CLI table and the
  `@trailstep/provider-*` manifests.

## 0.3.0

### Minor Changes

- 805dbe9: Add opt-in lean `execution` context (`AgentExecutionConfig`, `resolveAgentExecutionConfig`, `DEFAULT_AGENT_EXECUTION`) on agent steps and workflow roles, rendered through provider `hygiene` capability mappings into `{{tools}}`, `{{skills}}`, `{{mcpArgs}}`, `{{extensionsArgs}}`, and `{{contextFilesArgs}}` argv templates. Wire hygiene placeholders into all four provider manifests (pi, claude, codex, gemini), default every delegate workflow to the lean context, and document flag splitting plus the `project-only` collapse on CLIs without a dedicated project-only flag.

## 0.2.0

### Minor Changes

- 322bb12: Add `followUp` support to the pi provider manifest (`sessionIdFlag: --session-id`, `resumeArgs` with `--session {{sessionId}}`). This enables the core two-phase working-agent flow: Phase 1 runs the work prompt, Phase 2 resumes the same pi session to reformat the report into the strict output schema, so long implement turns no longer fail output validation after doing the work.

## 0.1.1

### Patch Changes

- 05fcb88: Publish provider-agnostic runtime support, provider package registration flows, and official provider packages.
