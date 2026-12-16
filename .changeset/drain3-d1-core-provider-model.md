---
"@trailstep/core": patch
---

Core provider/config model fixes from the whole-system sweep:

- Legacy `customProviders` entries and stored `legacy-custom-provider` manifests are normalised at parse time into the one typed manifest shape: literal env maps become `env.values` and `cwd` is a typed manifest field, so `env` no longer collides with the environment declaration shape.
- The manifest working-agent provider now applies the manifest's `cwd` (resolved against the step execution cwd) and `env.values` (merged over inherited values) in both single-phase and two-phase working spawns, preserving migrated legacy provider cwd/env instead of silently dropping them.
- `settings.retry` and `settings.spawnRetry` are validated at config parse time with diagnostics naming the full config path (including workflow-scoped settings).
- Manifest `hooks` metadata is typed and validated; `extractOutput` only runs when `supported: true` (so `supported: false` disables extraction), and unknown hook names are dropped.
- `spawnRetry` tiers now resolve each field independently (step > workflow > global), matching `retry` instead of treating a partial tier as a whole replacement.
- `parseProviderUsageEvidenceRequest` preserves a declared `AbortSignal` instead of silently dropping it, and rejects non-AbortSignal values with a diagnostic.
