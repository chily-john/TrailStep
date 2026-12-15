---
"@trailstep/core": patch
---

Run-lock acquisition is now atomic and fail-closed against concurrent callers: a fresh lock is published with an exclusive hard link, and stale-lock reclaim is serialized by a nonce-keyed claim file so only one reclaimer can replace a dead owner's lock. When reclaim claim contention occurs, a losing reclaimer re-reads and retries instead of returning `held` with the dead stale lock; `held` is only returned for a lock whose owner is observed live, and a stale lock blocked by an in-flight reclaim claim (for example a fresh torn claim) fails with an acquisition error rather than a false `run_already_active`. Lock format fields and the `run_state_writer_stale` nonce check are unchanged.

`appendEvent` now detects a torn or unterminated trailing line before appending, isolates the fragment on its own line with a leading newline, and keeps the valid prefix byte-identical so the next event stays a readable standalone line.

The bounded evidence scan now retains `step.cancelled`, so a wait cancelled by that event is no longer reported as pending by `inspectRunEvidence`, `listRunEvidence` or lifecycle-cycle wait counts. `RUN_EVIDENCE_QUERY_PROJECTOR_REVISION` moves from `5` to `6` because the emitted projection changes.
