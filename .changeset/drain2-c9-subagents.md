---
"@trailstep/sub-agents": patch
---

Sub-agents sweep fixes:

- Managed worktree cleanup no longer reports `worktreeCleanup.status: "failed"` when a clean worktree's run-created branch contains unmerged commits. The worktree is still removed; the branch is retained by git policy and reported via `status: "removed"` with a `reason` naming the retained branch and its unmerged commit count (for example `managed branch trailstep/delegate/<runName> retained with 1 unmerged commit after worktree removal`). User-supplied branches report the fixed reason `user-supplied branch retained` (no commit count). README documents both.
- The `delegateParallel` fail-fast regression test now asserts the actual deterministic-failure behavior (exactly one dispatch and no `step.attemptFailed` event) instead of a tautological 1..2 range.
