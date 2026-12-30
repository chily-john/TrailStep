---
"@mountain/flows": minor
---

Add the `agentCell` workflow (profile-driven bounded agent cells replacing the delegate presets) and the `orchestrator` conductor workflow, which resolves the target project's accepted architecture fail-closed and dispatches profiled cells in parallel.

Retire `@trailstep/sub-agents`: its preset workflows and `delegateParallel` are removed. Migrate to `@mountain/flows#agentCell` with a `profile`, or to `@mountain/flows#orchestrator` for charter-aware parallel dispatch.
