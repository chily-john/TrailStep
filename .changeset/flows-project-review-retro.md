---
"@mountain/flows": minor
---

Add the read-only `projectReview` workflow (`project-review`) covering the `security`, `architecture`, `docs`, `bug-hunt`, `red-team`, `review-of-review`, and `generalization` families with a bounded typed scope input, bounded typed findings using the shared agent-cell finding shape, optional `.mountain/` architecture and verification context that degrades instead of failing, and explicit `.mountain/flows` absence handling for generalization. The workflow never edits project source, activates flows, commits, merges, or pushes.
