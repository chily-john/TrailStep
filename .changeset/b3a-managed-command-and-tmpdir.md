---
"@trailstep/core": minor
"@trailstep/authoring": minor
---

Add the managed process primitive and run scratch exposure for validation surfaces:

- `@trailstep/core` exposes `runManagedCommand` plus `ManagedCommandRequest` / `ManagedCommandResult` on its `authoring` namespace (not top-level), and `@trailstep/authoring` re-exports them. It runs an argv array without a shell, supports `cwd`, an optional environment overlay, `timeoutMs`, an `AbortSignal`, and bounded stdout/stderr/combined output that keeps both head and tail within `maxBuffer` (including the truncation marker). Timeout and abort terminate the whole child process tree through the existing `terminateChildProcessTree` helper. Non-zero exits, timeouts and aborts settle as a result; spawn failures reject.
- Core's built-in `state` handle exposes `state.tmpDir` (the active run's scratch directory, the same path exposed to agents as `TRAILSTEP_TMP_DIR`), and `@trailstep/authoring` exposes the same getter on its `state` facade type.
