# @trailstep/provider-gemini

## 0.2.1

### Patch Changes

- 63668c9: Fix two wait/resume defects found by the bug hunt.
  
  A failed check wait now emits `wait.failed` with the wait's `artifactPaths`, matching its `wait.started` and the input-wait failure. `waitEventKey` can resolve the parked wait instead of leaving a dead `wait.started` answerable and continuable.
  
  The provider manifest parser now rejects `working.followUp.supported: true` without `sessionIdFlag`, with a diagnostic and a one-line fix recipe, because the two-phase runner would resume a session id the CLI never pinned.
  
  Gemini declares `sessionIdFlag: "--session-id"`: gemini's `resolveSessionId` adopts an unknown `--session-id` as the new session's id, so phase 1 pins the id phase 2 resumes.
  
  Codex declares `followUp.supported: false`: `codex exec` has no id-pinning flag, so a codex working-agent step now runs the legacy single phase and completes instead of failing phase 2 against a nonexistent session.

## 0.2.0

### Minor Changes

- 805dbe9: Add opt-in lean `execution` context (`AgentExecutionConfig`, `resolveAgentExecutionConfig`, `DEFAULT_AGENT_EXECUTION`) on agent steps and workflow roles, rendered through provider `hygiene` capability mappings into `{{tools}}`, `{{skills}}`, `{{mcpArgs}}`, `{{extensionsArgs}}`, and `{{contextFilesArgs}}` argv templates. Wire hygiene placeholders into all four provider manifests (pi, claude, codex, gemini), default every delegate workflow to the lean context, and document flag splitting plus the `project-only` collapse on CLIs without a dedicated project-only flag.

## 0.1.1

### Patch Changes

- 05fcb88: Publish provider-agnostic runtime support, provider package registration flows, and official provider packages.
