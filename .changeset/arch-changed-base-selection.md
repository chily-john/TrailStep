---
"@mountain/arch": minor
---

`mountain-arch --changed` now resolves an explicit `--base <ref>` (also trying `origin/<ref>` when a branch name needs it) to a merge base before diffing against HEAD, includes staged, unstaged and untracked source files when the base is used in a dirty working tree, and fails closed with exit 2 when no merge base can be resolved instead of falling back to a HEAD-only diff. Explicit `--base HEAD` remains the supported push-to-main no-op. Without `--base`, a dirty tree still compares against HEAD and a clean tree resolves the tracked upstream or default branch; environment base refs are consumer policy and stay outside the generic CLI.
