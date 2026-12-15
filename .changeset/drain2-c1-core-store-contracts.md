---
"@trailstep/core": minor
---

Core store/evidence/json/contracts hardening:

- Archive manifest and payload writes are now atomic (same-directory temp file + rename), and archive manifest readers skip corrupt or unreadable entries with per-entry diagnostics instead of throwing, so storage status/plan/gc and pin scans remain usable when one archive entry is damaged.
- `compileSchema.validate` now applies the same plain-object rule as `diagnostics` and `assert`, so arrays, `Date`s and class instances are rejected consistently.
- Public surface closed over referenced contracts: exports `StartAgentHeartbeatOptions`, `AgentStepRequestConfig`, `TrailStepProviderFollowUpManifest`, `PolicyTierBag`, `TrailStepStorageConfig` and `ValidationDiagnostic` through `@trailstep/core`.
