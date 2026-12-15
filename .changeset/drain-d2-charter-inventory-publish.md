---
"@trailstep/create-flows": patch
---

Make the `architecture-charter` workflow replay-safe and its published directory reconcile stale files.

A resumed brownfield run now reuses the inventory and coverage artifact recorded by the live inventory attempt instead of re-scanning the live project, so a project that changed while the run waited at the checkpoint cannot corrupt the run's evidence or cause a step-drift failure. A fresh run still inventories the project it starts against.

A pre-upgrade parked brownfield run without a persisted inventory artifact now falls back to a one-time live scan so it stays resumable, while a persisted artifact that belongs to another attempt still fails closed with explicit restart guidance.

Publishing an accepted architecture into `architecture/` now removes files recorded by the previous publication that the new accepted set no longer emits (for example a retired decision or a dropped coverage matrix), while leaving foreign unlisted files and directories without the publication marker untouched. The generated README records the published file manifest that makes this reconciliation exact.
