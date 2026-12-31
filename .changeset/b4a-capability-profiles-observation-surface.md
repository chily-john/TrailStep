---
"@trailstep/core": minor
"@trailstep/authoring": minor
"@mountain/flows": minor
---

Add Phase B4a capability profiles, observation/use-validation guidance, surface-contract forwarding, and validation advisories:

- `@trailstep/core` / `@trailstep/authoring`: `PromptOptions.execution` now accepts an `AgentExecutionConfig` or an input resolver applied as a role-tier execution override in agent dispatch; project/workflow/step execution config still overrides it field by field, and invalid resolved config fails closed with `agent_execution_invalid`. Public `PromptOptions` is now generic over the step input type (defaulting to `PlainObject`), so existing uses stay compatible.
- `@mountain/flows`: `AgentCellProfile` gains optional `capabilities` (`validator` enables `mcp: true`, others stay lean) resolved into the cell-turn prompt execution; the shared observation/use-validation guidance is rendered profile-aware into cell prompts and the conductor prompt; the orchestrator resolves, persists, renders, and forwards the optional `.mountain/validation.json` surface contract as `AgentCellInput.validation` (replay-safe, malformed fails closed, corpus/conductor prompt requires validator dispatch with forwarded change/artifact/evidence context for user-facing surfaces); profile focus/descriptions document real-surface observation. Validation and surface-contract replay now validate persisted surface state symmetrically with verification (`surface_contract_state_missing`/`surface_contract_state_invalid`), block when surface execution lacks a contract, bound artifact persistence/notification with cleanup diagnostics, and tighten `.mountain/verification.json` tier guidance. READMEs document the capability/MCP caveat and the absence of OS/container isolation.
