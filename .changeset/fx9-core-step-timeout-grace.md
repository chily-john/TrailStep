---
"@trailstep/core": patch
---

Step timeouts now use a bounded settlement grace: when a step exceeds its timeout the abort signal still fires, the step's own cleanup is given a short window to record its terminal events, and the step then fails with `step_timeout`. A runner that ignores the abort signal no longer hangs the run past its deadline.
