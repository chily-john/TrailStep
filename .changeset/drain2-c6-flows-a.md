---
"@trailstep/create-flows": patch
---

Create-flows sweep hardening:

- Architecture charter research fan-in now binds every settled branch result to the question that branch was dispatched for, so an out-of-order completion or a mislabeled `questionId` can no longer resolve a different (including human-only) question.
- Story validation commands now run with a bounded 120s timeout instead of no timeout, and timeout failures report the elapsed limit; the previously unreachable timeout formatting is wired to the actual timeout.
- Removed the dead agent-facing provider-timeout debugging notes from the write-red-tests and implement-green prompts.
- Deleted the orphaned `story-implementation-contract.md` prompt and its vacuous guard test: it was never injected into any rendered prompt and mixed reviewer guidance into implementer-facing text.
