---
"@trailstep/create-flows": patch
---

Remove the two unwired story step factories.

`explore-story` and `implement-story`, their prompts and their architecture-ref and
mechanical-rule entries are deleted. No public workflow, workflow input shape or exported API
changes: neither step was exported or reachable from the live `take-it-away` pipeline, the
shared prompt-contract test moved to `shared/story/`, and the persisted
`failed-exploration` route reason stays in the replay vocabulary. The `explore-story` value is
also no longer recognized in implementation-doc `phases:` context metadata, so a block scoped
only to that removed phase no longer applies; `phases: all` and the remaining live phase names
behave as before.
