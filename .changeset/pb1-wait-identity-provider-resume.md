---
"@trailstep/core": patch
"@trailstep/provider-codex": patch
"@trailstep/provider-gemini": patch
---

Fix two wait/resume defects found by the bug hunt.

A failed check wait now emits `wait.failed` with the wait's `artifactPaths`, matching its `wait.started` and the input-wait failure. `waitEventKey` can resolve the parked wait instead of leaving a dead `wait.started` answerable and continuable.

The provider manifest parser now rejects `working.followUp.supported: true` without `sessionIdFlag`, with a diagnostic and a one-line fix recipe, because the two-phase runner would resume a session id the CLI never pinned.

Gemini declares `sessionIdFlag: "--session-id"`: gemini's `resolveSessionId` adopts an unknown `--session-id` as the new session's id, so phase 1 pins the id phase 2 resumes.

Codex declares `followUp.supported: false`: `codex exec` has no id-pinning flag, so a codex working-agent step now runs the legacy single phase and completes instead of failing phase 2 against a nonexistent session.
