---
"@trailstep/cli": patch
---

Continue and retry command refusals now report `Continue failed:` and `Retry failed:` instead of `Workflow failed:`. The machine error codes (for example `continue_failed`) and the fresh-run `Workflow failed:` message are unchanged.
