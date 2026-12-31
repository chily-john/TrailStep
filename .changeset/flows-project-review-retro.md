---
"@mountain/flows": minor
---

Add the read-only `projectReview` workflow (`project-review`) covering the `security`, `architecture`, `docs`, `bug-hunt`, `red-team`, `review-of-review`, and `generalization` families with a bounded typed scope input, bounded typed findings using the shared agent-cell finding shape, optional `.mountain/` architecture and verification context that degrades instead of failing, and explicit `.mountain/flows` absence handling for generalization. Add the read-only `retro` workflow (`retro`) with an optional-only bounded input, deterministic run-evidence preparation through the authoring evidence facade with replay-safe persisted digest/coverage metadata, bounded typed observations and proposals (including `.mountain/flows` generalization promotion proposals with explicit absence reporting), and optional project context that degrades instead of failing. Neither workflow edits project source, activates flows, commits, merges, or pushes.
