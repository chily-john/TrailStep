---
"@trailstep/core": minor
"@trailstep/cli": minor
---

Storage lifecycle config now uses `archiveAfter` (renamed from `compressAfter`, which is rejected with a diagnostic), adds a `tmp` retention block (`archiveAfter`/`deleteAfter`), validates `throttle` as a duration string or `false`, and resolves built-in defaults in core (`enabled: true`, run archive 7d/delete 30d, tmp 1d/2d, `runOn` run/open/runs, throttle 1h) so `planStorageLifecycle`/`applyStorageLifecycle`/`readStorageLifecycleStatus` apply the defaults when no config exists; per-field `false` and `enabled: false` opt out. `@trailstep/core` also exports the machine-local storage lifecycle state/lock path and persistence helpers (`storageLifecycleStatePath`, `storageLifecycleLockPath`, `read/writeStorageLifecycleState`, `read/writeStorageLifecycleLock`, `releaseStorageLifecycleLock`) for the registered `.trailstep/.storage-lifecycle.json` and `.storage-lifecycle.lock` artifacts. `trailstep storage` delegates to the core resolver, and `trailstep init` always writes the explicit default storage lifecycle block into the chosen scope without overwriting existing lifecycle values (the storage opt-in prompt is removed).
