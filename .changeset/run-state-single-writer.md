---
"@trailstep/core": minor
"@trailstep/cli": patch
---

Run state now has one writer. `run-store/run-state` owns the fold, the lock-gated writer
(`openRunState` requires the acquired run lock), the one branch-identity allocator and the attempt
budget; the event trail gains the additive `branch.created` and `branch.statusChanged` types (union
33 -> 35, `schemaVersion` unchanged) and records `branchKey` on `branch.created`. Behaviour fixed on
the same seam: a waiting branch no longer stops the scheduler from dispatching queued siblings and a
drained schedule never reports success with unrun queued branches (`invalid_schedule` names them); an
answered-wait continue leaves unanswered siblings' wait requests untouched and shares one
`isWaitAnswered` predicate; branch replay resolves by persisted `branchKey` instead of suffix
arithmetic; attempt budgets are keyed by branch + step + occurrence so a looped step gets a fresh
budget; `parallel(..., { concurrency })` rejects non-positive values; a writer whose lock nonce no
longer matches fails with `run_state_writer_stale` instead of appending. New public names:
`requestCancellation` (the CLI cancel path now calls it under the lock), `readInteractiveSessionProtocol`.
The duplicate `attempt-history` module and the continuation branch-identity wrapper are deleted.
