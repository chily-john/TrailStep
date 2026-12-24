---
"@trailstep/core": patch
---

Parallel fail-fast track terminalization now aborts in-flight sibling branch execution and active agent/provider child processes, waits a bounded cancellation barrier before writing the workflow terminal event, and records paired `step.cancelled` events (with derived cancellation reason/source) for started steps. Provider spawn abort signals forward the caller's cancellation reason so direct provider calls preserve the workflow cancellation marker instead of a generic abort marker. Late sibling events, post-join stages, and split children are rejected by the terminal event/admission gates instead of appearing after `workflow.failed`; late in-process completions remain cancelled and discard their output.
