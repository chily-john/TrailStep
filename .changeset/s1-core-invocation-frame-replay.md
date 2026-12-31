---
"@trailstep/core": minor
---

Extend replay/resume with a bounded workflow-invocation frame state machine: completed-history replay settles done-pop/output-schema/postContinuation/invocation frames, resume and retry propagate reconstructed invocation frames and workflow context, retry accepts failures emitted by invoked-stage workflows recorded in the run trail, and live branch splits carry the enclosing workflow execution context (agents/timeout/retry/output schema) and post-stage caller contexts in memory. Existing durable formats, events, public surfaces and non-invocation behavior are unchanged.
