---
"@trailstep/create-flows": patch
---

Fix five `feature-implementation` story-loop defects:

- Blocked story routes are now recoverable: retrying a failed blocked route re-enters the blocked phase as a fresh step occurrence instead of replaying the terminal `blocked` failure, resumes `implement-green` with the recorded failed-validation/review evidence, and successful re-entry clears the blocked router state.
- Deterministic context preflight no longer recommends broad `pnpm test`/`typecheck`/`lint` fallbacks when package hints are absent, extracts only explicit runnable list or fenced command items (prose mentions are never recommended), and only recommends commands the story validator can run; the skipped-command reason no longer claims a final-validation phase that does not exist.
- A skipped validation command no longer counts as a passing validation when other commands pass; the summary reports skipped commands honestly and the story does not route to success.
- The open-pull-request step pushes this run's commits before returning an existing PR URL, so an existing PR is never reported as current while local commits remain unpushed.
- The open-pull-request step resolves the default branch from the remote-tracking HEAD, then `git ls-remote --symref`, then the local base/default branch, refuses to run from the base or default branch before pushing or calling `gh`, and refuses to push when the default branch cannot be determined.
- The create-flows README now states that failed blocked-story runs recover with `trailstep retry <workflow-ref> <runName> --failed`, not `trailstep continue`.
