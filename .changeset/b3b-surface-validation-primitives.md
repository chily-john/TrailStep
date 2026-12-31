---
"@trailstep/core": minor
"@trailstep/authoring": minor
"@mountain/flows": minor
---

Add the long-lived managed-process handle and the surface validation primitives:

- `@trailstep/core` exposes `startManagedProcess` plus `ManagedProcessHandle` / `ManagedProcessOutput` on its `authoring` namespace, built on the same process-group termination and bounded output capture as `runManagedCommand`; `@trailstep/authoring` re-exports them (surface lock updated).
- `@mountain/flows` adds the optional `.mountain/validation.json` surface contract loader/schema/renderer (`shared/project-context/surface-contract/`) and the deterministic surface runner (`validation/runner/`) that allocates loopback ports, launches with readiness polling, runs drive scenarios and ascending simulation sizes, scans artifacts, and always terminates the whole process tree while removing owned temp directories and keeping artifacts.
