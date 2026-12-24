---
"@trailstep/cli": patch
---

`trailstep watch` now confirms would-be-crashed observations by re-reading the run lock and then the event trail, so a run that appends its terminal event before releasing the lock (or acquires the lock for a resume/cancellation) is reported by its actual state instead of transiently as `crashed` / `no-live-process`.
