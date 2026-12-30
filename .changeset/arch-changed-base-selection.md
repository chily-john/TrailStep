---
"@mountain/arch": minor
---

`mountain-arch --changed` now honors `TRAILSTEP_CHANGED_BASE` and `GITHUB_BASE_REF` as base selection input (also trying `origin/<ref>` when a branch name needs it), includes staged, unstaged and untracked source files when an explicit or environment base is used in a dirty working tree, and fails closed with exit 2 when no merge base can be resolved instead of falling back to a HEAD-only diff. Explicit `--base HEAD` remains the supported push-to-main no-op, and `listChangedFiles` accepts an optional `env` option for the same base selection.
