---
"@trailstep/create-flows": patch
---

The remaining feature-implementation steps now declare and render architecture rulings.

`create-feature-doc`, `review-implementation-strategy`, `slice-implementation-stories`,
`write-red-tests` and `review-story-implementation` each declare their own refs in
`FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP` and render only those, so the feature
writer, planning reviewer, slicer, red-test writer and story reviewer argue from the
project's own rulings instead of generic conventions. `explore-story` and `implement-story`
declare their refs and carry the same verified forwarders, but no current continuation routes
into them; their wiring is prepared for a future caller rather than exercised today.
`review-implementation-strategy` renders the same two rulings the planner cited and names
them in its review criteria, so the reviewer can check the plan against the guarantees and
boundaries it claims to respect.

Every step that renders a ruling receives the resolved context through its step input on
every path that reaches it: initial entry through `load-architecture-context`, a human
revise at `planning-checkpoint`, the failed-review retry, and each story-loop re-entry.
Steps that need no ruling (`implement-green`, `validate-story`, `story-doctor`,
`story-router`, `commit-reviewed-story`, `open-pull-request`) keep an empty entry in the map
so the omission is a recorded decision. Fail-closed behaviour is unchanged: a run whose
persisted context does not cover a step's declared refs still fails with a typed
`architecture_context_incomplete` instead of rendering a prompt without the ruling.
