---
"@mountain/flows": patch
---

Completed-step replay of `validate-story` now reuses the persisted validation result and its derived route instead of rerunning the story's focused validation commands, so resuming or retrying a later failed step does not execute live validation commands from already-completed validation steps. A missing or malformed persisted validation result fails closed without running validation commands.

Scope note: replay reads the single latest persisted validation result, so multiple historical `validate-story` occurrences with different outcomes are not replayed per occurrence. Replaying a passed route still gathers read-only git context for the next review step.
