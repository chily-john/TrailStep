---
"@trailstep/cli": patch
---

`trailstep continue` now includes a retry hint on its single-line `Run is not waiting` error when the run failed, was cancelled, or was interrupted mid-step, pointing at `trailstep retry <workflow-ref> <runName>`.
