---
"@trailstep/core": minor
"@trailstep/authoring": minor
"@mountain/flows": minor
---

Add Phase B4a capability profiles, observation/use-validation guidance, surface-contract forwarding, and validation advisories:

- `@trailstep/core` / `@trailstep/authoring`: `PromptOptions.execution` now accepts an `AgentExecutionConfig` or an input resolver applied as a role-tier execution override in agent dispatch; project/workflow/step execution config still overrides it field by field, and invalid resolved config fails closed with `agent_execution_invalid`. Public `PromptOptions` is now generic over the step input type (defaulting to `PlainObject`), so existing uses stay compatible.
- `@mountain/flows`: `AgentCellProfile` gains optional `capabilities` (`validator` enables `mcp: true`, others stay lean) resolved into the cell-turn prompt execution; the shared observation/use-validation guidance is rendered profile-aware into cell prompts and the conductor prompt; the orchestrator resolves, persists, renders, and forwards the optional `.mountain/validation.json` surface contract as `AgentCellInput.validation` (replay-safe, malformed fails closed, conductor prompt prompts validator dispatch as guidance — the structural done gate enforces reviewer + runner verify only — with forwarded change/artifact/evidence context for user-facing surfaces); profile focus/descriptions document real-surface observation. Orchestrator and validation replay validate the shared persisted project-contracts snapshot closed (`project_contracts_state_missing`/`project_contracts_state_invalid`), surface execution blocks when the contract lacks a surface contract, artifact persistence/notification remains bounded with cleanup diagnostics, and `.mountain/verification.json` tier guidance is tightened. READMEs document the capability/MCP caveat and the absence of OS/container isolation.
