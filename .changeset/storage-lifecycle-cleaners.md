---
"@trailstep/core": minor
"@trailstep/cli": minor
"@trailstep/authoring": minor
"@mountain/flows": minor
---

Storage lifecycle now supports explicit, layer-provided cleaners referenced by name through package manifests. `storage.lifecycle.cleaners` accepts an ordered array of `{ ref, options?, timeoutMs? }` entries (array replacement across config scopes, duplicate refs rejected, `timeoutMs` default 60000 / max 600000), `@trailstep/core` adds the bounded run inventory and cleaner protocol/request/report contracts, invoker seam, failure-isolated aggregation and bounded per-cleaner durable state summaries, and `@trailstep/cli` resolves `<package>#<export>` or direct-file refs through the generic package-manifest helper, runs each cleaner in an isolated child process with timeout/crash/invalid-report isolation, and adds `--json` output to `trailstep storage status` and `trailstep storage gc`. `@trailstep/authoring` exposes the cleaner contract types as a type-only facade so workflow packages need no new workspace dependency; `@mountain/flows` declares `trailstep.cleaners.worktrees` (`@mountain/flows#worktrees`, exported as `worktreesCleaner`) and keeps `@trailstep/authoring` as its only workspace dependency. Plan mode for third-party cleaners is a contract obligation, not an OS sandbox; built-in plan actions remain guaranteed non-mutating.
